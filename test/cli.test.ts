import assert from "node:assert/strict";
import { cp, mkdir, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  CLI_COMMANDS,
  HELP_TEXT,
  commonWowRoots,
  defaultAppDataDir,
  parseCliArgs,
  parseCliConfig,
  probeSyncthing,
  resolveEffectiveConfig,
  runCli,
  type CliDeps,
} from "../src/cli.js";
import { SingleInstanceLock } from "../src/core/lock.js";
import {
  AUCTIONATOR_LUA,
  AUCTIONATOR_LUA_OLD,
  ELVUI_LUA_LOCAL,
  makeWowTree,
  tempDir,
} from "./helpers/wow-fixture.js";

const T0 = Date.parse("2025-12-01T00:00:00.000Z");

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

interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCaptured(argv: string[], deps: CliDeps = {}): Promise<Captured> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    probeSyncthing: async () => ({ found: false }),
    ...deps,
  });
  return { code, stdout, stderr };
}

async function readJson(text: string): Promise<Record<string, unknown>> {
  return JSON.parse(text) as Record<string, unknown>;
}

describe("CLI argument parsing", () => {
  it("parses commands, values, and = forms", () => {
    const parsed = parseCliArgs(["extract", "--wow-dir=/tmp/wow", "--app-data", "/tmp/app", "--json"]);
    assert.equal(parsed.command, "extract");
    assert.equal(parsed.wowDir, "/tmp/wow");
    assert.equal(parsed.appData, "/tmp/app");
    assert.equal(parsed.json, true);
  });

  it("treats --help and help as help", () => {
    assert.equal(parseCliArgs(["--help"]).help, true);
    assert.equal(parseCliArgs(["extract", "--help"]).help, true);
    assert.equal(parseCliArgs(["help"]).help, true);
  });

  it("rejects unknown commands, flags, missing values, and peer flags on other commands", () => {
    assert.throws(() => parseCliArgs(["bogus"]), /unknown command/);
    assert.throws(() => parseCliArgs(["doctor", "--nope"]), /unknown flag/);
    assert.throws(() => parseCliArgs(["doctor", "--wow-dir"]), /requires a value/);
    assert.throws(() => parseCliArgs(["extract", "--peer-wow-dir", "/x"]), /only valid for sync-once/);
    assert.throws(() => parseCliArgs([]), /missing command/);
  });

  it("help lists every command", () => {
    for (const command of CLI_COMMANDS) assert.ok(HELP_TEXT.includes(command), command);
  });
});

