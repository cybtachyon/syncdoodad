import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createTarGz, createZip } from "../scripts/build-release.js";
import {
  fetchSyncthingBinary,
  findSyncthingAsset,
  parseSyncthingChecksums,
  sha256Hex,
} from "../scripts/syncthing-fetch.js";

const SIGNED_CHECKS = [
  "-----BEGIN PGP SIGNED MESSAGE-----",
  "Hash: SHA512",
  "",
  `${"a".repeat(64)}  syncthing-linux-amd64-v1.28.0.tar.gz`,
  `${"b".repeat(64)}  syncthing-macos-arm64-v2.2.0.zip`,
  `${"c".repeat(64)}  syncthing-windows-amd64-v1.28.0.zip`,
  "",
  "-----BEGIN PGP SIGNATURE-----",
  "",
  "iQEzBAEBCgAdFiEEN8hFVOfgomHk924e0m5u0ABlSj4FAmcPcO8ACgkQ0m5u0ABl",
  "Z2f2Xw==/abc",
  "=AbCd",
  "-----END PGP SIGNATURE-----",
  "",
].join("\n");

describe("parseSyncthingChecksums", () => {
  it("parses a PGP cleartext-signed checksum file", () => {
    const checksums = parseSyncthingChecksums(SIGNED_CHECKS);
    assert.equal(checksums.get("syncthing-linux-amd64-v1.28.0.tar.gz"), "a".repeat(64));
    assert.equal(checksums.size, 3);
  });

  it("rejects malformed lines and empty files", () => {
    assert.throws(() => parseSyncthingChecksums("not a checksum line\n"), /malformed checksum line/);
    assert.throws(() => parseSyncthingChecksums(""), /no checksum entries/);
  });
});

describe("findSyncthingAsset", () => {
  const checksums = new Map([
    ["syncthing-linux-amd64-v1.28.0.tar.gz", "aa"],
    ["syncthing-linux-386-v1.28.0.tar.gz", "bb"],
    ["syncthing-macos-arm64-v2.2.0.zip", "cc"],
    ["syncthing-darwin-amd64-v1.28.0.tar.gz", "dd"],
  ]);

  it("maps x64/ia32 to amd64/386", () => {
    assert.equal(findSyncthingAsset(checksums, "linux", "x64", "v1.28.0").assetName, "syncthing-linux-amd64-v1.28.0.tar.gz");
    assert.equal(findSyncthingAsset(checksums, "linux", "ia32", "v1.28.0").assetName, "syncthing-linux-386-v1.28.0.tar.gz");
  });

  it("prefers macos-*.zip for darwin, falling back to darwin-*.tar.gz", () => {
    assert.equal(findSyncthingAsset(checksums, "darwin", "arm64", "v2.2.0").assetName, "syncthing-macos-arm64-v2.2.0.zip");
    assert.equal(findSyncthingAsset(checksums, "darwin", "x64", "v1.28.0").assetName, "syncthing-darwin-amd64-v1.28.0.tar.gz");
  });

  it("rejects unknown versions and missing assets", () => {
    assert.throws(() => findSyncthingAsset(checksums, "linux", "x64", "1.28.0"), /invalid Syncthing version/);
    assert.throws(() => findSyncthingAsset(checksums, "windows", "arm64", "v1.28.0"), /no Syncthing asset/);
  });
});

interface FixtureServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startFixtureServer(routes: Record<string, Buffer | string>): Promise<FixtureServer> {
  const server: Server = createServer((request, response) => {
    const body = routes[request.url ?? ""];
    if (body === undefined) {
      response.writeHead(404).end("not found");
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(body);
  });
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolvePromise, reject) => server.close((error) => (error ? reject(error) : resolvePromise()))),
  };
}

function checksumsFile(entries: ReadonlyArray<readonly [string, string]>): string {
  const lines = ["-----BEGIN PGP SIGNED MESSAGE-----", "Hash: SHA512", ""];
  for (const [name, hash] of entries) lines.push(`${hash}  ${name}`);
  lines.push("", "-----BEGIN PGP SIGNATURE-----", "", "ZmFrZSBzaWduYXR1cmU=", "=AbCd", "-----END PGP SIGNATURE-----", "");
  return lines.join("\n");
}

describe("fetchSyncthingBinary", () => {
  it("verifies the checksum and extracts the binary from a tar.gz", async (t) => {
    const version = "v9.9.9";
    const asset = `syncthing-linux-amd64-${version}.tar.gz`;
    const binary = Buffer.from("fake syncthing binary bytes");
    const archive = createTarGz([
      { name: `syncthing-linux-amd64-${version}/syncthing`, data: binary },
      { name: `syncthing-linux-amd64-${version}/README`, data: Buffer.from("ignored") },
    ]);
    const server = await startFixtureServer({
      [`/${version}/sha256sum.txt.asc`]: checksumsFile([[asset, sha256Hex(archive)]]),
      [`/${version}/${asset}`]: archive,
    });
    t.after(server.close);
    const destDir = await mkdtemp(join(tmpdir(), "syncthing-fetch-"));
    const result = await fetchSyncthingBinary({ os: "linux", arch: "x64", version, baseUrl: server.baseUrl, destDir });
    assert.equal(result.assetName, asset);
    assert.equal(result.sha256, sha256Hex(archive));
    assert.deepEqual(await readFile(result.binaryPath), binary);
    assert.equal(result.binaryPath, join(destDir, "syncthing"));
  });

  it("extracts syncthing.exe from a windows zip", async (t) => {
    const version = "v9.9.9";
    const asset = `syncthing-windows-amd64-${version}.zip`;
    const binary = Buffer.from("fake syncthing.exe bytes");
    const archive = createZip([{ name: `syncthing-windows-amd64-${version}/syncthing.exe`, data: binary }]);
    const server = await startFixtureServer({
      [`/${version}/sha256sum.txt.asc`]: checksumsFile([[asset, sha256Hex(archive)]]),
      [`/${version}/${asset}`]: archive,
    });
    t.after(server.close);
    const destDir = await mkdtemp(join(tmpdir(), "syncthing-fetch-"));
    const result = await fetchSyncthingBinary({ os: "windows", arch: "x64", version, baseUrl: server.baseUrl, destDir });
    assert.equal(result.binaryPath, join(destDir, "syncthing.exe"));
    assert.deepEqual(await readFile(result.binaryPath), binary);
  });

  it("rejects a checksum mismatch and writes nothing", async (t) => {
    const version = "v9.9.9";
    const asset = `syncthing-linux-amd64-${version}.tar.gz`;
    const archive = createTarGz([
      { name: `syncthing-linux-amd64-${version}/syncthing`, data: Buffer.from("tampered") },
    ]);
    const server = await startFixtureServer({
      [`/${version}/sha256sum.txt.asc`]: checksumsFile([[asset, "0".repeat(64)]]),
      [`/${version}/${asset}`]: archive,
    });
    t.after(server.close);
    const destDir = await mkdtemp(join(tmpdir(), "syncthing-fetch-"));
    await assert.rejects(
      () => fetchSyncthingBinary({ os: "linux", arch: "x64", version, baseUrl: server.baseUrl, destDir }),
      /checksum mismatch/,
    );
    await assert.rejects(() => stat(join(destDir, "syncthing")), /ENOENT/);
  });
});
