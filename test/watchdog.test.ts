import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FakeClock } from "../src/core/time.js";
import { Watchdog, type WatchdogErrorContext } from "../src/engine/watchdog.js";
import { FakeProcessSource, type ProcessSource } from "../src/engine/process-source.js";
import type { SyncPlugin } from "../src/engine/plugin.js";

const WOW = { pid: 101, executable: "Wow.exe", args: [] };

async function flushMicrotasks(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

interface Harness {
  clock: FakeClock;
  source: FakeProcessSource;
  pauses: string[];
  unpauses: string[];
  errors: Array<{ error: unknown; context: WatchdogErrorContext }>;
  plugin: SyncPlugin;
  watchdog: Watchdog;
  stateChanges: Array<[string, string]>;
  stoppedCalls: number;
}

function makeHarness(overrides: {
  extract?: () => Promise<void> | void;
  pause?: (folderId: string) => Promise<void> | void;
  unpause?: (folderId: string) => Promise<void> | void;
  processSource?: ProcessSource;
  exitDebounceMs?: number;
} = {}): Harness {
  const clock = new FakeClock();
  const source = new FakeProcessSource();
  const pauses: string[] = [];
  const unpauses: string[] = [];
  const errors: Harness["errors"] = [];
  const stateChanges: Harness["stateChanges"] = [];
  const harness: Harness = {
    clock,
    source,
    pauses,
    unpauses,
    errors,
    plugin: {
      id: "wow",
      folderId: "wow-staging",
      extract: overrides.extract ?? (() => {}),
      inject: () => {},
    },
    watchdog: undefined as unknown as Watchdog,
    stateChanges,
    stoppedCalls: 0,
  };
  harness.watchdog = new Watchdog({
    plugin: harness.plugin,
    processSource: overrides.processSource ?? source,
    pauseFolder:
      overrides.pause ??
      (async (folderId) => {
        pauses.push(folderId);
      }),
    unpauseFolder:
      overrides.unpause ??
      (async (folderId) => {
        unpauses.push(folderId);
      }),
    clock,
    pollIntervalMs: 1000,
    ...(overrides.exitDebounceMs !== undefined ? { exitDebounceMs: overrides.exitDebounceMs } : {}),
    caseInsensitive: true,
    onError: (error, context) => {
      errors.push({ error, context });
    },
    onStateChange: (state, previous) => {
      stateChanges.push([state, previous]);
    },
    onStopped: () => {
      harness.stoppedCalls++;
    },
  });
  return harness;
}

describe("Watchdog launch/exit", () => {
  it("pauses immediately on launch and does not re-pause on steady polls", async () => {
    const h = makeHarness();
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    assert.deepEqual(h.pauses, ["wow-staging"]);
    assert.equal(h.watchdog.getState(), "running");
    await h.watchdog.pollOnce();
    assert.deepEqual(h.pauses, ["wow-staging"]);
  });

  it("does nothing while no game process is present", async () => {
    const h = makeHarness();
    await h.watchdog.pollOnce();
    assert.equal(h.watchdog.getState(), "stopped");
    assert.deepEqual(h.pauses, []);
  });

  it("waits the full 3 s debounce before extract + unpause", async () => {
    const h = makeHarness();
    let extracts = 0;
    h.plugin.extract = () => {
      extracts++;
    };
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    assert.equal(h.watchdog.getState(), "debouncing");
    h.clock.advance(2999);
    await flushMicrotasks();
    assert.equal(extracts, 0);
    assert.deepEqual(h.unpauses, []);
    h.clock.advance(1);
    await flushMicrotasks();
    assert.equal(extracts, 1);
    assert.deepEqual(h.unpauses, ["wow-staging"]);
    assert.equal(h.watchdog.getState(), "stopped");
    assert.equal(h.stoppedCalls, 1);
    assert.deepEqual(h.stateChanges, [
      ["running", "stopped"],
      ["debouncing", "running"],
      ["stopped", "debouncing"],
    ]);
  });

  it("cancels the debounce when the game relaunches inside the window", async () => {
    const h = makeHarness();
    let extracts = 0;
    h.plugin.extract = () => {
      extracts++;
    };
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(1500);
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    assert.equal(h.watchdog.getState(), "running");
    assert.deepEqual(h.pauses, ["wow-staging", "wow-staging"]);
    h.clock.advance(3000);
    await flushMicrotasks();
    assert.equal(extracts, 0);
    assert.deepEqual(h.unpauses, []);
    // A genuine exit afterwards still extracts.
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(3000);
    await flushMicrotasks();
    assert.equal(extracts, 1);
    assert.deepEqual(h.unpauses, ["wow-staging"]);
  });

  it("repeated polls while debouncing do not reset the debounce timer", async () => {
    const h = makeHarness();
    let extracts = 0;
    h.plugin.extract = () => {
      extracts++;
    };
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(2000);
    await h.watchdog.pollOnce(); // still absent — must not restart the 3 s
    h.clock.advance(1000);
    await flushMicrotasks();
    assert.equal(extracts, 1);
  });

  it("extract failure leaves the folder paused and reports via onError", async () => {
    const h = makeHarness({
      extract: async () => {
        throw new Error("staging write failed");
      },
    });
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(3000);
    await flushMicrotasks();
    assert.deepEqual(h.unpauses, []);
    assert.equal(h.watchdog.getState(), "stopped");
    assert.equal(h.stoppedCalls, 0);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0]?.context.phase, "extract");
    assert.match(String((h.errors[0]?.error as Error).message), /staging write failed/);
  });

  it("uses a configured exit debounce instead of the 3 s default", async () => {
    const h = makeHarness({ exitDebounceMs: 500 });
    let extracts = 0;
    h.plugin.extract = () => {
      extracts++;
    };
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(499);
    await flushMicrotasks();
    assert.equal(extracts, 0);
    h.clock.advance(1);
    await flushMicrotasks();
    assert.equal(extracts, 1);
  });

  it("matches executables case-insensitively only when configured", async () => {
    const h = makeHarness();
    h.source.add({ pid: 1, executable: "WOW.EXE", args: [] });
    await h.watchdog.pollOnce();
    assert.deepEqual(h.pauses, ["wow-staging"]);
  });
});

