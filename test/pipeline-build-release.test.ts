import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  buildRelease,
  createTarGz,
  createZip,
  crc32,
  parseBuildReleaseArgs,
  tarGzEntryNames,
  zipEntryNames,
} from "../scripts/build-release.js";
import { sha256Hex } from "../scripts/syncthing-fetch.js";

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "syncdoodad-release-"));
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "syncdoodad.mjs"), "// fake bundle\n", "utf8");
  await writeFile(
    join(root, "dist", "release.json"),
    JSON.stringify(
      {
        version: "0.1.0",
        tag: "v0.1.0",
        commit: "abc123",
        builtAt: "2026-01-02T00:00:00.000Z",
        platform: "linux",
        arch: "x64",
        license: "MPL-2.0",
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(join(root, "LICENSE"), "MPL-2.0 (fixture)\n", "utf8");
  return root;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("archivers", () => {
  it("crc32 matches the standard check value", () => {
    assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  });

  it("tar.gz and zip round-trip entry names", () => {
    const entries = [
      { name: "syncdoodad.mjs", data: Buffer.from("js") },
      { name: "plugins/wow/manifest.json", data: Buffer.from("{}") },
    ];
    assert.deepEqual(tarGzEntryNames(createTarGz(entries)), entries.map((e) => e.name));
    assert.deepEqual(zipEntryNames(createZip(entries)), entries.map((e) => e.name));
  });
});

describe("parseBuildReleaseArgs", () => {
  it("honours --bundle-syncthing and the BUNDLE_SYNTCHING env opt-in", () => {
    assert.equal(parseBuildReleaseArgs(["--bundle-syncthing"]).bundleSyncthing, true);
    assert.equal(parseBuildReleaseArgs([], { BUNDLE_SYNTCHING: "1" }).bundleSyncthing, true);
    assert.equal(parseBuildReleaseArgs([], {}).bundleSyncthing, false);
  });

  it("rejects bad os/arch", () => {
    assert.throws(() => parseBuildReleaseArgs(["--os", "plan9"]), /invalid --os/);
    assert.throws(() => parseBuildReleaseArgs(["--arch", "riscv64"]), /invalid --arch/);
  });
});

describe("buildRelease", () => {
  it("assembles a linux tar.gz with the full layout and a matching SHA256SUMS", async () => {
    const root = await fixtureRoot();
    const result = await buildRelease({
      rootDir: root,
      outDir: "release",
      os: "linux",
      arch: "x64",
      keepStaging: true,
    });
    assert.equal(result.archivePath, join(root, "release", "syncdoodad-0.1.0-linux-x64.tar.gz"));
    assert.deepEqual(
      [...result.entryNames].sort(),
      ["LICENSE", "README.txt", "plugins/wow/manifest.json", "release.json", "syncdoodad.mjs"].sort(),
    );
    const manifest = JSON.parse(
      await readFile(join(result.stagingDir, "plugins", "wow", "manifest.json"), "utf8"),
    ) as { id: string };
    assert.equal(manifest.id, "wow");
    assert.match(await readFile(join(result.stagingDir, "README.txt"), "utf8"), /First run/);
    assert.deepEqual(
      tarGzEntryNames(await readFile(result.archivePath)),
      [...result.entryNames].sort(),
    );
    const sums = await readFile(result.sha256sumsPath, "utf8");
    const [hash, name] = sums.trim().split(/\s+/);
    assert.equal(name, "syncdoodad-0.1.0-linux-x64.tar.gz");
    assert.equal(hash, sha256Hex(await readFile(result.archivePath)));
    assert.equal(result.bundledSyncthing, false);
  });

  it("produces a .zip for windows and removes the staging dir by default", async () => {
    const root = await fixtureRoot();
    const result = await buildRelease({ rootDir: root, outDir: "release", os: "windows", arch: "x64" });
    assert.ok(result.archivePath.endsWith(".zip"));
    assert.equal(await pathExists(result.stagingDir), false);
    assert.deepEqual(
      zipEntryNames(await readFile(result.archivePath)).sort(),
      ["LICENSE", "README.txt", "plugins/wow/manifest.json", "release.json", "syncdoodad.mjs"].sort(),
    );
  });

  it("fails clearly when the compiled bundle is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "syncdoodad-release-empty-"));
    await writeFile(join(root, "LICENSE"), "x\n", "utf8");
    await assert.rejects(() => buildRelease({ rootDir: root, version: "0.1.0" }), /run scripts\/compile\.ts first/);
  });

  it("bundles a checksum-verified Syncthing binary under syncthing/", async () => {
    const root = await fixtureRoot();
    const version = "v9.9.9";
    const asset = `syncthing-linux-amd64-${version}.tar.gz`;
    const binary = Buffer.from("bundled syncthing");
    const archive = createTarGz([
      { name: `syncthing-linux-amd64-${version}/syncthing`, data: binary },
    ]);
    const server: Server = createServer((request, response) => {
      if (request.url === `/${version}/sha256sum.txt.asc`) {
        response.writeHead(200).end(`-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\n${sha256Hex(archive)}  ${asset}\n`);
      } else if (request.url === `/${version}/${asset}`) {
        response.writeHead(200).end(archive);
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    try {
      const address = server.address();
      assert.ok(address !== null && typeof address !== "string");
      const result = await buildRelease({
        rootDir: root,
        outDir: "release",
        os: "linux",
        arch: "x64",
        bundleSyncthing: true,
        syncthingVersion: version,
        syncthingBaseUrl: `http://127.0.0.1:${address.port}`,
        keepStaging: true,
      });
      assert.equal(result.bundledSyncthing, true);
      assert.ok(result.entryNames.includes("syncthing/syncthing"));
      assert.deepEqual(await readFile(join(result.stagingDir, "syncthing", "syncthing")), binary);
    } finally {
      await new Promise<void>((resolvePromise, reject) =>
        server.close((error) => (error ? reject(error) : resolvePromise())),
      );
    }
  });
});
