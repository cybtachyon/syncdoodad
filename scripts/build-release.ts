/**
 * Assemble a distributable release:
 * - Staging dir `release/syncdoodad-<version>-<os>-<arch>/` containing
 *   the compiled worker (`syncdoodad.mjs`), the plugin manifest
 *   (`plugins/wow/manifest.json`), `release.json`, `README.txt`
 *   (install + first-run instructions), and `LICENSE`.
 * - One archive in `release/`: `.zip` for Windows, `.tar.gz` elsewhere.
 * - `release/SHA256SUMS` covering every artifact in the output dir.
 *
 * Archiver choice: hand-rolled with Node built-ins only. The tar writer
 * is a small ustar encoder + `node:zlib` gzip; the zip writer uses
 * STORED (uncompressed) entries with a table-driven CRC32. Release
 * payloads are a few hundred KB of JS/JSON/text, so compression buys
 * nothing measurable and a second dependency (`fflate`) would not be
 * justified. Both writers are deterministic (zero mtimes) so rebuilds
 * of identical inputs produce identical bytes.
 *
 * `--bundle-syncthing` (or `BUNDLE_SYNTCHING=1`) additionally downloads
 * the official Syncthing release via `scripts/syncthing-fetch.ts`,
 * verifies its SHA-256 against upstream BEFORE extracting, and places
 * the binary under `syncthing/`. Bundling is opt-in and off by default;
 * without it the release requires Syncthing on PATH. A checksum
 * mismatch fails the build and ships nothing.
 *
 * Prerequisites: run `scripts/generate.ts` then `scripts/compile.ts`
 * first (the bundle and `dist/release.json` are required inputs).
 *
 * Run standalone: `pnpm run tsx -- scripts/build-release.ts [--os …] [--arch …] [--out-dir DIR] [--bundle-syncthing]`
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WOW_MANIFEST } from "../plugins/wow/manifest.js";
import { forEachFlag } from "./cli-args.js";
import {
  fetchSyncthingBinary,
  isReleaseArch,
  isReleaseOs,
  sha256Hex,
  type ReleaseArch,
  type ReleaseOs,
} from "./syncthing-fetch.js";

/* ------------------------------------------------------------------ */
/* Argument / platform helpers                                         */
/* ------------------------------------------------------------------ */

export function defaultOs(): ReleaseOs {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "darwin";
  return "linux";
}

export function defaultArch(): ReleaseArch {
  if (process.arch === "x64" || process.arch === "arm64" || process.arch === "ia32") {
    return process.arch;
  }
  throw new Error(`unsupported host architecture: ${process.arch} (use --arch x64|arm64|ia32)`);
}

export function archiveFileName(version: string, os: ReleaseOs, arch: ReleaseArch): string {
  return `syncdoodad-${version}-${os}-${arch}.${os === "windows" ? "zip" : "tar.gz"}`;
}

export interface BuildReleaseArgs {
  os: ReleaseOs;
  arch: ReleaseArch;
  outDir: string;
  version?: string;
  bundleSyncthing: boolean;
  syncthingVersion?: string;
  syncthingBaseUrl?: string;
  keepStaging: boolean;
}