describe("CLI config", () => {
  it("validates config JSON", () => {
    assert.deepEqual(parseCliConfig('{"wowDir": "/w", "debounceMs": 100}'), { wowDir: "/w", debounceMs: 100 });
    assert.throws(() => parseCliConfig("{nope"), /invalid JSON/);
    assert.throws(() => parseCliConfig('{"debounceMs": -1}'), /debounceMs/);
    assert.throws(() => parseCliConfig('{"wowDir": 3}'), /wowDir/);
  });

  it("prefers flags over config over OS defaults, and config debounceMs over settings", () => {
    const flags = parseCliArgs(["doctor", "--wow-dir", "/flag"]);
    const effective = resolveEffectiveConfig(
      flags,
      { wowDir: "/config", appData: "/cfg-app", debounceMs: 42, settings: { debounceMs: 7 } },
      { APPDATA: "C:\\Roam" },
      "win32",
      "C:\\Users\\x",
    );
    assert.equal(effective.wowDir, "/flag");
    assert.equal(effective.appData, "/cfg-app");
    assert.equal(effective.settings.debounceMs, 42);
    const defaults = resolveEffectiveConfig(parseCliArgs(["doctor"]), undefined, {}, "linux", "/home/x");
    assert.equal(defaults.appData, "/home/x/.local/share/syncdoodad");
  });

  it("computes OS app-data defaults and common WoW roots", () => {
    assert.equal(defaultAppDataDir({ APPDATA: "C:\\Roam" }, "win32", "C:\\Users\\x"), "C:\\Roam\\SyncDoodad");
    assert.equal(
      defaultAppDataDir({}, "darwin", "/Users/x"),
      "/Users/x/Library/Application Support/SyncDoodad",
    );
    assert.equal(defaultAppDataDir({ XDG_DATA_HOME: "/xdg" }, "linux", "/home/x"), "/xdg/syncdoodad");
    const roots = commonWowRoots({ ProgramFiles: "C:\\PF", "ProgramFiles(x86)": "C:\\PF86" }, "win32", "C:\\Users\\x");
    assert.ok(roots.includes("C:\\PF\\World of Warcraft"));
    assert.ok(roots.includes("C:\\PF86\\World of Warcraft"));
    assert.ok(commonWowRoots({}, "darwin", "/Users/x").includes("/Applications/World of Warcraft"));
    assert.ok(commonWowRoots({}, "linux", "/home/x").some((root) => root.includes("World of Warcraft")));
  });

  it("probes an explicit syncthing binary and an empty PATH", async () => {
    assert.deepEqual(await probeSyncthing("/no/such/syncthing", { env: { PATH: "" } }), { found: false });
    const dir = await tempDir("cli-syncthing-");
    const binary = join(dir, "syncthing");
    await writeFile(binary, "fake");
    const probe = await probeSyncthing(binary, {
      env: { PATH: "" },
      execFileText: async () => "syncthing v1.27.0\n",
    });
    assert.deepEqual(probe, { found: true, path: binary, version: "syncthing v1.27.0" });
    assert.deepEqual(await probeSyncthing(undefined, { env: { PATH: "" } }), { found: false });
  });
});

