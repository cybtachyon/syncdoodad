/**
 * Download, checksum-verify, and extract the official Syncthing release
 * binary for one os/arch. Used by `scripts/build-release.ts` when
 * `--bundle-syncthing` (or `BUNDLE_SYNTCHING=1`) is set; bundling is
 * opt-in and OFF by default (the worker requires Syncthing on PATH).
 *
 * Security contract: the archive bytes are hashed and compared against
 * upstream's published checksum BEFORE any extraction or file write.
 * A mismatch aborts the build and never ships an unverified binary.
 *
 * Upstream format (verified against syncthing/syncthing releases):
 * there is no per-asset `.sha256` file. Each release publishes one
 * GPG-signed `sha256sum.txt.asc` (cleartext-signed PGP message) with
 * `<sha256>  <asset-filename>` lines. This script parses that file to
 * discover the exact asset name (macOS assets are `macos-*.zip` in v2
 * and `darwin-*.tar.gz` in v1; Windows is always `.zip`) and the
 * expected hash. The PGP signature itself is NOT verified here (no key
 * management in this pipeline); the hash check catches corruption and
 * wrong-asset mixups, which is the guarantee the task requires.
 *
 * Extraction uses only Node built-ins: gzip via `node:zlib`, ustar
 * parsing by hand, and ZIP central-directory parsing with stored /
 * deflate entries. Only the `syncthing` / `syncthing.exe` entry is
 * extracted; nothing else from the archive touches disk.
 *
 * Run standalone: `pnpm run tsx -- scripts/syncthing-fetch.ts --os linux --arch x64 --out-dir syncthing`
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

/** OS names accepted by the pipeline scripts (Node `win32` maps to `windows`). */
export type ReleaseOs = "windows" | "linux" | "darwin";

/** Architectures accepted by the pipeline scripts. */
export type ReleaseArch = "x64" | "arm64" | "ia32";

/**
 * Pinned default Syncthing version. v1.x is what the REST surface in
 * `src/syncthing/` was built and fixture-tested against; v2 is a major
 * bump and must be validated before becoming the default. Override with
 * `--version` or `SYNTCHING_VERSION`.
 */
export const SYNTCHING_DEFAULT_VERSION = "v1.28.0";

/** Official release download base; tests point this at a local fixture server. */
export const SYNTCHING_DEFAULT_BASE_URL =
  "https://github.com/syncthing/syncthing/releases/download";

const VERSION_PATTERN = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function isReleaseOs(value: string): value is ReleaseOs {
  return value === "windows" || value === "linux" || value === "darwin";
}

export function isReleaseArch(value: string): value is ReleaseArch {
  return value === "x64" || value === "arm64" || value === "ia32";
}

/** Map the pipeline OS name to upstream asset prefix candidates, most likely first. */
export function syncthingOsPrefixes(os: ReleaseOs): string[] {
  switch (os) {
    case "windows":
      return ["windows"];
    case "linux":
      return ["linux"];
    case "darwin":
      // v2 renamed darwin assets to macos-*.zip; v1 used darwin-*.tar.gz.
      return ["macos", "darwin"];
  }
}

/** Map the pipeline arch name to the upstream arch token. */
export function syncthingArchName(arch: ReleaseArch): string {
  switch (arch) {
    case "x64":
      return "amd64";
    case "arm64":
      return "arm64";
    case "ia32":
      return "386";
  }
}

/** The binary name inside the upstream archive. */
export function syncthingBinaryName(os: ReleaseOs): string {
  return os === "windows" ? "syncthing.exe" : "syncthing";
}

/** SHA-256 hex digest of a buffer. */
export function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Parse upstream `sha256sum.txt.asc` into an asset-name → sha256 map.
 * The file is a PGP cleartext-signed message: a `Hash:` header, a blank
 * line, the `<sha256>  <asset>` body, then a `-----BEGIN PGP
 * SIGNATURE-----` block with base64 payload. Only the body is parsed
 * (the signature block is skipped, not verified); body lines must be
 * well-formed 64-hex digests.
 */
