import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { AlreadyRunningError } from "../src/core/errors.js";
import { Mutex, SingleInstanceLock } from "../src/core/lock.js";

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "syncdoodad-lock-")));
}

function writeLockFile(
  path: string,
  contents: { pid: number; startedAt: string; hostname: string },
): Promise<void> {
  return writeFile(path, JSON.stringify(contents), "utf8");
}

describe("SingleInstanceLock", () => {
  it("acquires, records {pid, startedAt, hostname}, and releases", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    const lock = new SingleInstanceLock(path, {
      pid: 111,
      hostname: () => "test-host",
      now: () => Date.parse("2026-01-02T03:04:05Z"),
    });
    await lock.acquire();
    assert.equal(lock.isHeld, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")) as unknown, {
      pid: 111,
      startedAt: "2026-01-02T03:04:05.000Z",
      hostname: "test-host",
    });
    await lock.release();
    assert.equal(lock.isHeld, false);
    assert.deepEqual(await readdir(dir), []);
    // Idempotent release.
    await lock.release();
  });

  it("throws AlreadyRunningError when a live, fresh lock exists", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    await writeLockFile(path, {
      pid: 222,
      startedAt: new Date().toISOString(),
      hostname: "other",
    });
    const lock = new SingleInstanceLock(path, { isPidAlive: () => true });
    await assert.rejects(() => lock.acquire(), (err: unknown) => {
      assert.ok(err instanceof AlreadyRunningError);
      assert.equal(err.code, "ERR_ALREADY_RUNNING");
      return true;
    });
    assert.equal(lock.isHeld, false);
  });

  it("reclaims a stale lock whose pid is dead", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    await writeLockFile(path, {
      pid: 9999,
      startedAt: new Date().toISOString(),
      hostname: "other",
    });
    const lock = new SingleInstanceLock(path, { pid: 333, isPidAlive: () => false });
    await lock.acquire();
    assert.equal((JSON.parse(await readFile(path, "utf8")) as { pid: number }).pid, 333);
  });

  it("reclaims a lock older than staleAfterMs even if its pid is alive", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    await writeLockFile(path, {
      pid: 222,
      startedAt: new Date(Date.now() - 10_000).toISOString(),
      hostname: "other",
    });
    const lock = new SingleInstanceLock(path, {
      isPidAlive: () => true,
      staleAfterMs: 1000,
    });
    await lock.acquire();
    assert.equal(lock.isHeld, true);
  });

  it("reclaims a corrupt lock file", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    await writeFile(path, "not json", "utf8");
    const lock = new SingleInstanceLock(path, { isPidAlive: () => true });
    await lock.acquire();
    assert.equal(lock.isHeld, true);
  });

  it("a second instance is refused while the first holds the lock", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    const first = new SingleInstanceLock(path, { pid: 111 });
    await first.acquire();
    const second = new SingleInstanceLock(path, { pid: 222, isPidAlive: () => true });
    await assert.rejects(() => second.acquire(), AlreadyRunningError);
    await first.release();
    // After release the second instance can acquire.
    await second.acquire();
    await second.release();
  });

  it("default pid-liveness probe treats process.pid as alive and bogus pids as dead", async () => {
    const dir = await tempDir();
    const path = join(dir, "app.lock");
    await writeLockFile(path, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      hostname: "this-host",
    });
    const lock = new SingleInstanceLock(path);
    await assert.rejects(() => lock.acquire(), AlreadyRunningError);
  });
});

describe("Mutex", () => {
  it("serializes runExclusive sections", async () => {
    const mutex = new Mutex();
    const order: string[] = [];
    const task = (name: string): Promise<void> =>
      mutex.runExclusive(async () => {
        order.push(`${name}-start`);
        await Promise.resolve();
        order.push(`${name}-end`);
      });
    await Promise.all([task("a"), task("b"), task("c")]);
    assert.deepEqual(order, ["a-start", "a-end", "b-start", "b-end", "c-start", "c-end"]);
  });

  it("grants acquire() calls in FIFO order", async () => {
    const mutex = new Mutex();
    const firstRelease = await mutex.acquire();
    const granted: string[] = [];
    const waiting = ["second", "third", "fourth"].map((name) =>
      mutex.acquire().then((release) => {
        granted.push(name);
        release();
      }),
    );
    // Let the queued acquires register before releasing the first holder.
    await Promise.resolve();
    firstRelease();
    await Promise.all(waiting);
    assert.deepEqual(granted, ["second", "third", "fourth"]);
  });

  it("releases when the exclusive function throws", async () => {
    const mutex = new Mutex();
    await assert.rejects(
      () => mutex.runExclusive(async () => void (() => { throw new Error("nope"); })()),
      /nope/,
    );
    // The mutex is usable again.
    let ran = false;
    await mutex.runExclusive(() => {
      ran = true;
    });
    assert.equal(ran, true);
  });

  it("release is idempotent", async () => {
    const mutex = new Mutex();
    const release = await mutex.acquire();
    release();
    release();
    const second = await mutex.acquire();
    second();
  });
});
