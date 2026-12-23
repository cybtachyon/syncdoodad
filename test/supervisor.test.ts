import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { FakeClock } from "../src/core/time.js";
import { Supervisor, type SupervisorErrorContext, type SyncthingControl } from "../src/engine/supervisor.js";
import { FakeProcessSource } from "../src/engine/process-source.js";
import type { SyncPlugin } from "../src/engine/plugin.js";
import type { SyncthingClient, SyncEvent } from "../src/syncthing/client.js";

const WOW = { pid: 101, executable: "Wow.exe", args: [] };

async function flushMicrotasks(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "syncdoodad-supervisor-engine-")));
}

function folderCompletion(folder: string, id = 1): SyncEvent {
  return { type: "FolderCompletion", id, folder, completion: 100, raw: {} };
}

function itemFinished(folder: string, id = 1): SyncEvent {
  return {
    type: "ItemFinished",
    id,
    folder,
    item: "SavedVariables.lua",
    action: "update",
    raw: {},
  };
}

/** Fake Syncthing REST surface: records pause calls, serves queued events. */
class FakeClient {
  readonly pauseCalls: Array<[string, boolean]> = [];
  eventQueue: SyncEvent[] = [];
  private nextSince = 0;

  async setFolderPaused(folderId: string, paused: boolean): Promise<void> {
    this.pauseCalls.push([folderId, paused]);
  }

  async getEvents(since: number, _timeout: number): Promise<{ events: SyncEvent[]; nextSince: number }> {
    const events = this.eventQueue;
    this.eventQueue = [];
    for (const event of events) this.nextSince = Math.max(this.nextSince, event.id);
    return { events, nextSince: Math.max(since, this.nextSince) };
  }
}

class FakeSyncthingControl implements SyncthingControl {
  readonly client = new FakeClient();
  startCalls = 0;
  stopCalls = 0;

  async start(): Promise<unknown> {
    this.startCalls++;
    return this.client;
  }

  async stop(): Promise<void> {
    this.stopCalls++;
  }

  getClient(): SyncthingClient | undefined {
    return this.client as unknown as SyncthingClient;
  }
}

interface Harness {
  clock: FakeClock;
  source: FakeProcessSource;
  control: FakeSyncthingControl;
  errors: Array<{ error: unknown; context: SupervisorErrorContext }>;
  supervisor: Supervisor;
}

function makeHarness(
  plugins: SyncPlugin[],
  overrides: {
    snapshotFn?: (path: string, maxBackups: number) => Promise<string | undefined>;
  } = {},
): Harness {
  const clock = new FakeClock();
  const source = new FakeProcessSource();
  const control = new FakeSyncthingControl();
  const errors: Harness["errors"] = [];
  const supervisor = new Supervisor({
    plugins,
    syncthing: control,
    processSource: source,
    clock,
    pollIntervalMs: 1000,
    exitDebounceMs: 3000,
    eventPollIntervalMs: 1000,
    ...(overrides.snapshotFn !== undefined ? { snapshotFn: overrides.snapshotFn } : {}),
    onError: (error, context) => {
      errors.push({ error, context });
    },
  });
  return { clock, source, control, errors, supervisor };
}

function recordingPlugin(
  id: string,
  folderId: string,
  behaviour: {
    targets?: () => string[] | Promise<string[]>;
    inject?: () => Promise<void> | void;
    extract?: () => Promise<void> | void;
  } = {},
): { plugin: SyncPlugin; extracts: number[]; injects: number[] } {
  const extracts: number[] = [];
  const injects: number[] = [];
  const plugin: SyncPlugin = {
    id,
    folderId,
    extract: () => {
      extracts.push(1);
      return behaviour.extract?.();
    },
    inject: () => {
      injects.push(1);
      return behaviour.inject?.();
    },
    ...(behaviour.targets !== undefined ? { getInjectTargets: behaviour.targets } : {}),
  };
  return { plugin, extracts, injects };
}