export function parseSyncthingChecksums(text: string): Map<string, string> {
  const checksums = new Map<string, string>();
  // "preamble": unsigned file (hash lines directly) or signature header.
  // "headers": after BEGIN PGP SIGNED MESSAGE, until the blank line.
  // "body": hash lines only, until BEGIN PGP SIGNATURE.
  let state: "preamble" | "headers" | "body" = "preamble";
  const parseLine = (line: string, trimmed: string): void => {
    const match = /^([0-9a-fA-F]{64})\s+(\*?)(.+)$/.exec(trimmed);
    if (match === null || (match[3] as string).trim() === "") {
      throw new Error(`malformed checksum line in sha256sum.txt.asc: ${JSON.stringify(line)}`);
    }
    checksums.set((match[3] as string).trim(), (match[1] as string).toLowerCase());
  };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (state === "preamble") {
      if (trimmed === "-----BEGIN PGP SIGNED MESSAGE-----") {
        state = "headers";
      } else if (trimmed !== "") {
        parseLine(line, trimmed);
      }
      continue;
    }
    if (state === "headers") {
      if (trimmed === "") state = "body";
      continue;
    }
    if (trimmed === "-----BEGIN PGP SIGNATURE-----") break;
    if (trimmed !== "") parseLine(line, trimmed);
  }
  if (checksums.size === 0) {
    throw new Error("sha256sum.txt.asc contains no checksum entries");
  }
  return checksums;
}

export interface SyncthingAsset {
  assetName: string;
  sha256: string;
}

/**
 * Find the asset for `os`/`arch`/`version` in a parsed checksum map.
 * Matches on the `syncthing-<os>-<arch>-<version>.` prefix so both
 * `.zip` and `.tar.gz` spellings are accepted.
 */
export function findSyncthingAsset(
  checksums: ReadonlyMap<string, string>,
  os: ReleaseOs,
  arch: ReleaseArch,
  version: string,
): SyncthingAsset {
  if (!VERSION_PATTERN.test(version)) {
    throw new Error(`invalid Syncthing version: ${JSON.stringify(version)} (expected e.g. v1.28.0)`);
  }
  const archName = syncthingArchName(arch);
  for (const prefix of syncthingOsPrefixes(os)) {
    const wanted = `syncthing-${prefix}-${archName}-${version}.`;
    const names = [...checksums.keys()].filter((name) => name.startsWith(wanted)).sort();
    const first = names[0];
    if (first !== undefined) {
      const sha256 = checksums.get(first);
      if (sha256 === undefined) {
        throw new Error(`checksum map is missing an entry for ${first}`);
      }
      return { assetName: first, sha256 };
    }
  }
  throw new Error(
    `no Syncthing asset for ${os}/${arch} ${version} in sha256sum.txt.asc (prefixes: ${syncthingOsPrefixes(os).join(", ")})`,
  );
}

/* ------------------------------------------------------------------ */
/* Archive extraction (Node built-ins only)                            */
/* ------------------------------------------------------------------ */

function readTarString(header: Buffer, offset: number, length: number): string {
  const raw = header.toString("utf8", offset, offset + length);
  const nul = raw.indexOf("\0");
  return (nul === -1 ? raw : raw.slice(0, nul)).trim();
}

function readTarOctal(header: Buffer, offset: number, length: number): number {
  const text = header.toString("ascii", offset, offset + length).trim();
  if (text === "") return 0;
  // Base-256 (binary) numeric encoding starts with a high-bit byte.
  if (((header[offset] as number) & 0x80) !== 0) {
    let value = 0;
    for (let index = offset + 1; index < offset + length; index++) {
      value = value * 256 + (header[index] as number);
    }
    return value;
  }
  const parsed = Number.parseInt(text, 8);
  if (Number.isNaN(parsed)) {
    throw new Error(`invalid octal field in tar header: ${JSON.stringify(text)}`);
  }
  return parsed;
}

