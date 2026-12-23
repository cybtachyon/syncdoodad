import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  SyncthingError,
  SyncthingSupervisor,
  type Spawner,
  type SpawnerChild,
} from "../src/syncthing/index.js";
import { SyncthingStubServer } from "./helpers/syncthing-stub.js";

async function tempAppData(): Promise<string> {
  return mkdtemp(join(tmpdir(), "syncdoodad-supervisor-"));
}

async function cleanup(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

function configXmlFor(stub: SyncthingStubServer): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<configuration version="36">',
    `    <gui enabled="true" tls="false" address="127.0.0.1:${stub.port}" apikey="fake-api-key">`,
    `        <address>127.0.0.1:${stub.port}</address>`,
    "        <apikey>fake-api-key</apikey>",
    "    </gui>",
    "</configuration>",
    "",
  ].join("\n");
}

/** Fake child whose kill() emits "exit" synchronously; records kill signals. */
class FakeChild implements SpawnerChild {
  readonly pid = 4242;
  readonly killCalls: Array<string | undefined> = [];
  private exitListener: ((code: number | null, signal: string | null) => void) | undefined;
  exited = false;

  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown {
    this.exitListener = listener;
    return this;
  }

  kill(signal?: string): boolean {
    this.killCalls.push(signal);
    if (!this.exited) {
      this.exited = true;
      this.exitListener?.(null, signal ?? "SIGTERM");
    }
    return true;
  }
}

interface SpawnCapture {
  command: string;
  args: string[];
  options: { detached?: boolean; windowsHide?: boolean };
  child: FakeChild;
}

/** Spawner that writes config.xml (pointing at the stub) and returns a FakeChild. */
function fakeSpawner(stub: SyncthingStubServer, captures: SpawnCapture[]): Spawner {
  return (command, args, options) => {
    const homeArg = args.find((arg) => arg.startsWith("--home="));
    assert.ok(homeArg !== undefined, "supervisor must pass --home");
    const child = new FakeChild();
    captures.push({ command, args, options, child });
    writeFileSync(join(homeArg.slice("--home=".length), "config.xml"), configXmlFor(stub), "utf8");
    return child;
  };
}

type SupervisorOverrides = Omit<
  ConstructorParameters<typeof SyncthingSupervisor>[0],
  "appDataDir"
>;

async function startedSupervisor(
  stub: SyncthingStubServer,
  appData: string,
  overrides: SupervisorOverrides = {},
): Promise<{ supervisor: SyncthingSupervisor; captures: SpawnCapture[] }> {
  const captures: SpawnCapture[] = [];
  const supervisor = new SyncthingSupervisor({
    appDataDir: appData,
    spawner: fakeSpawner(stub, captures),
    pollIntervalMs: 10,
    killTimeoutMs: 200,
    ...overrides,
  });
  await supervisor.start();
  return { supervisor, captures };
}