export function parseBuildReleaseArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): BuildReleaseArgs {
  const parsed: BuildReleaseArgs = {
    os: defaultOs(),
    arch: defaultArch(),
    outDir: "release",
    bundleSyncthing: env["BUNDLE_SYNTCHING"] === "1",
    keepStaging: false,
  };
  forEachFlag(argv, (flag) => {
    switch (flag.name) {
      case "--os": {
        const value = flag.takeValue();
        if (!isReleaseOs(value)) throw new Error(`invalid --os ${JSON.stringify(value)}`);
        parsed.os = value;
        break;
      }
      case "--arch": {
        const value = flag.takeValue();
        if (!isReleaseArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        parsed.arch = value;
        break;
      }
      case "--out-dir":
        parsed.outDir = flag.takeValue();
        break;
      case "--version":
        parsed.version = flag.takeValue();
        break;
      case "--bundle-syncthing":
        parsed.bundleSyncthing = true;
        break;
      case "--keep-staging":
        parsed.keepStaging = true;
        break;
      case "--syncthing-version":
        parsed.syncthingVersion = flag.takeValue();
        break;
      case "--syncthing-base-url":
        parsed.syncthingBaseUrl = flag.takeValue();
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: build-release [--os windows|linux|darwin] [--arch x64|arm64|ia32] [--version X] [--out-dir DIR] [--bundle-syncthing] [--syncthing-version V] [--syncthing-base-url URL]",
        );
      default:
        throw new Error(`unknown argument: ${flag.raw}`);
    }
  });
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Archivers (Node built-ins only)                                     */
/* ------------------------------------------------------------------ */

export interface ArchiveEntry {
  /** Forward-slash path inside the archive. */
  name: string;
  data: Buffer;
  /** Unix mode; defaults to 0o644. */
  mode?: number;
}

/** One ustar block (header, data unit, or end-of-archive terminator). */
export const TAR_BLOCK_SIZE = 512;

function writeOctal(buffer: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  buffer.write(`${text}\0`, offset, length, "ascii");
}

export function splitTarName(name: string): { prefix: string; leaf: string } {
  if (name.length <= 100) return { prefix: "", leaf: name };
  const slash = name.lastIndexOf("/");
  if (slash > 0 && slash <= 155 && name.length - slash - 1 <= 100) {
    return { prefix: name.slice(0, slash), leaf: name.slice(slash + 1) };
  }
  throw new Error(`tar entry name too long and cannot be split at '/': ${name}`);
}

/**
 * Encode one 512-byte ustar header. Offsets are the ustar layout:
 * name 0/100, mode 100/8, uid 108/8, gid 116/8, size 124/12,
 * mtime 136/12, chksum 148/8, typeflag 156/1, linkname 157/100,
 * magic 257/6, version 263/2, prefix 345/155. uid/gid are always 0
 * (deterministic rebuilds); the caller supplies mode/size/mtime and
 * the typeflag ("0" regular file, "2" symlink with `linkName`).
 * Shared by `createTarGz` here and `createPkgTarZst` in
 * `scripts/arch-package.ts`, which previously hand-rolled a second
 * copy of this header layout.
 */
export function writeUstarHeader(options: {
  leaf: string;
  prefix: string;
  mode: number;
  size: number;
  mtime: number;
  typeflag: string;
  linkName?: string;
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0);
  header.write(options.leaf, 0, 100, "utf8");
  writeOctal(header, 100, 8, options.mode);
  writeOctal(header, 108, 8, 0); // uid
  writeOctal(header, 116, 8, 0); // gid
  writeOctal(header, 124, 12, options.size);
  writeOctal(header, 136, 12, options.mtime);
  header.fill(0x20, 148, 156); // chksum placeholder (spaces)
  header.write(options.typeflag, 156, 1, "ascii");
  if (options.linkName !== undefined) header.write(options.linkName, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  if (options.prefix !== "") header.write(options.prefix, 345, 155, "utf8");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

/** Build a deterministic ustar archive (zero mtimes), gzip-compressed. */
export function createTarGz(entries: readonly ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const { prefix, leaf } = splitTarName(entry.name);
    chunks.push(
      writeUstarHeader({
        leaf,
        prefix,
        mode: entry.mode ?? 0o644,
        size: entry.data.length,
        mtime: 0, // epoch for reproducibility
        typeflag: "0",
      }),
    );
    chunks.push(entry.data);
    const padding = (TAR_BLOCK_SIZE - (entry.data.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
    if (padding !== 0) chunks.push(Buffer.alloc(padding, 0));
  }
  chunks.push(Buffer.alloc(2 * TAR_BLOCK_SIZE, 0)); // End-of-archive: two zero blocks.
  const gzipped = gzipSync(Buffer.concat(chunks));
  // Zero the gzip header MTIME (bytes 4-7) so rebuilds are byte-identical.
  gzipped.writeUInt32LE(0, 4);
  return gzipped;
}

/** Entry names stored in a `.tar.gz` buffer (test / verification helper). */
export function tarGzEntryNames(data: Buffer): string[] {
  const tar = gunzipSync(data);
  const names: string[] = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const readString = (start: number, length: number): string => {
      const raw = header.toString("utf8", start, start + length);
      const nul = raw.indexOf("\0");
      return (nul === -1 ? raw : raw.slice(0, nul)).trim();
    };
    const name = readString(0, 100);
    const prefix = readString(345, 155);
    const sizeText = header.toString("ascii", 124, 136).trim();
    const size = sizeText === "" ? 0 : Number.parseInt(sizeText, 8);
    names.push(prefix === "" ? name : `${prefix}/${name}`);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

const CRC32_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let value = 0; value < 256; value++) {
    let crc = value;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table.push(crc >>> 0);
  }
  return table;
})();

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build a ZIP archive with STORED (uncompressed) entries. Fixed DOS
 * timestamp (1980-01-01) keeps output deterministic; names are UTF-8.
 */
export function createZip(entries: readonly ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    local.writeUInt16LE(0, 8); // method: STORED
    local.writeUInt16LE(0, 10); // time: 1980-01-01 00:00:00
    local.writeUInt16LE(0x21, 12); // date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18); // compressed size
    local.writeUInt32LE(entry.data.length, 22); // uncompressed size
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, nameBytes, entry.data);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(0x0314, 4); // version made by: Unix, 2.0
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(0, 10);
    record.writeUInt16LE(0, 12);
    record.writeUInt16LE(0x21, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(entry.data.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt16LE(0, 30); // extra
    record.writeUInt16LE(0, 32); // comment
    record.writeUInt16LE(0, 34); // disk number
    record.writeUInt16LE(0, 36); // internal attrs
    record.writeUInt32LE(((entry.mode ?? 0o644) & 0xffff) << 16, 38); // external attrs: unix mode
    record.writeUInt32LE(offset, 42); // local header offset
    central.push(record, nameBytes);
    offset += 30 + nameBytes.length + entry.data.length;
  }
  const centralStart = offset;
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); // disk
  end.writeUInt16LE(0, 6); // central directory disk
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20); // comment length
  return Buffer.concat([...chunks, ...central, end]);
}

