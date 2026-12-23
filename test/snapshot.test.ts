import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { InvalidArgumentError } from "../src/core/errors.js";
import { backupPath, snapshotFile } from "../src/engine/snapshot.js";

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "syncdoodad-snapshot-")));
}

describe("snapshotFile", () => {
  it("is a no-op when the source is missing", async () => {
    const dir = await tempDir();
    const result = await snapshotFile(join(dir, "missing.lua"));
    assert.equal(result, undefined);
    assert.deepEqual(await readdir(dir), []);
  });

  it("creates the newest .bak with the source contents", async () => {
    const dir = await tempDir();
    const target = join(dir, "SavedVariables.lua");
    await writeFile(target, "v1");
    const backup = await snapshotFile(target);
    assert.equal(backup, `${target}.bak`);
    assert.equal(await readFile(backup!, "utf8"), "v1");
    assert.equal(await readFile(target, "utf8"), "v1"); // source untouched
    assert.deepEqual((await readdir(dir)).sort(), ["SavedVariables.lua", "SavedVariables.lua.bak"]);
  });

  it("rotates .bak → .bak.1 → .bak.2 and prunes beyond 3", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.lua");
    for (const version of ["v1", "v2", "v3", "v4"]) {
      await writeFile(target, version);
      await snapshotFile(target);
    }
    assert.equal(await readFile(`${target}.bak`, "utf8"), "v4");
    assert.equal(await readFile(`${target}.bak.1`, "utf8"), "v3");
    assert.equal(await readFile(`${target}.bak.2`, "utf8"), "v2");
    assert.deepEqual((await readdir(dir)).sort(), [
      "data.lua",
      "data.lua.bak",
      "data.lua.bak.1",
      "data.lua.bak.2",
    ]);
    assert.equal(await readFile(target, "utf8"), "v4");
  });

  it("honours a smaller maxBackups", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.lua");
    for (const version of ["v1", "v2"]) {
      await writeFile(target, version);
      await snapshotFile(target, 1);
    }
    assert.equal(await readFile(`${target}.bak`, "utf8"), "v2");
    assert.deepEqual((await readdir(dir)).sort(), ["data.lua", "data.lua.bak"]);
  });

  it("maxBackups of 0 is a no-op", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.lua");
    await writeFile(target, "v1");
    assert.equal(await snapshotFile(target, 0), undefined);
    assert.deepEqual(await readdir(dir), ["data.lua"]);
  });

  it("rejects a negative maxBackups", async () => {
    const dir = await tempDir();
    await assert.rejects(() => snapshotFile(join(dir, "x"), -1), InvalidArgumentError);
  });

  it("preserves binary contents byte-for-byte", async () => {
    const dir = await tempDir();
    const target = join(dir, "blob.bin");
    const bytes = Buffer.from([0, 1, 2, 255, 254, 0]);
    await writeFile(target, bytes);
    await snapshotFile(target);
    assert.deepEqual([...(await readFile(`${target}.bak`))], [...bytes]);
  });

  it("leaves no temp files behind", async () => {
    const dir = await tempDir();
    const target = join(dir, "data.lua");
    await writeFile(target, "v1");
    await snapshotFile(target);
    const entries = await readdir(dir);
    assert.ok(entries.every((entry) => !entry.includes(".tmp-")), entries.join(","));
  });
});

describe("backupPath", () => {
  it("names index 0 as .bak and higher indices as .bak.N", () => {
    assert.equal(backupPath("/x/f.lua", 0), "/x/f.lua.bak");
    assert.equal(backupPath("/x/f.lua", 2), "/x/f.lua.bak.2");
  });
});