/** Extract the entry whose basename is `binaryName` from a `.tar.gz` buffer. */
export function extractFromTarGz(data: Buffer, binaryName: string): Buffer {
  const tar = gunzipSync(data);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break; // End-of-archive marker.
    }
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = prefix === "" ? name : `${prefix}/${name}`;
    const size = readTarOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] as number);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error(`truncated tar archive: entry ${fullName} overruns the buffer`);
    }
    const isFile = typeflag === "0" || typeflag === "\0";
    if (isFile && fullName.split("/").pop() === binaryName) {
      return Buffer.from(tar.subarray(dataStart, dataEnd));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error(`entry ${binaryName} not found in tar.gz archive`);
}

interface ZipCentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function parseZipCentralDirectory(data: Buffer): ZipCentralEntry[] {
  // End Of Central Directory record: signature 0x06054b50, scan from the tail.
  const minScan = Math.max(0, data.length - 65557);
  let eocdOffset = -1;
  for (let index = data.length - 22; index >= minScan; index--) {
    if (data.readUInt32LE(index) === 0x06054b50) {
      eocdOffset = index;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("zip archive has no End Of Central Directory record");
  }
  const count = data.readUInt16LE(eocdOffset + 10);
  let cursor = data.readUInt32LE(eocdOffset + 16);
  const entries: ZipCentralEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("corrupt zip central directory");
    }
    const method = data.readUInt16LE(cursor + 10);
    const compressedSize = data.readUInt32LE(cursor + 20);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const localHeaderOffset = data.readUInt32LE(cursor + 42);
    const name = data.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    entries.push({ name, method, compressedSize, localHeaderOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Extract the entry whose basename is `binaryName` from a `.zip` buffer. */
export function extractFromZip(data: Buffer, binaryName: string): Buffer {
  const entry = parseZipCentralDirectory(data).find(
    (candidate) => candidate.name.split("/").pop() === binaryName,
  );
  if (entry === undefined) {
    throw new Error(`entry ${binaryName} not found in zip archive`);
  }
  const local = entry.localHeaderOffset;
  if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) {
    throw new Error("corrupt zip local file header");
  }
  const dataStart = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
  const compressed = data.subarray(dataStart, dataStart + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) {
    throw new Error(`truncated zip entry ${entry.name}`);
  }
  switch (entry.method) {
    case 0:
      return Buffer.from(compressed);
    case 8:
      return inflateRawSync(compressed);
    default:
      throw new Error(`unsupported zip compression method ${entry.method} for ${entry.name}`);
  }
}

/** Extract the Syncthing binary from an upstream archive by file extension. */
export function extractSyncthingBinary(data: Buffer, assetName: string): Buffer {
  const binaryName = assetName.includes("-windows-") ? "syncthing.exe" : "syncthing";
  if (assetName.endsWith(".tar.gz")) {
    return extractFromTarGz(data, binaryName);
  }
  if (assetName.endsWith(".zip")) {
    return extractFromZip(data, binaryName);
  }
  throw new Error(`unsupported Syncthing asset type: ${assetName}`);
}

/* ------------------------------------------------------------------ */
/* Download + verify + extract                                         */
/* ------------------------------------------------------------------ */

/**
 * Minimal fetch declaration: this project's tsconfig has no DOM lib,
 * so the runtime-global `fetch` (Node >= 18) needs a local typing.
 */
interface PipelineFetchResponse {
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

declare const fetch: (url: string) => Promise<PipelineFetchResponse>;

async function downloadBuffer(url: string, what: string): Promise<Buffer> {
  let response: PipelineFetchResponse;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(
      `failed to download ${what} from ${url}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(`failed to download ${what} from ${url}: HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export interface FetchSyncthingOptions {
  os: ReleaseOs;
  arch: ReleaseArch;
  /** Syncthing release version, e.g. `v1.28.0`. Defaults to the pinned version. */
  version?: string;
  /** Release download base URL. Defaults to GitHub; tests use a local fixture server. */
  baseUrl?: string;
  /** Directory the extracted binary is written to. */
  destDir: string;
}

export interface FetchedSyncthing {
  /** Absolute or cwd-relative path of the extracted binary. */
  binaryPath: string;
  assetName: string;
  version: string;
  /** Verified SHA-256 of the downloaded archive. */
  sha256: string;
}

/**
 * Download the official Syncthing archive for `os`/`arch`, verify its
 * SHA-256 against upstream `sha256sum.txt.asc` BEFORE extracting, then
 * write only the binary into `destDir`. Throws on any mismatch or
 * download failure; on checksum mismatch nothing is written.
 */
export async function fetchSyncthingBinary(options: FetchSyncthingOptions): Promise<FetchedSyncthing> {
  const version = options.version ?? SYNTCHING_DEFAULT_VERSION;
  const baseUrl = (options.baseUrl ?? SYNTCHING_DEFAULT_BASE_URL).replace(/\/+$/, "");
  const checksumText = (await downloadBuffer(`${baseUrl}/${version}/sha256sum.txt.asc`, "checksums")).toString(
    "utf8",
  );
  const asset = findSyncthingAsset(parseSyncthingChecksums(checksumText), options.os, options.arch, version);
  const archive = await downloadBuffer(`${baseUrl}/${version}/${asset.assetName}`, asset.assetName);
  const actual = sha256Hex(archive);
  if (actual.toLowerCase() !== asset.sha256.toLowerCase()) {
    throw new Error(
      `Syncthing checksum mismatch for ${asset.assetName}: expected ${asset.sha256}, got ${actual}. ` +
        "Refusing to extract unverified bytes.",
    );
  }
  const binary = extractSyncthingBinary(archive, asset.assetName);
  await mkdir(options.destDir, { recursive: true });
  const binaryPath = join(options.destDir, syncthingBinaryName(options.os));
  await writeFile(binaryPath, binary, { mode: 0o755 });
  if (process.platform !== "win32") {
    await chmod(binaryPath, 0o755);
  }
  return { binaryPath, assetName: asset.assetName, version, sha256: asset.sha256.toLowerCase() };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                */
/* ------------------------------------------------------------------ */

export interface SyncthingFetchArgs {
  os: ReleaseOs;
  arch: ReleaseArch;
  version?: string;
  baseUrl?: string;
  outDir: string;
}

export function parseSyncthingFetchArgs(argv: readonly string[]): SyncthingFetchArgs {
  const parsed: SyncthingFetchArgs = { os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux", arch: process.arch === "arm64" ? "arm64" : process.arch === "ia32" ? "ia32" : "x64", outDir: "syncthing" };
  const versionFromEnv = process.env.SYNTCHING_VERSION;
  if (versionFromEnv !== undefined && versionFromEnv !== "") parsed.version = versionFromEnv;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index] as string;
    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const inline = equals === -1 ? undefined : token.slice(equals + 1);
    const takeValue = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`${name} requires a value`);
      index++;
      return next;
    };
    switch (name) {
      case "--os": {
        const value = takeValue();
        if (!isReleaseOs(value)) throw new Error(`invalid --os ${JSON.stringify(value)}`);
        parsed.os = value;
        break;
      }
      case "--arch": {
        const value = takeValue();
        if (!isReleaseArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        parsed.arch = value;
        break;
      }
      case "--version":
        parsed.version = takeValue();
        break;
      case "--base-url":
        parsed.baseUrl = takeValue();
        break;
      case "--out-dir":
        parsed.outDir = takeValue();
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: syncthing-fetch [--os windows|linux|darwin] [--arch x64|arm64|ia32] [--version vX.Y.Z] [--base-url URL] [--out-dir DIR]",
        );
      default:
        throw new Error(`unknown argument: ${token}`);
    }
  }
  return parsed;
}

async function main(): Promise<number> {
  try {
    const args = parseSyncthingFetchArgs(process.argv.slice(2));
    const result = await fetchSyncthingBinary({ ...args, destDir: args.outDir });
    process.stdout.write(
      `syncthing ${result.version} (${result.assetName}) verified ${result.sha256} -> ${result.binaryPath}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
