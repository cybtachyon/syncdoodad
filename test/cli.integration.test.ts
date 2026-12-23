/**
 * Integration test for TASK-011: spawn the real CLI (`tsx
 * scripts/cli.ts`) as a child process against fixture WoW trees —
 * never a real WoW install or Syncthing.
 *
 * Flow mirrors the task spec: extract from tree A, copy the staging
 * tree to a peer directory, inject into tree B (older Auctionator,
 * different ElvUI movers) and assert B got the newer Auctionator and
 * kept its local movers. A second scenario drives `sync-once
 * --local-sync` end to end.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cp, readFile, readdir, utimes } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  AUCTIONATOR_LUA,
  AUCTIONATOR_LUA_OLD,
  ELVUI_LUA_LOCAL,
  makeWowTree,
  tempDir,
} from "./helpers/wow-fixture.js";

const T0 = Date.parse("2025-12-01T00:00:00.000Z");
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tsxCli = join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");

interface SpawnResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

function runCliProcess(args: string[], machineId: string): Promise<SpawnResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child: ChildProcess = spawn(
      process.execPath,
      [tsxCli, join(repoRoot, "scripts", "cli.ts"), ...args],
      {
        cwd: repoRoot,
        env: { ...process.env, SYNC_DOODAD_MACHINE_ID: machineId },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`CLI timed out: ${args.join(" ")}`));
    }, 60_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

async function setTreeMtime(root: string, when: number): Promise<void> {
  const date = new Date(when);
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      const full = join(entry.parentPath ?? root, entry.name);
      await utimes(full, date, date);
    }
  }
}

describe("CLI integration (child process)", () => {
  it("help lists every command; unknown commands exit 1", async () => {
    const help = await runCliProcess(["--help"], "machine-help");
    assert.equal(help.code, 0, help.stderr);
    for (const command of ["doctor", "detect", "extract", "inject", "sync-once", "watch"]) {
      assert.ok(help.stdout.includes(command), command);
    }
    const unknown = await runCliProcess(["frobnicate"], "machine-help");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /error\[1\]: unknown command: frobnicate/);
  });

  it("doctor exits 0 on a fixture and 2 on an empty directory", async () => {
    const root = await tempDir("cli-int-doctor-");
    await makeWowTree(root);
    const ok = await runCliProcess(["doctor", "--wow-dir", root, "--json"], "machine-doctor");
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal((JSON.parse(ok.stdout) as { flavors: number }).flavors, 2);
    const empty = await runCliProcess(["doctor", "--wow-dir", await tempDir("cli-int-empty-")], "machine-doctor");
    assert.equal(empty.code, 2);
  });

  it("extract A -> peer staging copy -> inject B: newer Auctionator wins, local movers kept", async () => {
    const rootA = await tempDir("cli-int-a-");
    await makeWowTree(rootA);
    const rootB = await tempDir("cli-int-b-");
    await makeWowTree(rootB, {
      flavors: ["_retail_"],
      overrides: {
        "_retail_/WTF/Account/MAIN/SavedVariables/ElvUI.lua": ELVUI_LUA_LOCAL,
        "_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua": AUCTIONATOR_LUA_OLD,
      },
    });
    await setTreeMtime(rootB, T0);
    const appA = await tempDir("cli-int-app-a-");
    const appB = await tempDir("cli-int-app-b-");

    const extracted = await runCliProcess(["extract", "--wow-dir", rootA, "--app-data", appA, "--json"], "machine-a");
    assert.equal(extracted.code, 0, extracted.stderr);
    assert.ok((JSON.parse(extracted.stdout) as { staged: number }).staged >= 12);

    // Syncthing's job, simulated locally: copy the staging tree over.
    await cp(join(appA, "staging", "wow"), join(appB, "staging", "wow"), { recursive: true });

    const injected = await runCliProcess(["inject", "--wow-dir", rootB, "--app-data", appB, "--json"], "machine-b");
    assert.equal(injected.code, 0, injected.stderr);
    const report = JSON.parse(injected.stdout) as { applied: number; preservedPaths: string[] };
    assert.ok(report.applied > 0, injected.stdout);
    assert.ok(report.preservedPaths.some((path) => path.includes("movers")), injected.stdout);

    const svDir = join(rootB, "_retail_", "WTF", "Account", "MAIN", "SavedVariables");
    assert.equal(await readFile(join(svDir, "Auctionator.lua"), "utf8"), AUCTIONATOR_LUA);
    const elvui = await readFile(join(svDir, "ElvUI.lua"), "utf8");
    assert.ok(elvui.includes("x = 777"), elvui); // local mover preserved
    assert.ok(elvui.includes('theme = "dark"'), elvui); // incoming non-ignored key applied
    assert.ok((await readFile(`${join(svDir, "Auctionator.lua")}.bak`, "utf8")).includes("lastScan = 1600000000"));
  });

  // Node cannot reliably deliver SIGINT to a child process on Windows;
  // the in-process signal test in cli.test.ts covers that path there.
  it(
    "watch acquires the lock and shuts down cleanly on SIGINT (local-staging only, no Syncthing)",
    { skip: process.platform === "win32" ? "SIGINT delivery to child processes is unreliable on Windows" : false },
    async () => {
    const root = await tempDir("cli-int-watch-");
    await makeWowTree(root);
    const appData = await tempDir("cli-int-watch-app-");
    const child = spawn(process.execPath, [tsxCli, join(repoRoot, "scripts", "cli.ts"), "watch", "--wow-dir", root, "--app-data", appData], {
      cwd: repoRoot,
      env: { ...process.env, SYNC_DOODAD_MACHINE_ID: "machine-watch" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    // Wait for startup (watch line on stdout / lock file), then interrupt.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1500));
    const lockPath = join(appData, "syncdoodad.lock");
    assert.ok((await readFile(lockPath, "utf8")).includes("pid"), `lock not held: ${stderr}`);
    child.kill("SIGINT");
    const code = await new Promise<number | null>((resolvePromise) => {
      child.on("close", (exitCode) => resolvePromise(exitCode));
      setTimeout(() => {
        child.kill("SIGKILL");
        resolvePromise(null);
      }, 10_000);
    });
    assert.equal(code, 0, stderr);
    await assert.rejects(() => readFile(lockPath, "utf8"), /ENOENT/);
    },
  );

  it("sync-once --local-sync copies staging and injects into the peer tree", async () => {
    const source = await tempDir("cli-int-src-");
    await makeWowTree(source);
    const target = await tempDir("cli-int-target-");
    await makeWowTree(target, {
      flavors: ["_retail_"],
      overrides: {
        "_retail_/WTF/Account/MAIN/SavedVariables/ElvUI.lua": ELVUI_LUA_LOCAL,
        "_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua": AUCTIONATOR_LUA_OLD,
      },
    });
    await setTreeMtime(target, T0);
    const appData = await tempDir("cli-int-sync-app-");
    const peerStaging = join(await tempDir("cli-int-peer-"), "staging");
    const result = await runCliProcess(
      [
        "sync-once",
        "--wow-dir",
        source,
        "--peer-wow-dir",
        target,
        "--app-data",
        appData,
        "--local-sync",
        peerStaging,
        "--json",
      ],
      "machine-sync",
    );
    assert.equal(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout) as {
      localSync: { copied: number } | null;
      inject: { applied: number };
    };
    assert.ok((report.localSync?.copied ?? 0) > 0);
    assert.ok(report.inject.applied > 0);
    const svDir = join(target, "_retail_", "WTF", "Account", "MAIN", "SavedVariables");
    assert.equal(await readFile(join(svDir, "Auctionator.lua"), "utf8"), AUCTIONATOR_LUA);
    assert.ok((await readFile(join(svDir, "ElvUI.lua"), "utf8")).includes("x = 777"));
  });
});
