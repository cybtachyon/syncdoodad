import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, it } from "node:test";

import { PathEscapeError, UnknownRootError } from "../src/core/errors.js";
import {
  JailedFs,
  RootRegistry,
  resolveWithin,
  type PathJailFs,
} from "../src/core/paths.js";

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "syncdoodad-paths-"));
  return realpath(dir);
}

describe("resolveWithin", () => {
  it("resolves a normal nested path inside the root", async () => {
    const root = await makeRoot();
    const resolved = await resolveWithin(root, join("sub", "file.lua"));
    assert.equal(resolved, join(root, "sub", "file.lua"));
  });

  it("allows .. segments that stay inside the root", async () => {
    const root = await makeRoot();
    assert.equal(await resolveWithin(root, "a/../b.txt"), join(root, "b.txt"));
  });

  it("rejects .. escapes", async () => {
    const root = await makeRoot();
    for (const bad of ["../outside.txt", "a/../../outside.txt", ".."]) {
      await assert.rejects(() => resolveWithin(root, bad), (err: unknown) => {
        assert.ok(err instanceof PathEscapeError);
        assert.equal((err as PathEscapeError).code, "ERR_PATH_ESCAPE");
        return true;
      });
    }
  });

  it("rejects absolute paths, POSIX and Windows style", async () => {
    const root = await makeRoot();
    for (const bad of ["/etc/passwd", "C:\\Windows\\x", "C:/Windows/x", "C:foo", "\\\\server\\share"]) {
      await assert.rejects(() => resolveWithin(root, bad), PathEscapeError);
    }
  });

  it("rejects NUL bytes", async () => {
    const root = await makeRoot();
    await assert.rejects(() => resolveWithin(root, "a\0b"), PathEscapeError);
  });

  it("resolves existing files through realpath", async () => {
    const root = await makeRoot();
    await writeFile(join(root, "real.txt"), "x");
    assert.equal(await resolveWithin(root, "real.txt"), join(root, "real.txt"));
  });

  it("rejects a symlink that escapes the root (real filesystem)", async (t) => {
    const root = await makeRoot();
    const outside = await makeRoot();
    await writeFile(join(outside, "secret.txt"), "secret");
    try {
      await symlink(outside, join(root, "escape"), "junction");
    } catch {
      t.skip("symlink creation not permitted on this host");
      return;
    }
    await assert.rejects(
      () => resolveWithin(root, join("escape", "secret.txt")),
      PathEscapeError,
    );
  });

  it("rejects a symlink escape even for a not-yet-existing target (injected realpath)", async () => {
    const root = join(tmpdir(), "fake-root");
    const fakeFs: PathJailFs = {
      realpath: async (path: string) => {
        // Simulate: root/escape is a symlink to /outside.
        if (path === join(root, "escape") || path.startsWith(join(root, "escape") + sep)) {
          return join("/outside", path.slice(join(root, "escape").length + 1));
        }
        return path;
      },
    };
    await assert.rejects(
      () => resolveWithin(root, join("escape", "new.txt"), fakeFs),
      PathEscapeError,
    );
  });

  it("canonicalizes a symlinked ancestor for a not-yet-existing file (injected realpath)", async () => {
    const root = join(tmpdir(), "fake-root");
    const fakeFs: PathJailFs = {
      realpath: async (path: string) => {
        if (path === join(root, "alias")) return join(root, "real-dir");
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      },
    };
    // alias -> root/real-dir stays inside the root, so this must pass.
    assert.equal(
      await resolveWithin(root, join("alias", "new.txt"), fakeFs),
      join(root, "real-dir", "new.txt"),
    );
  });
});

describe("RootRegistry / JailedFs", () => {
  it("maps logical root names to their directories", async () => {
    const root = await makeRoot();
    const registry = new RootRegistry({ wow_wtf: root, staging: root, app_data: root });
    const jailed = new JailedFs(registry);
    assert.equal(await jailed.resolve("staging", "plugin/file.lua"), join(root, "plugin/file.lua"));
    assert.equal(registry.get("wow_wtf"), root);
    assert.equal(registry.has("nope"), false);
  });

  it("throws UnknownRootError for an unregistered root", async () => {
    const registry = new RootRegistry({ staging: await makeRoot() });
    assert.throws(() => registry.get("wow_wtf"), UnknownRootError);
    await assert.rejects(() => registry.resolve("wow_wtf", "x"), UnknownRootError);
  });

  it("still jails paths resolved through a registry", async () => {
    const registry = new RootRegistry({ staging: await makeRoot() });
    await assert.rejects(() => registry.resolve("staging", "../escape"), PathEscapeError);
  });

  it("creates nested fixture directories used by later tests", async () => {
    const root = await makeRoot();
    await mkdir(join(root, "nested"), { recursive: true });
    assert.equal(await resolveWithin(root, "nested/ok.txt"), join(root, "nested", "ok.txt"));
  });
});
