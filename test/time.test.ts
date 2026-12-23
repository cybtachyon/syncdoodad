import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EXIT_DEBOUNCE_MS,
  FakeClock,
  SystemClock,
  debounce,
} from "../src/core/time.js";

describe("EXIT_DEBOUNCE_MS", () => {
  it("is the documented 3 seconds", () => {
    assert.equal(EXIT_DEBOUNCE_MS, 3000);
  });
});

describe("FakeClock", () => {
  it("only moves when advanced", () => {
    const clock = new FakeClock(100);
    assert.equal(clock.now(), 100);
    clock.advance(50);
    assert.equal(clock.now(), 150);
  });

  it("fires timers in due order and observes due time inside callbacks", () => {
    const clock = new FakeClock();
    const seen: Array<[string, number]> = [];
    clock.setTimeout(() => seen.push(["late", clock.now()]), 200);
    clock.setTimeout(() => seen.push(["early", clock.now()]), 100);
    clock.advance(150);
    assert.deepEqual(seen, [["early", 100]]);
    clock.advance(50);
    assert.deepEqual(seen, [
      ["early", 100],
      ["late", 200],
    ]);
  });

  it("fires timers scheduled by callbacks inside the same window", () => {
    const clock = new FakeClock();
    const seen: string[] = [];
    clock.setTimeout(() => {
      seen.push("outer");
      clock.setTimeout(() => seen.push("inner"), 10);
    }, 10);
    clock.advance(20);
    assert.deepEqual(seen, ["outer", "inner"]);
  });

  it("clearTimeout removes a pending timer", () => {
    const clock = new FakeClock();
    let fired = false;
    const handle = clock.setTimeout(() => {
      fired = true;
    }, 10);
    clock.clearTimeout(handle);
    clock.advance(100);
    assert.equal(fired, false);
    assert.equal(clock.pendingCount, 0);
  });

  it("sleep resolves only after the clock advances", async () => {
    const clock = new FakeClock();
    let done = false;
    const sleeping = clock.sleep(3000).then(() => {
      done = true;
    });
    clock.advance(2999);
    await Promise.resolve();
    assert.equal(done, false);
    clock.advance(1);
    await sleeping;
    assert.equal(done, true);
  });

  it("rejects negative advances", () => {
    assert.throws(() => new FakeClock().advance(-1), RangeError);
  });
});

describe("SystemClock", () => {
  it("reports a plausible epoch time", () => {
    assert.ok(Math.abs(new SystemClock().now() - Date.now()) < 1000);
  });
});

describe("debounce", () => {
  it("coalesces rapid calls into one trailing invocation with the last args", () => {
    const clock = new FakeClock();
    const calls: Array<[number, string]> = [];
    const debounced = debounce(
      (n: number, label: string) => {
        calls.push([n, label]);
      },
      EXIT_DEBOUNCE_MS,
      clock,
    );
    debounced(1, "first");
    clock.advance(1000);
    debounced(2, "second");
    clock.advance(1000);
    debounced(3, "third");
    clock.advance(2999);
    assert.deepEqual(calls, []);
    clock.advance(1);
    assert.deepEqual(calls, [[3, "third"]]);
  });

  it("does not fire twice for a single call", () => {
    const clock = new FakeClock();
    let count = 0;
    const debounced = debounce(() => {
      count++;
    }, 100, clock);
    debounced();
    clock.advance(100);
    clock.advance(1000);
    assert.equal(count, 1);
  });

  it("cancel drops a pending invocation", () => {
    const clock = new FakeClock();
    let count = 0;
    const debounced = debounce(() => {
      count++;
    }, 100, clock);
    debounced();
    assert.equal(debounced.pending(), true);
    debounced.cancel();
    assert.equal(debounced.pending(), false);
    clock.advance(1000);
    assert.equal(count, 0);
  });

  it("flush invokes immediately with the latest args", async () => {
    const clock = new FakeClock();
    const calls: number[] = [];
    const debounced = debounce((n: number) => {
      calls.push(n);
    }, 1000, clock);
    debounced(1);
    debounced(2);
    await debounced.flush();
    assert.deepEqual(calls, [2]);
    clock.advance(2000);
    assert.deepEqual(calls, [2]);
  });

  it("flush with nothing pending is a no-op", async () => {
    const clock = new FakeClock();
    let count = 0;
    const debounced = debounce(() => {
      count++;
    }, 100, clock);
    await debounced.flush();
    assert.equal(count, 0);
  });

  it("routes timer-path rejections to onError instead of leaving them unhandled", async () => {
    const clock = new FakeClock();
    const failure = new Error("boom");
    const errors: unknown[] = [];
    let calls = 0;
    const debounced = debounce(
      async () => {
        calls++;
        throw failure;
      },
      100,
      clock,
      (error) => {
        errors.push(error);
      },
    );
    debounced();
    clock.advance(100);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.deepEqual(errors, [failure]);
    assert.equal(debounced.pending(), false);
  });

  it("still rejects from flush() so awaiters see explicit-path failures", async () => {
    const clock = new FakeClock();
    const failure = new Error("boom");
    const debounced = debounce(async () => {
      throw failure;
    }, 100, clock);
    debounced();
    await assert.rejects(() => debounced.flush(), (error: unknown) => error === failure);
  });

  it("keeps working after a timer-path failure", async () => {
    const clock = new FakeClock();
    let shouldFail = true;
    const calls: number[] = [];
    const debounced = debounce(
      async (n: number) => {
        if (shouldFail) throw new Error("boom");
        calls.push(n);
      },
      100,
      clock,
      () => {},
    );
    debounced(1);
    clock.advance(100);
    await Promise.resolve();
    await Promise.resolve();
    shouldFail = false;
    debounced(2);
    clock.advance(100);
    await Promise.resolve();
    assert.deepEqual(calls, [2]);
  });
});
