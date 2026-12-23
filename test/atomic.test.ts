import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { AtomicWriteError } from "../src/core/errors.js";
import { atomicWriteFile, atomicWriteJson, type AtomicFs } from "../src/core/atomic.js";

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "syncdoodad-atomic-")));
}

describe("atomicWriteFile", () => {
  it("writes a string and leaves no temp files", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.txt");
    await atomicWriteFile(target, "hello");
    assert.equal(await readFile(target, "utf8"), "hello");
    assert.deepEqual(await readdir(dir), ["data.txt"]);
  });

  it("writes Buffers and overwrites existing files", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.bin");
    await writeFile(target, "old");
    await atomicWriteFile(target, Buffer.from([1, 2, 3]));
    assert.deepEqual([...(await readFile(target))], [1, 2, 3]);
    assert.deepEqual(await readdir(dir), ["data.bin"]);
  });

  it("creates missing parent directories", async () => {
    const dir = await tempDir();
    const target = join(dir, "a", "b", "c.txt");
    await atomicWriteFile(target, "nested");
    assert.equal(await readFile(target, "utf8"), "nested");
  });

  it("uses a <path>.tmp-<pid>-<rand> temp name in the same directory", async () => {
    const dir = await tempDir();
    const target = join(dir, "t.txt");
    const seen: string[] = [];
    // Capture the temp name by using injected fs that records open()
    // then throws.
    const recordingFs: AtomicFs = {
      open: async (path) => {
        seen.push(path);
        throw new Error("boom");
      },
      rename: async () => {},
      unlink: async () => {},
      mkdir: async () => {},
    };
    await assert.rejects(
      () => atomicWriteFile(target, "x", { fs: recordingFs, pid: 4242, randomSuffix: () => "abc" }),
      AtomicWriteError,
    );
    assert.deepEqual(seen, [`${target}.tmp-4242-abc`]);
  });

  it("cleans up the temp file when the write fails", async () => {
    const dir = await tempDir();
    const target = join(dir, "t.txt");
    let unlinked: string | undefined;
    const failingFs: AtomicFs = {
      open: async () => ({
        writeFile: async () => {
          throw new Error("disk full");
        },
        sync: async () => {},
        close: async () => {},
      }),
      rename: async () => {},
      unlink: async (path) => {
        unlinked = path;
      },
      mkdir: async () => {},
    };
    await assert.rejects(
      () => atomicWriteFile(target, "x", { fs: failingFs, pid: 1, randomSuffix: () => "r" }),
      (err: unknown) => {
        assert.ok(err instanceof AtomicWriteError);
        assert.equal(err.code, "ERR_ATOMIC_WRITE");
        assert.ok(err.cause instanceof Error);
        return true;
      },
    );
    assert.equal(unlinked, `${target}.tmp-1-r`);
  });

  it("cleans up the temp file when rename fails", async () => {
    const dir = await tempDir();
    const target = join(dir, "t.txt");
    const unlinked: string[] = [];
    const failingFs: AtomicFs = {
      open: async () => ({ writeFile: async () => {}, sync: async () => {}, close: async () => {} }),
      rename: async () => {
        throw new Error("cross-device");
      },
      unlink: async (path) => {
        unlinked.push(path);
      },
      mkdir: async () => {},
    };
    await assert.rejects(() => atomicWriteFile(target, "x", { fs: failingFs }), AtomicWriteError);
    assert.equal(unlinked.length, 1);
    assert.match(unlinked[0]!, /\.tmp-\d+-/);
  });
});

describe("atomicWriteJson", () => {
  it("writes pretty JSON with a trailing newline and no temp leftovers", async () => {
    const dir = await tempDir();
    const target = join(dir, "meta.json");
    await atomicWriteJson(target, { exportedAt: "2026-01-01T00:00:00Z", machineId: "abc123" });
    assert.equal(
      await readFile(target, "utf8"),
      '{\n  "exportedAt": "2026-01-01T00:00:00Z",\n  "machineId": "abc123"\n}\n',
    );
    assert.deepEqual(await readdir(dir), ["meta.json"]);
  });
});