describe("Supervisor.handleEvent", () => {
  it("injects while stopped and snapshots targets first", async () => {
    const dir = await tempDir();
    const target = join(dir, "SavedVariables.lua");
    await writeFile(target, "game-v1");
    const { plugin, injects } = recordingPlugin("wow", "wow-staging", {
      targets: () => [target],
      inject: async () => {
        await writeFile(target, "synced");
      },
    });
    const h = makeHarness([plugin]);
    await h.supervisor.handleEvent(folderCompletion("wow-staging"));
    assert.equal(injects.length, 1);
    assert.equal(await readFile(target, "utf8"), "synced");
    assert.equal(await readFile(`${target}.bak`, "utf8"), "game-v1");
    assert.deepEqual(h.supervisor.pendingPlugins(), []);
  });

  it("handles ItemFinished and ignores other events and folders", async () => {
    const { plugin, injects } = recordingPlugin("wow", "wow-staging");
    const h = makeHarness([plugin]);
    await h.supervisor.handleEvent(itemFinished("wow-staging"));
    assert.equal(injects.length, 1);
    await h.supervisor.handleEvent(folderCompletion("someone-elses-folder", 2));
    await h.supervisor.handleEvent({ type: "ConfigSaved", id: 3, raw: {} });
    await h.supervisor.handleEvent({ type: "FolderSummary", id: 4, folder: "wow-staging", raw: {} });
    assert.equal(injects.length, 1);
  });

  it("serializes concurrent injects for one plugin", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolvePromise) => {
      releaseFirst = resolvePromise;
    });
    const order: string[] = [];
    const { plugin } = recordingPlugin("wow", "wow-staging", {
      inject: async () => {
        order.push("start");
        await firstGate;
        order.push("end");
      },
    });
    const h = makeHarness([plugin]);
    const first = h.supervisor.handleEvent(folderCompletion("wow-staging", 1));
    const second = h.supervisor.handleEvent(folderCompletion("wow-staging", 2));
    await flushMicrotasks();
    assert.deepEqual(order, ["start"]); // second is still queued on the mutex
    releaseFirst();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["start", "end", "start", "end"]);
  });

  it("isolates a failing plugin from the others", async () => {
    const bad = recordingPlugin("bad", "bad-staging", {
      inject: async () => {
        throw new Error("bad inject");
      },
    });
    const good = recordingPlugin("good", "good-staging");
    const h = makeHarness([bad.plugin, good.plugin]);
    await h.supervisor.handleEvents([folderCompletion("bad-staging", 1), folderCompletion("good-staging", 2)]);
    assert.equal(bad.injects.length, 1);
    assert.equal(good.injects.length, 1);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0]?.context.pluginId, "bad");
    assert.equal(h.errors[0]?.context.phase, "inject");
  });

  it("aborts inject when a snapshot fails", async () => {
    const { plugin, injects } = recordingPlugin("wow", "wow-staging", {
      targets: () => ["somewhere.lua"],
    });
    const h = makeHarness([plugin], {
      snapshotFn: async () => {
        throw new Error("disk full");
      },
    });
    await h.supervisor.handleEvent(folderCompletion("wow-staging"));
    assert.equal(injects.length, 0);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0]?.context.phase, "snapshot");
  });

  it("rejects duplicate plugin ids", () => {
    const { plugin } = recordingPlugin("wow", "wow-staging");
    assert.throws(
      () => makeHarness([plugin, plugin]),
      /Duplicate plugin id/,
    );
  });
});