describe("SyncthingSupervisor.start", () => {
  it("spawns with the isolation args, parses config.xml, and health-checks", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    try {
      const { supervisor, captures } = await startedSupervisor(stub, appData, {
        platform: "linux",
        processGroupKill: () => {},
      });
      assert.equal(captures.length, 1);
      assert.deepEqual(captures[0]?.args, [
        "--no-browser",
        `--home=${join(appData, "syncthing")}`,
        "--gui-address=127.0.0.1:0",
      ]);
      assert.equal(captures[0]?.options.detached, true);
      assert.equal(captures[0]?.command, "syncthing");
      assert.equal(supervisor.isRunning(), true);
      assert.equal(supervisor.getParsedConfig()?.apiKey, "fake-api-key");
      assert.equal(supervisor.getParsedConfig()?.port, stub.port);
      assert.equal(supervisor.getClient()?.baseUrl, stub.baseUrl);
      assert.ok(stub.requestsFor("GET", "/rest/system/status").length >= 1);
      // Starting again is a no-op: same client, no second spawn.
      const again = await supervisor.start();
      assert.equal(again, supervisor.getClient());
      assert.equal(captures.length, 1);
      await supervisor.stop();
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("fails when the child exits before writing config.xml", async () => {
    const appData = await tempAppData();
    try {
      const supervisor = new SyncthingSupervisor({
        appDataDir: appData,
        spawner: () => {
          const child = new FakeChild();
          child.kill(); // simulate immediate exit before config appears
          return child;
        },
        pollIntervalMs: 10,
        startupTimeoutMs: 500,
        killTimeoutMs: 50,
      });
      await assert.rejects(supervisor.start(), SyncthingError);
      assert.equal(supervisor.isRunning(), false);
    } finally {
      await cleanup(appData);
    }
  });

  it("times out waiting for config.xml and kills the child", async () => {
    const appData = await tempAppData();
    try {
      let child: FakeChild | undefined;
      const supervisor = new SyncthingSupervisor({
        appDataDir: appData,
        spawner: () => {
          child = new FakeChild();
          return child;
        },
        platform: "linux",
        processGroupKill: () => {},
        pollIntervalMs: 10,
        startupTimeoutMs: 120,
        killTimeoutMs: 100,
      });
      await assert.rejects(supervisor.start(), /Timed out.*config\.xml/);
      assert.equal(child?.exited, true, "failed start must kill the child");
    } finally {
      await cleanup(appData);
    }
  });
});

describe("SyncthingSupervisor.stop", () => {
  it("kills the whole process group on Unix and is idempotent", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    const groupKills: number[] = [];
    try {
      const { supervisor, captures } = await startedSupervisor(stub, appData, {
        platform: "linux",
        processGroupKill: (pid) => groupKills.push(pid),
      });
      await supervisor.stop();
      assert.deepEqual(groupKills, [4242]);
      assert.ok((captures[0]?.child.killCalls.length ?? 0) >= 1);
      assert.equal(supervisor.isRunning(), false);
      assert.equal(supervisor.getClient(), undefined);
      await supervisor.stop(); // second stop must be a no-op
      assert.deepEqual(groupKills, [4242]);
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("uses the tree kill on Windows and falls back to child.kill()", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    const treeKills: number[] = [];
    try {
      const { supervisor, captures } = await startedSupervisor(stub, appData, {
        platform: "win32",
        treeKill: async (child) => {
          treeKills.push(child.pid as number);
          child.kill(); // taskkill succeeded: child exits
        },
      });
      await supervisor.stop();
      assert.deepEqual(treeKills, [4242]);
      assert.equal(captures[0]?.child.exited, true);
      await supervisor.stop();
      assert.deepEqual(treeKills, [4242]);
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("falls back to child.kill() when the Windows tree kill fails", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    try {
      const { supervisor, captures } = await startedSupervisor(stub, appData, {
        platform: "win32",
        treeKill: async () => {
          throw new Error("taskkill failed");
        },
      });
      await supervisor.stop();
      assert.equal(captures[0]?.child.exited, true);
      assert.ok((captures[0]?.child.killCalls.length ?? 0) >= 1);
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });
});

describe("SyncthingSupervisor.ensureFolder", () => {
  it("creates the folder via PUT, preserving other folders and devices", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    try {
      const { supervisor } = await startedSupervisor(stub, appData, {
        platform: "linux",
        processGroupKill: () => {},
      });
      const created = await supervisor.ensureFolder("wow-staging", "/data/staging/wow", "WoW Staging");
      assert.equal(created.id, "wow-staging");
      assert.equal(created.path, "/data/staging/wow");
      assert.equal(created.type, "sendreceive");
      assert.equal(created.paused, false);
      assert.deepEqual(created.devices, [{ id: "DEVICEID-ONE" }]);
      const puts = stub.requestsFor("PUT", "/rest/config");
      assert.equal(puts.length, 1);
      const written = JSON.parse(puts[0]?.body ?? "{}") as Record<string, unknown>;
      const folders = written["folders"] as Array<Record<string, unknown>>;
      assert.deepEqual(folders.map((folder) => folder["id"]), ["existing-folder", "wow-staging"]);
      assert.deepEqual(written["devices"], stub.config["devices"]);
      await supervisor.stop();
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("is idempotent: a second identical call performs no PUT", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    try {
      const { supervisor } = await startedSupervisor(stub, appData, {
        platform: "linux",
        processGroupKill: () => {},
      });
      await supervisor.ensureFolder("wow-staging", "/data/staging/wow", "WoW Staging");
      const again = await supervisor.ensureFolder("wow-staging", "/data/staging/wow", "WoW Staging");
      assert.equal(again.path, "/data/staging/wow");
      assert.equal(stub.requestsFor("PUT", "/rest/config").length, 1);
      await supervisor.stop();
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("updates path/label of an existing folder", async () => {
    const stub = await new SyncthingStubServer().start();
    const appData = await tempAppData();
    try {
      const { supervisor } = await startedSupervisor(stub, appData, {
        platform: "linux",
        processGroupKill: () => {},
      });
      const updated = await supervisor.ensureFolder("existing-folder", "/data/moved", "Moved");
      assert.equal(updated.path, "/data/moved");
      assert.equal(updated.label, "Moved");
      assert.equal(stub.requestsFor("PUT", "/rest/config").length, 1);
      await supervisor.stop();
    } finally {
      await cleanup(appData);
      await stub.close();
    }
  });

  it("throws before start()", async () => {
    const appData = await tempAppData();
    try {
      const supervisor = new SyncthingSupervisor({ appDataDir: appData });
      await assert.rejects(supervisor.ensureFolder("x", "/y"), SyncthingError);
    } finally {
      await cleanup(appData);
    }
  });
});

/**
 * Fake `syncthing` executable: a Node script that writes a real
 * config.xml (ephemeral port) and serves the REST surface used by
 * the supervisor, then stays alive until killed. Proves the real
 * spawn/health-check/stop path with no real Syncthing binary.
 */
function fakeSyncthingScript(): string {
  return [
    'const http = require("node:http");',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "const home = process.argv.slice(2).find((a) => a.startsWith('--home='))?.slice('--home='.length);",
    'let config = { version: 36, folders: [], devices: [{ deviceID: "FAKE-DEVICE" }], gui: {}, options: {} };',
    'const server = http.createServer((req, res) => {',
    "  const chunks = [];",
    "  req.on('data', (c) => chunks.push(c));",
    "  req.on('end', () => {",
    "    const body = Buffer.concat(chunks).toString('utf8');",
    "    res.writeHead(200, { 'Content-Type': 'application/json' });",
    "    if (req.method === 'GET' && req.url === '/rest/system/status') return res.end(JSON.stringify({ myID: 'FAKE-DEVICE', version: 'v0.0.0-fake', uptime: 1 }));",
    "    if (req.method === 'GET' && req.url === '/rest/config') return res.end(JSON.stringify(config));",
    "    if (req.method === 'PUT' && req.url === '/rest/config') { config = JSON.parse(body); return res.end('{}'); }",
    "    const m = /^\\/rest\\/config\\/folders\\/(.+)$/.exec(req.url);",
    "    if (req.method === 'PATCH' && m) { const f = config.folders.find((x) => x.id === decodeURIComponent(m[1])); if (f) Object.assign(f, JSON.parse(body)); return res.end('{}'); }",
    "    if (req.method === 'GET' && req.url.startsWith('/rest/events')) return res.end('[]');",
    "    res.writeHead(404); res.end('{}');",
    "  });",
    "});",
    "server.listen(0, '127.0.0.1', () => {",
    "  const port = server.address().port;",
    "  fs.mkdirSync(home, { recursive: true });",
    "  fs.writeFileSync(path.join(home, 'config.xml'), '<?xml version=\"1.0\"?><configuration><gui><address>127.0.0.1:' + port + '</address><apikey>fake-script-key</apikey></gui></configuration>');",
    "});",
    "",
  ].join("\n");
}

describe("SyncthingSupervisor with a real (fake) child process", () => {
  it("start -> health -> ensureFolder -> stop actually kills the process", async () => {
    const appData = await tempAppData();
    const scriptPath = join(appData, "fake-syncthing.js");
    await writeFile(scriptPath, fakeSyncthingScript(), "utf8");
    let spawnedPid: number | undefined;
    const supervisor = new SyncthingSupervisor({
      appDataDir: appData,
      // Run the fake script with the real Node binary, real spawn.
      spawner: (command, args, options) => {
        const child = spawn(process.execPath, [scriptPath, ...args], options);
        spawnedPid = child.pid;
        return child as unknown as SpawnerChild;
      },
      pollIntervalMs: 25,
      startupTimeoutMs: 10_000,
      killTimeoutMs: 5_000,
    });
    try {
      const client = await supervisor.start();
      assert.equal(supervisor.isRunning(), true);
      assert.equal(supervisor.getParsedConfig()?.apiKey, "fake-script-key");
      assert.equal((await client.getSystemStatus()).myID, "FAKE-DEVICE");
      const folder = await supervisor.ensureFolder("wow-staging", join(appData, "staging", "wow"), "WoW");
      assert.equal(folder.id, "wow-staging");
      assert.equal(typeof spawnedPid, "number");
      await supervisor.stop();
      assert.equal(supervisor.isRunning(), false);
      // The real process must be gone (no orphan left holding locks).
      assert.throws(() => process.kill(spawnedPid as number, 0), /ESRCH/);
    } finally {
      await supervisor.stop();
      await cleanup(appData);
    }
  });
});