describe("Watchdog error routing", () => {
  it("routes process-source failures to onError without changing state", async () => {
    const failing: ProcessSource = {
      async listProcesses() {
        throw new Error("ps died");
      },
    };
    const h = makeHarness({ processSource: failing });
    await h.watchdog.pollOnce();
    assert.equal(h.watchdog.getState(), "stopped");
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0]?.context.phase, "poll");
  });

  it("retries a failed pause on the next poll while running", async () => {
    let attempts = 0;
    const h = makeHarness({
      pause: async () => {
        attempts++;
        if (attempts === 1) throw new Error("syncthing busy");
      },
    });
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    assert.equal(attempts, 1);
    assert.equal(h.errors[0]?.context.phase, "pause");
    assert.equal(h.watchdog.getState(), "running");
    await h.watchdog.pollOnce();
    assert.equal(attempts, 2);
    assert.equal(h.errors.length, 1);
    await h.watchdog.pollOnce();
    assert.equal(attempts, 2); // pause confirmed: no further attempts
  });

  it("routes an unpause failure to onError and skips onStopped", async () => {
    const h = makeHarness({
      unpause: async () => {
        throw new Error("unpause failed");
      },
    });
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    h.clock.advance(3000);
    await flushMicrotasks();
    assert.equal(h.stoppedCalls, 0);
    assert.equal(h.errors.length, 1);
    assert.equal(h.errors[0]?.context.phase, "unpause");
  });

  it("never rejects pollOnce, even when the error handler throws", async () => {
    const clock = new FakeClock();
    const watchdog = new Watchdog({
      plugin: { id: "wow", folderId: "wow-staging", extract: () => {}, inject: () => {} },
      processSource: {
        async listProcesses() {
          throw new Error("boom");
        },
      },
      pauseFolder: async () => {},
      unpauseFolder: async () => {},
      clock,
      onError: () => {
        throw new Error("handler exploded");
      },
    });
    await watchdog.pollOnce(); // must resolve, not reject
  });
});

describe("Watchdog start/stop", () => {
  it("polls on the clock interval until stopped", async () => {
    const h = makeHarness();
    h.source.add(WOW);
    h.watchdog.start();
    h.clock.advance(999);
    await flushMicrotasks();
    assert.deepEqual(h.pauses, []);
    h.clock.advance(1);
    await flushMicrotasks();
    assert.deepEqual(h.pauses, ["wow-staging"]);
    h.watchdog.stop();
    assert.equal(h.clock.pendingCount, 0);
    h.source.clear();
    h.clock.advance(10_000);
    await flushMicrotasks();
    assert.equal(h.watchdog.getState(), "running"); // no further polls
  });

  it("stop cancels a pending debounce and is idempotent", async () => {
    const h = makeHarness();
    let extracts = 0;
    h.plugin.extract = () => {
      extracts++;
    };
    h.source.add(WOW);
    await h.watchdog.pollOnce();
    h.source.clear();
    await h.watchdog.pollOnce();
    assert.equal(h.watchdog.isDebouncing(), true);
    h.watchdog.stop();
    h.watchdog.stop();
    assert.equal(h.clock.pendingCount, 0);
    h.clock.advance(10_000);
    await flushMicrotasks();
    assert.equal(extracts, 0);
  });

  it("start is idempotent", () => {
    const h = makeHarness();
    h.watchdog.start();
    h.watchdog.start();
    assert.equal(h.clock.pendingCount, 1);
    h.watchdog.stop();
  });
});