describe("Supervisor deferral", () => {
  it("defers an incoming event while running and injects after exit", async () => {
    const { plugin, extracts, injects } = recordingPlugin("wow", "wow-staging");
    const h = makeHarness([plugin]);
    await h.supervisor.start();
    h.source.add(WOW);
    h.clock.advance(1000);
    await flushMicrotasks();
    assert.deepEqual(h.control.client.pauseCalls, [["wow-staging", true]]);
    assert.equal(h.supervisor.isGameRunning("wow"), true);

    await h.supervisor.handleEvent(folderCompletion("wow-staging"));
    assert.equal(injects.length, 0);
    assert.deepEqual(h.supervisor.pendingPlugins(), ["wow"]);

    h.source.clear();
    h.clock.advance(1000); // poll sees the exit → debounce starts
    await flushMicrotasks();
    assert.equal(injects.length, 0);
    h.clock.advance(3000); // debounce expires → extract, unpause, inject
    await flushMicrotasks();
    assert.equal(extracts.length, 1);
    assert.deepEqual(h.control.client.pauseCalls, [
      ["wow-staging", true],
      ["wow-staging", false],
    ]);
    assert.equal(injects.length, 1);
    assert.deepEqual(h.supervisor.pendingPlugins(), []);
  });

  it("keeps a deferred inject pending when extract fails", async () => {
    const { plugin, injects } = recordingPlugin("wow", "wow-staging", {
      extract: async () => {
        throw new Error("extract failed");
      },
    });
    const h = makeHarness([plugin]);
    await h.supervisor.start();
    h.source.add(WOW);
    h.clock.advance(1000);
    await flushMicrotasks();
    await h.supervisor.handleEvent(folderCompletion("wow-staging"));
    h.source.clear();
    h.clock.advance(1000);
    await flushMicrotasks();
    h.clock.advance(3000);
    await flushMicrotasks();
    assert.equal(injects.length, 0);
    assert.deepEqual(h.supervisor.pendingPlugins(), ["wow"]);
    // Folder was left paused: no unpause call.
    assert.deepEqual(h.control.client.pauseCalls, [["wow-staging", true]]);
    assert.ok(h.errors.some((entry) => entry.context.phase === "extract"));
  });

  it("picks up events from the event poll loop", async () => {
    const { plugin, injects } = recordingPlugin("wow", "wow-staging");
    const h = makeHarness([plugin]);
    h.control.client.eventQueue = [folderCompletion("wow-staging", 1)];
    await h.supervisor.start();
    h.clock.advance(1000);
    await flushMicrotasks();
    assert.equal(injects.length, 1);
  });
});

describe("Supervisor start/stop", () => {
  it("stops the event poll, watchdogs and sidecar, idempotently", async () => {
    const { plugin } = recordingPlugin("wow", "wow-staging");
    const h = makeHarness([plugin]);
    await h.supervisor.start();
    assert.equal(h.supervisor.isRunning(), true);
    assert.equal(h.control.startCalls, 1);
    h.source.add(WOW);
    h.clock.advance(1000);
    await flushMicrotasks();
    assert.deepEqual(h.control.client.pauseCalls, [["wow-staging", true]]);

    await h.supervisor.stop();
    await h.supervisor.stop();
    assert.equal(h.supervisor.isRunning(), false);
    assert.equal(h.control.stopCalls, 1);
    assert.equal(h.clock.pendingCount, 0);
    h.source.clear();
    h.clock.advance(10_000);
    await flushMicrotasks();
    // No further polls after stop: no second pause/unpause.
    assert.deepEqual(h.control.client.pauseCalls, [["wow-staging", true]]);
  });

  it("start is idempotent", async () => {
    const { plugin } = recordingPlugin("wow", "wow-staging");
    const h = makeHarness([plugin]);
    await h.supervisor.start();
    await h.supervisor.start();
    assert.equal(h.control.startCalls, 1);
    await h.supervisor.stop();
  });

  it("propagates a Syncthing start failure and stops the watchdogs", async () => {
    const { plugin } = recordingPlugin("wow", "wow-staging");
    const control: SyncthingControl = {
      async start() {
        throw new Error("no syncthing");
      },
      async stop() {},
      getClient() {
        return undefined;
      },
    };
    const supervisor = new Supervisor({
      plugins: [plugin],
      syncthing: control,
      processSource: new FakeProcessSource(),
      clock: new FakeClock(),
    });
    await assert.rejects(() => supervisor.start(), /no syncthing/);
    assert.equal(supervisor.isRunning(), false);
  });
});