describe("CLI doctor / detect", () => {
  it("doctor reports flavors and add-ons as JSON, exit 0", async () => {
    const root = await tempDir("cli-doctor-");
    await makeWowTree(root);
    const result = await runCaptured(["doctor", "--wow-dir", root, "--json", "--app-data", await tempDir("cli-app-")]);
    assert.equal(result.code, 0, result.stderr);
    const report = await readJson(result.stdout);
    assert.equal(report["flavors"], 2);
    assert.equal(report["node"], process.version);
    assert.equal(typeof report["machineId"], "string");
    assert.deepEqual(report["syncthing"], { found: false });
    const installs = report["installs"] as Array<{ flavor: string; addons: Array<{ dirName: string }> }>;
    assert.deepEqual(installs.map((install) => install.flavor), ["_retail_", "_classic_"]);
    assert.ok(installs[0]!.addons.some((addon) => addon.dirName === "Auctionator"));
  });

  it("doctor exits 2 with no flavors and 2 for a missing --wow-dir", async () => {
    const empty = await tempDir("cli-empty-");
    const noFlavors = await runCaptured(["doctor", "--wow-dir", empty, "--json"]);
    assert.equal(noFlavors.code, 2);
    assert.deepEqual((await readJson(noFlavors.stdout))["flavors"], 0);
    const missing = await runCaptured(["doctor", "--wow-dir", join(empty, "nope")]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /error\[2\]: wow directory not found/);
  });

  it("detect prints installs + add-ons as JSON, exit 2 when empty", async () => {
    const root = await tempDir("cli-detect-");
    await makeWowTree(root);
    const result = await runCaptured(["detect", "--wow-dir", root]);
    assert.equal(result.code, 0, result.stderr);
    const report = await readJson(result.stdout);
    assert.equal((report["installs"] as unknown[]).length, 2);
    const empty = await runCaptured(["detect", "--wow-dir", await tempDir("cli-detect-empty-")]);
    assert.equal(empty.code, 2);
    assert.match(empty.stderr, /error\[2\]:/);
  });

  it("loads --config and rejects bad config with exit 1", async () => {
    const root = await tempDir("cli-config-");
    await makeWowTree(root);
    const appData = await tempDir("cli-config-app-");
    const configPath = join(await tempDir("cli-config-dir-"), "config.json");
    await writeFile(configPath, JSON.stringify({ wowDir: root, appData }));
    const ok = await runCaptured(["doctor", "--config", configPath, "--json"]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal((await readJson(ok.stdout))["appData"], appData);
    const badPath = join(await tempDir("cli-badcfg-"), "config.json");
    await writeFile(badPath, "{broken");
    const bad = await runCaptured(["doctor", "--config", badPath]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /error\[1\]:/);
  });

  it("usage errors exit 1 with the error[<code>] format and help", async () => {
    const result = await runCaptured(["bogus"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /error\[1\]: unknown command: bogus/);
    assert.ok(result.stderr.includes("sync-once"));
    const help = await runCaptured(["--help"]);
    assert.equal(help.code, 0);
    assert.equal(help.stdout, HELP_TEXT);
  });
});

describe("CLI extract / inject", () => {
  it("extracts to staging and prints per-file results", async () => {
    const root = await tempDir("cli-extract-");
    await makeWowTree(root);
    const appData = await tempDir("cli-extract-app-");
    const human = await runCaptured(["extract", "--wow-dir", root, "--app-data", appData]);
    assert.equal(human.code, 0, human.stderr);
    assert.match(human.stdout, /written .*Auctionator\.lua \(A\)/);
    assert.match(human.stdout, /extract: staged=\d+ skipped=\d+/);
    const json = await runCaptured(["extract", "--wow-dir", root, "--app-data", appData, "--json"], {
      machineId: "machine-1",
    });
    const report = await readJson(json.stdout);
    assert.ok((report["staged"] as number) >= 12);
    const files = report["files"] as Array<{ stagedRelativePath: string; class: string }>;
    assert.equal(files.find((file) => file.stagedRelativePath.endsWith("Auctionator.lua"))?.class, "A");
  });

  it("extract with no flavors exits 2", async () => {
    const result = await runCaptured(["extract", "--wow-dir", await tempDir("cli-extract-empty-")]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /error\[2\]:/);
  });

  it("injects newer Class A, preserves Class B movers, and snapshots first", async () => {
    const rootA = await tempDir("cli-inject-a-");
    await makeWowTree(rootA);
    const rootB = await tempDir("cli-inject-b-");
    await makeWowTree(rootB, {
      flavors: ["_retail_"],
      overrides: {
        "_retail_/WTF/Account/MAIN/SavedVariables/ElvUI.lua": ELVUI_LUA_LOCAL,
        "_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua": AUCTIONATOR_LUA_OLD,
      },
    });
    await setTreeMtime(rootB, T0);
    const appA = await tempDir("cli-inject-app-a-");
    const appB = await tempDir("cli-inject-app-b-");
    const extracted = await runCaptured(["extract", "--wow-dir", rootA, "--app-data", appA], { machineId: "machine-a" });
    assert.equal(extracted.code, 0, extracted.stderr);
    await cp(join(appA, "staging", "wow"), join(appB, "staging", "wow"), { recursive: true });
    const injected = await runCaptured(["inject", "--wow-dir", rootB, "--app-data", appB, "--json"], {
      machineId: "machine-b",
    });
    assert.equal(injected.code, 0, injected.stderr);
    const report = await readJson(injected.stdout);
    assert.ok((report["applied"] as number) > 0);
    assert.ok(((report["preservedPaths"] as string[]).join(" ")).includes("movers"));
    const svDir = join(rootB, "_retail_", "WTF", "Account", "MAIN", "SavedVariables");
    assert.equal(await readFile(join(svDir, "Auctionator.lua"), "utf8"), AUCTIONATOR_LUA);
    assert.ok((await readFile(join(svDir, "ElvUI.lua"), "utf8")).includes("x = 777"));
    // Snapshot taken before inject overwrote the game file.
    assert.ok((await readFile(`${join(svDir, "Auctionator.lua")}.bak`, "utf8")).includes(AUCTIONATOR_LUA_OLD.slice(0, 20)));
  });
});

describe("CLI sync-once", () => {
  it("extracts, copies staging to --local-sync, and injects into the peer", async () => {
    const source = await tempDir("cli-sync-src-");
    await makeWowTree(source);
    const target = await tempDir("cli-sync-target-");
    await makeWowTree(target, {
      flavors: ["_retail_"],
      overrides: {
        "_retail_/WTF/Account/MAIN/SavedVariables/ElvUI.lua": ELVUI_LUA_LOCAL,
        "_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua": AUCTIONATOR_LUA_OLD,
      },
    });
    await setTreeMtime(target, T0);
    const appData = await tempDir("cli-sync-app-");
    const peerStaging = join(await tempDir("cli-sync-peer-"), "staging");
    const result = await runCaptured(
      ["sync-once", "--wow-dir", source, "--peer-wow-dir", target, "--app-data", appData, "--local-sync", peerStaging, "--json"],
      { machineId: "machine-sync" },
    );
    assert.equal(result.code, 0, result.stderr);
    const report = await readJson(result.stdout);
    assert.ok((report["localSync"] as { copied: number }).copied > 0);
    assert.ok((report["inject"] as { applied: number }).applied > 0);
    const svDir = join(target, "_retail_", "WTF", "Account", "MAIN", "SavedVariables");
    assert.equal(await readFile(join(svDir, "Auctionator.lua"), "utf8"), AUCTIONATOR_LUA);
    assert.ok((await readFile(join(svDir, "ElvUI.lua"), "utf8")).includes("x = 777"));
    assert.ok(
      (await readFile(join(peerStaging, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "Auctionator.lua"), "utf8"))
        .includes("lastScan = 1700000000"),
    );
  });
});

describe("CLI watch", () => {
  it("runs the injected handle until SIGINT, then stops and releases the lock", async () => {
    const root = await tempDir("cli-watch-");
    await makeWowTree(root);
    const appData = await tempDir("cli-watch-app-");
    let signalHandler: ((signal: string) => void) | undefined;
    let started = false;
    let stopped = false;
    const pending = runCaptured(["watch", "--wow-dir", root, "--app-data", appData], {
      createWatchHandle: async () => ({
        start: async () => {
          started = true;
        },
        stop: async () => {
          stopped = true;
        },
      }),
      registerSignals: (handler) => {
        signalHandler = handler;
        return () => undefined;
      },
    });
    for (let attempt = 0; attempt < 200 && !started; attempt++) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
    }
    assert.ok(started, "watch handle should have started");
    signalHandler?.("SIGINT");
    const result = await pending;
    assert.equal(result.code, 0, result.stderr);
    assert.ok(stopped);
    await assert.rejects(() => readFile(join(appData, "syncdoodad.lock"), "utf8"));
  });

  it("exits 2 when another live instance holds the lock", async () => {
    const root = await tempDir("cli-watch-locked-");
    await makeWowTree(root);
    const appData = await tempDir("cli-watch-locked-app-");
    await mkdir(appData, { recursive: true });
    const lock = new SingleInstanceLock(join(appData, "syncdoodad.lock"), { pid: process.pid });
    await lock.acquire();
    let handleCreated = false;
    try {
      const result = await runCaptured(["watch", "--wow-dir", root, "--app-data", appData], {
        createWatchHandle: async () => {
          handleCreated = true;
          return { start: async () => undefined, stop: async () => undefined };
        },
        registerSignals: () => () => undefined,
      });
      assert.equal(result.code, 2);
      assert.match(result.stderr, /error\[2\]:/);
      assert.equal(handleCreated, false);
    } finally {
      await lock.release();
    }
  });
});