/** Entry names stored in a ZIP buffer (test / verification helper). */
export function zipEntryNames(data: Buffer): string[] {
  let eocdOffset = -1;
  for (let index = data.length - 22; index >= Math.max(0, data.length - 65557); index--) {
    if (data.readUInt32LE(index) === 0x06054b50) {
      eocdOffset = index;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("zip archive has no End Of Central Directory record");
  const count = data.readUInt16LE(eocdOffset + 8);
  let cursor = data.readUInt32LE(eocdOffset + 16);
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("corrupt zip central directory");
    }
    const nameLength = data.readUInt16LE(cursor + 28);
    names.push(data.toString("utf8", cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
  }
  return names;
}

/* ------------------------------------------------------------------ */
/* Release assembly                                                   */
/* ------------------------------------------------------------------ */

export function buildReadmeText(input: {
  version: string;
  os: ReleaseOs;
  arch: ReleaseArch;
  bundledSyncthing: boolean;
}): string {
  const binary = input.os === "windows" ? "syncthing.exe" : "syncthing";
  return [
    `Sync Doodad ${input.version} (${input.os}-${input.arch})`,
    "",
    "Fast, native sync for game save data (World of Warcraft first),",
    "staging-only via Syncthing. MPL-2.0 licensed.",
    "",
    "Requirements",
    "  - Node.js >= 22",
    input.bundledSyncthing
      ? `  - Syncthing is bundled under syncthing/${binary} (checksum-verified at build time).`
      : "  - Syncthing installed and on PATH (https://syncthing.net).",
    "",
    "Install",
    `  1. Extract this archive anywhere.`,
    "  2. No install step: the worker is a single self-contained file.",
    "",
    "First run",
    "  node syncdoodad.mjs --help     # list commands",
    "  node syncdoodad.mjs doctor     # report node / syncthing / installs",
    "  node syncdoodad.mjs detect     # print discovered WoW flavors + add-ons",
    "  node syncdoodad.mjs watch      # run the watchdog (single-instance lock)",
    "",
    "Safety notes",
    "  - Sync Doodad only ever syncs an internal staging directory; live",
    "    game folders (e.g. WTF/) are never Syncthing folders.",
    "  - `extract` copies game -> staging after the game exits;",
    "    `inject` copies staging -> game only while the game is stopped.",
    "  - Run `doctor` first and pass --wow-dir when auto-discovery finds",
    "    the wrong install.",
    "",
  ].join("\n");
}

interface ReleaseJson {
  version: string;
  tag: string;
  commit: string;
  builtAt: string;
  platform: string;
  arch: string;
  license: string;
}

async function resolveReleaseJson(
  rootDir: string,
  versionOverride: string | undefined,
  os: ReleaseOs,
  arch: ReleaseArch,
): Promise<ReleaseJson> {
  const distReleaseJson = join(rootDir, "dist", "release.json");
  try {
    const parsed = JSON.parse(await readFile(distReleaseJson, "utf8")) as Partial<ReleaseJson>;
    if (typeof parsed.version === "string" && parsed.version !== "") {
      return {
        version: versionOverride ?? parsed.version,
        tag: typeof parsed.tag === "string" ? parsed.tag : `v${versionOverride ?? parsed.version}`,
        commit: typeof parsed.commit === "string" ? parsed.commit : "unknown",
        builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : new Date().toISOString(),
        platform: typeof parsed.platform === "string" ? parsed.platform : os,
        arch: typeof parsed.arch === "string" ? parsed.arch : arch,
        license: "MPL-2.0",
      };
    }
  } catch {
    // Fall through to the synthetic release.json below.
  }
  if (versionOverride === undefined) {
    throw new Error(
      "no dist/release.json and no --version given; run scripts/generate.ts first (or pass --version)",
    );
  }
  const version = versionOverride;
  return {
    version,
    tag: `v${version}`,
    commit: "unknown",
    builtAt: new Date().toISOString(),
    platform: os,
    arch,
    license: "MPL-2.0",
  };
}

async function collectEntries(dir: string, base: string): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [];
  const walk = async (current: string): Promise<void> => {
    const dirents = (await readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    for (const dirent of dirents) {
      const full = join(current, dirent.name);
      if (dirent.isDirectory()) {
        await walk(full);
      } else if (dirent.isFile()) {
        const info = await stat(full);
        entries.push({
          name: relative(base, full).split(sep).join("/"),
          data: await readFile(full),
          mode: (info.mode & 0o111) !== 0 ? 0o755 : 0o644,
        });
      }
    }
  };
  await walk(dir);
  return entries;
}

/**
 * Merge `artifactPaths` into `<outDir>/SHA256SUMS`: entries for artifacts
 * still present on disk are kept, stale entries are dropped, and each new
 * artifact is hashed by basename. Sorted output keeps rebuilds stable.
 * Shared with `scripts/package-windows.ts`, which checksums two artifacts
 * (zip + installer) per run.
 */
export async function writeSha256sums(outDir: string, artifactPaths: readonly string[]): Promise<string> {
  const sumsPath = join(outDir, "SHA256SUMS");
  const hashes = new Map<string, string>();
  try {
    for (const line of (await readFile(sumsPath, "utf8")).split(/\r?\n/)) {
      const match = /^([0-9a-fA-F]{64})\s+(.+)$/.exec(line.trim());
      if (match === null) continue;
      const name = (match[2] as string).trim();
      try {
        await stat(join(outDir, name));
        hashes.set(name, (match[1] as string).toLowerCase());
      } catch {
        // Artifact no longer present; drop its stale entry.
      }
    }
  } catch {
    // No previous SHA256SUMS yet.
  }
  for (const artifactPath of artifactPaths) {
    hashes.set(archiveFileNameFromPath(artifactPath), sha256Hex(await readFile(artifactPath)));
  }
  const text = [...hashes.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([name, hash]) => `${hash}  ${name}\n`)
    .join("");
  await writeFile(sumsPath, text, "utf8");
  return sumsPath;
}

function archiveFileNameFromPath(path: string): string {
  return path.split(sep).pop() as string;
}

export interface BuildReleaseOptions {
  rootDir: string;
  outDir?: string;
  os?: ReleaseOs;
  arch?: ReleaseArch;
  version?: string;
  bundleSyncthing?: boolean;
  syncthingVersion?: string;
  syncthingBaseUrl?: string;
  /** Keep the extracted staging directory after archiving (default: remove). */
  keepStaging?: boolean;
}

export interface BuildReleaseResult {
  stagingDir: string;
  archivePath: string;
  sha256sumsPath: string;
  version: string;
  os: ReleaseOs;
  arch: ReleaseArch;
  bundledSyncthing: boolean;
  entryNames: string[];
}

/** Assemble, archive, and checksum a release. Throws on any failure. */
export async function buildRelease(options: BuildReleaseOptions): Promise<BuildReleaseResult> {
  const os = options.os ?? defaultOs();
  const arch = options.arch ?? defaultArch();
  const outDir = resolve(options.rootDir, options.outDir ?? "release");
  const releaseJson = await resolveReleaseJson(options.rootDir, options.version, os, arch);
  const version = releaseJson.version;

  const bundlePath = join(options.rootDir, "dist", "syncdoodad.mjs");
  try {
    if (!(await stat(bundlePath)).isFile()) throw new Error("not a file");
  } catch {
    throw new Error(`dist/syncdoodad.mjs not found; run scripts/compile.ts first`);
  }
  const licensePath = join(options.rootDir, "LICENSE");
  try {
    if (!(await stat(licensePath)).isFile()) throw new Error("not a file");
  } catch {
    throw new Error("LICENSE not found at the repository root");
  }

  const stagingDir = join(outDir, `syncdoodad-${version}-${os}-${arch}`);
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(join(stagingDir, "plugins", "wow"), { recursive: true });

  await writeFile(join(stagingDir, "syncdoodad.mjs"), await readFile(bundlePath));
  await writeFile(
    join(stagingDir, "plugins", "wow", "manifest.json"),
    `${JSON.stringify(WOW_MANIFEST, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(stagingDir, "release.json"), `${JSON.stringify(releaseJson, null, 2)}\n`, "utf8");
  await writeFile(
    join(stagingDir, "README.txt"),
    buildReadmeText({
      version,
      os,
      arch,
      bundledSyncthing: options.bundleSyncthing === true,
    }),
    "utf8",
  );
  await writeFile(join(stagingDir, "LICENSE"), await readFile(licensePath));

  if (options.bundleSyncthing === true) {
    // Checksum-verified BEFORE extraction inside fetchSyncthingBinary;
    // a mismatch throws and the build produces no archive.
    await fetchSyncthingBinary({
      os,
      arch,
      destDir: join(stagingDir, "syncthing"),
      ...(options.syncthingVersion !== undefined ? { version: options.syncthingVersion } : {}),
      ...(options.syncthingBaseUrl !== undefined ? { baseUrl: options.syncthingBaseUrl } : {}),
    });
  }

  const entries = await collectEntries(stagingDir, stagingDir);
  const archiveBytes = os === "windows" ? createZip(entries) : createTarGz(entries);
  await mkdir(outDir, { recursive: true });
  const archivePath = join(outDir, archiveFileName(version, os, arch));
  await writeFile(archivePath, archiveBytes);
  const sha256sumsPath = await writeSha256sums(outDir, [archivePath]);
  if (options.keepStaging !== true) {
    await rm(stagingDir, { recursive: true, force: true });
  }
  return {
    stagingDir,
    archivePath,
    sha256sumsPath,
    version,
    os,
    arch,
    bundledSyncthing: options.bundleSyncthing === true,
    entryNames: entries.map((entry) => entry.name),
  };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function main(): Promise<number> {
  try {
    const args = parseBuildReleaseArgs(process.argv.slice(2));
    const result = await buildRelease({
      rootDir: repoRoot(),
      outDir: args.outDir,
      os: args.os,
      arch: args.arch,
      ...(args.version !== undefined ? { version: args.version } : {}),
      bundleSyncthing: args.bundleSyncthing,
      keepStaging: args.keepStaging,
      ...(args.syncthingVersion !== undefined ? { syncthingVersion: args.syncthingVersion } : {}),
      ...(args.syncthingBaseUrl !== undefined ? { syncthingBaseUrl: args.syncthingBaseUrl } : {}),
    });
    process.stdout.write(
      `archive: ${result.archivePath}\nSHA256SUMS: ${result.sha256sumsPath}\n` +
        `entries: ${result.entryNames.join(", ")}\n`,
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
