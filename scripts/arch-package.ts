/**
 * Native Arch Linux `*.pkg.tar.zst` builder for Sync Doodad.
 *
 * NSH 0.10.1 has no `--format arch`, so this builds a pacman package
 * from the base `nsh package --target linux` output directory (the
 * same `-o` dir `scripts/package-linux.ts` validates for `tar.gz`).
 *
 * Install layout (mirrors the deb/RPM packages):
 *
 * - every file under the base `<Name>/` tree (flat layout: the `-o`
 *   root) at `usr/lib/<id>/<relative path>`, so the executable is
 *   `usr/lib/<id>/<Name>` with its `nsh/` directory beside it;
 * - `usr/bin/<Name>` — a symlink to `/usr/lib/<id>/<Name>`;
 * - `<id>.desktop` → `usr/share/applications/<id>.desktop`,
 *   `<id>.png` → `usr/share/icons/hicolor/256x256/apps/<id>.png`,
 *   `<id>.metainfo.xml` → `usr/share/metainfo/<id>.metainfo.xml`
 *   (searched by basename under the app tree, and in the `-o` root
 *   beside a nested `<Name>/` tree). A missing metainfo file, icon,
 *   or desktop entry is skipped, never fatal; a missing executable,
 *   `nsh/bundle.nshc`, or `nsh/app.json` is a hard error.
 *
 * The package is a zstd-compressed ustar archive (hand-rolled writer
 * sharing `writeUstarHeader` with `createTarGz` in
 * `scripts/build-release.ts`, but uncompressed tar + `node:zlib` zstd).
 * Tar entry names are
 * relative (no leading `/`, as pacman expects); only the symlink
 * *target* is absolute. Modes: `0755` for the executable, `0644` for
 * regular files, `0777` for the symlink. Entries are written sorted
 * by name with uid/gid 0 and a fixed mtime of 0 (epoch), so rebuilds
 * of identical inputs are byte-identical on the same Node/zstd.
 *
 * `.PKGINFO` is the first (sorted) entry. Its `size` is the sum of
 * the regular-file bytes in the package, excluding `.PKGINFO`
 * itself (whose length is unknown until `size` is written).
 * `builddate`/`installdate` default to 0 for the same determinism;
 * pass explicit values to override. `pkgname` is `syncdoodad`,
 * `pkgrel` is `1`, `pkgver` is the combinatorial version, and the
 * runtime dependencies are `gtk4` and `webkitgtk-6.0`.
 *
 * Filename (native pacman form): `syncdoodad-<version>-1-<arch>.pkg.tar.zst`.
 *
 * Pure and dependency-free except `node:zlib` / `node:fs/promises`.
 */
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

import { splitTarName, TAR_BLOCK_SIZE, writeUstarHeader } from "./build-release.js";

/** Architectures accepted by the Arch builder (same tokens as `--arch`). */
export type ArchPackageArch = "x86_64" | "aarch64";

export function isArchPackageArch(value: string): value is ArchPackageArch {
  return value === "x86_64" || value === "aarch64";
}

/** Fixed pacman package name. */
export const ARCH_PACKAGE_NAME = "syncdoodad";
/** Fixed pacman release. */
export const ARCH_PACKAGE_REL = "1";
/** Fixed tar mtime (epoch) so rebuilds are byte-identical. */
export const ARCH_PACKAGE_MTIME = 0;
export const ARCH_PACKAGE_LICENSE = "MPL-2.0";
export const ARCH_PACKAGE_URL = "https://github.com/cybtachyon/syncdoodad";
export const ARCH_PACKAGE_PACKAGER = "Derek Reese";
export const ARCH_PACKAGE_DESCRIPTION =
  "Fast, native sync for game save data (World of Warcraft first), staging-only via Syncthing.";
/** Arch runtime packages the NSH Linux binary needs. */
export const ARCH_PACKAGE_DEPENDS: readonly string[] = ["gtk4", "webkitgtk-6.0"];

/** Native pacman file name: `syncdoodad-<version>-1-<arch>.pkg.tar.zst`. */
export function archPackageFileName(version: string, arch: ArchPackageArch): string {
  if (version === "") throw new Error("archPackageFileName: version must be non-empty");
  if (!isArchPackageArch(arch)) throw new Error(`archPackageFileName: invalid arch ${JSON.stringify(arch)}`);
  return `${ARCH_PACKAGE_NAME}-${version}-${ARCH_PACKAGE_REL}-${arch}.pkg.tar.zst`;
}

/* ------------------------------------------------------------------ */
/* .PKGINFO                                                            */
/* ------------------------------------------------------------------ */

export interface PkgInfoInput {
  /** Pacman package name; defaults to `syncdoodad`. */
  pkgname?: string;
  /** Package version; alias: `version`. Required. */
  pkgver?: string;
  /** Alias for `pkgver`. */
  version?: string;
  /** Release number; defaults to `1`. */
  pkgrel?: number | string;
  /** Short description; alias: `description`. */
  pkgdesc?: string;
  /** Alias for `pkgdesc`. */
  description?: string;
  /** Homepage; defaults to the GitHub project URL. */
  url?: string;
  /** Unix epoch seconds; defaults to 0 (deterministic rebuilds). */
  builddate?: number;
  /** Unix epoch seconds; defaults to 0 (deterministic rebuilds). */
  installdate?: number;
  /** Packager name; defaults to `Derek Reese`. */
  packager?: string;
  /** Installed size in bytes (regular-file bytes, excluding `.PKGINFO`); defaults to 0. */
  size?: number;
  /** Architecture token (`x86_64` / `aarch64`). Required. */
  arch?: string;
  /** SPDX license; defaults to `MPL-2.0`. */
  license?: string;
  /** Runtime dependencies; alias: `depend`. Defaults to `gtk4`, `webkitgtk-6.0`. */
  depends?: readonly string[];
  /** Alias for `depends`. */
  depend?: readonly string[];
}

/** Normalised `.PKGINFO` fields, in file order. */
export interface PkgInfo {
  pkgname: string;
  pkgver: string;
  pkgrel: string;
  pkgdesc: string;
  url: string;
  builddate: number;
  installdate: number;
  packager: string;
  size: number;
  arch: string;
  license: string;
  depends: string[];
}

function requireEpochSeconds(label: string, value: number | undefined): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`pkgInfo: ${label} must be a non-negative integer, got ${value}`);
  }
  return value;
}

/** Normalise `PkgInfoInput` (aliases + defaults) into a `PkgInfo`. Throws on missing version/arch. */
export function buildPkgInfo(input: PkgInfoInput): PkgInfo {
  const pkgver = input.pkgver ?? input.version;
  if (pkgver === undefined || pkgver === "") {
    throw new Error("pkgInfo: pkgver (version) is required");
  }
  if (input.arch === undefined || input.arch === "") {
    throw new Error("pkgInfo: arch is required");
  }
  const pkgrel = input.pkgrel === undefined ? ARCH_PACKAGE_REL : String(input.pkgrel);
  if (pkgrel === "") throw new Error("pkgInfo: pkgrel must be non-empty");
  if (input.size !== undefined && (!Number.isInteger(input.size) || input.size < 0)) {
    throw new Error(`pkgInfo: size must be a non-negative integer, got ${input.size}`);
  }
  const depends = [...(input.depends ?? input.depend ?? ARCH_PACKAGE_DEPENDS)];
  if (depends.some((depend) => depend === "")) {
    throw new Error("pkgInfo: depends must not contain empty entries");
  }
  return {
    pkgname: input.pkgname ?? ARCH_PACKAGE_NAME,
    pkgver,
    pkgrel,
    pkgdesc: input.pkgdesc ?? input.description ?? ARCH_PACKAGE_DESCRIPTION,
    url: input.url ?? ARCH_PACKAGE_URL,
    builddate: requireEpochSeconds("builddate", input.builddate),
    installdate: requireEpochSeconds("installdate", input.installdate),
    packager: input.packager ?? ARCH_PACKAGE_PACKAGER,
    size: input.size ?? 0,
    arch: input.arch,
    license: input.license ?? ARCH_PACKAGE_LICENSE,
    depends,
  };
}

function renderPkgInfo(info: PkgInfo): string {
  const lines = [
    `pkgname = ${info.pkgname}`,
    `pkgver = ${info.pkgver}`,
    `pkgrel = ${info.pkgrel}`,
    `pkgdesc = ${info.pkgdesc}`,
    `url = ${info.url}`,
    `builddate = ${info.builddate}`,
    `installdate = ${info.installdate}`,
    `packager = ${info.packager}`,
    `size = ${info.size}`,
    `arch = ${info.arch}`,
    `license = ${info.license}`,
    ...info.depends.map((depend) => `depend = ${depend}`),
  ];
  return `${lines.join("\n")}\n`;
}

/** Render a `.PKGINFO` document from `input` (aliases + defaults applied). */
export function pkgInfoText(input: PkgInfoInput): string {
  return renderPkgInfo(buildPkgInfo(input));
}

/** Parsed `.PKGINFO`: known fields lifted out, repeated `depend` lines collected. */
export interface ParsedPkgInfo {
  pkgname?: string;
  pkgver?: string;
  pkgrel?: string;
  pkgdesc?: string;
  url?: string;
  builddate?: number;
  installdate?: number;
  packager?: string;
  size?: number;
  arch?: string;
  license?: string;
  depends: string[];
}

/** Parse a `.PKGINFO` document (`key = value` lines, `#` comments skipped). */
export function parsePkgInfo(text: string): ParsedPkgInfo {
  const parsed: ParsedPkgInfo = { depends: [] };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator === -1) throw new Error(`parsePkgInfo: malformed line (no '='): ${JSON.stringify(rawLine)}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key === "depend") {
      parsed.depends.push(value);
      continue;
    }
    switch (key) {
      case "builddate":
      case "installdate":
      case "size": {
        const numeric = Number.parseInt(value, 10);
        if (Number.isNaN(numeric)) {
          throw new Error(`parsePkgInfo: ${key} is not numeric: ${JSON.stringify(value)}`);
        }
        if (key === "builddate") parsed.builddate = numeric;
        else if (key === "installdate") parsed.installdate = numeric;
        else parsed.size = numeric;
        break;
      }
      case "pkgname":
        parsed.pkgname = value;
        break;
      case "pkgver":
        parsed.pkgver = value;
        break;
      case "pkgrel":
        parsed.pkgrel = value;
        break;
      case "pkgdesc":
        parsed.pkgdesc = value;
        break;
      case "url":
        parsed.url = value;
        break;
      case "packager":
        parsed.packager = value;
        break;
      case "arch":
        parsed.arch = value;
        break;
      case "license":
        parsed.license = value;
        break;
      default:
        // Unknown keys are ignored: pacman tolerates extra .PKGINFO fields.
        break;
    }
  }
  return parsed;
}

/* ------------------------------------------------------------------ */
/* ustar + zstd                                                        */
/* ------------------------------------------------------------------ */

/** One entry for `createPkgTarZst`. `data` is ignored (and must be empty) for symlinks. */
export interface PkgTarZstEntryInput {
  /** Relative, forward-slash tar name (no leading `/`). */
  name: string;
  /** File contents; defaults to empty (required in effect for regular files). */
  data?: Buffer;
  /** Unix mode; defaults to `0o644`, or `0o777` when `linkName` is set. */
  mode?: number;
  /** Symlink target; when set the entry is a symlink (`typeflag` `2`, size 0). */
  linkName?: string;
}

/** One parsed entry from `listPkgTarZst`. */
export interface PkgTarZstEntry {
  name: string;
  data: Buffer;
  mode: number;
  size: number;
  /** `"0"` for a regular file, `"2"` for a symlink. */
  typeflag: string;
  linkName?: string;
}

function compareEntryNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateTarEntryName(name: string): void {
  if (name === "") throw new Error("tar entry name must be non-empty");
  if (name.startsWith("/") || name.includes("\\")) {
    throw new Error(`tar entry name must be relative and forward-slash separated: ${name}`);
  }
  if (name.split("/").some((segment) => segment === "..")) {
    throw new Error(`tar entry name must not contain '..': ${name}`);
  }
}

/**
 * Build a deterministic `.pkg.tar.zst` in memory: entries sorted by
 * name, ustar headers with uid/gid 0 and the fixed epoch mtime, then
 * zstd-compressed as one stream.
 */
export function createPkgTarZst(entries: readonly PkgTarZstEntryInput[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of [...entries].sort((a, b) => compareEntryNames(a.name, b.name))) {
    validateTarEntryName(entry.name);
    const linkName = entry.linkName;
    const isSymlink = linkName !== undefined;
    if (isSymlink && linkName.length > 100) {
      throw new Error(`tar link name too long (max 100 bytes, ustar): ${linkName}`);
    }
    const { prefix, leaf } = splitTarName(entry.name);
    chunks.push(
      writeUstarHeader({
        leaf,
        prefix,
        mode: entry.mode ?? (isSymlink ? 0o777 : 0o644),
        size: isSymlink ? 0 : (entry.data?.length ?? 0),
        mtime: ARCH_PACKAGE_MTIME,
        typeflag: isSymlink ? "2" : "0",
        ...(isSymlink ? { linkName } : {}),
      }),
    );
    if (!isSymlink) {
      const data = entry.data ?? Buffer.alloc(0);
      chunks.push(data);
      const padding = (TAR_BLOCK_SIZE - (data.length % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
      if (padding !== 0) chunks.push(Buffer.alloc(padding, 0));
    }
  }
  chunks.push(Buffer.alloc(2 * TAR_BLOCK_SIZE, 0)); // End-of-archive: two zero blocks.
  return zstdCompressSync(Buffer.concat(chunks));
}

/** Decompress and parse a `.pkg.tar.zst`, returning entries in stored order. Throws on corrupt input. */
export function listPkgTarZst(data: Buffer): PkgTarZstEntry[] {
  let tar: Buffer;
  try {
    tar = zstdDecompressSync(data);
  } catch (error) {
    throw new Error(
      `invalid .pkg.tar.zst: zstd decompression failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const entries: PkgTarZstEntry[] = [];
  const readString = (header: Buffer, start: number, length: number): string => {
    const raw = header.toString("utf8", start, start + length);
    const nul = raw.indexOf("\0");
    return (nul === -1 ? raw : raw.slice(0, nul)).trim();
  };
  let offset = 0;
  while (offset + TAR_BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK_SIZE);
    if (header.every((byte) => byte === 0)) break; // End-of-archive marker.
    const magic = header.toString("ascii", 257, 263);
    if (magic !== "ustar\0" && magic !== "ustar ") {
      throw new Error(`invalid .pkg.tar.zst: corrupt tar header at offset ${offset} (bad ustar magic)`);
    }
    const leaf = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const name = prefix === "" ? leaf : `${prefix}/${leaf}`;
    const sizeText = header.toString("ascii", 124, 136).trim();
    const size = sizeText === "" ? 0 : Number.parseInt(sizeText, 8);
    if (Number.isNaN(size) || size < 0) {
      throw new Error(`invalid .pkg.tar.zst: bad size in tar header for ${name}`);
    }
    const modeText = header.toString("ascii", 100, 108).trim();
    const mode = modeText === "" ? 0o644 : Number.parseInt(modeText, 8);
    const typeflag = header.toString("ascii", 156, 157);
    const linkName = readString(header, 157, 100);
    const dataStart = offset + TAR_BLOCK_SIZE;
    if (dataStart + size > tar.length) {
      throw new Error(`invalid .pkg.tar.zst: truncated data for ${name}`);
    }
    const entry: PkgTarZstEntry = {
      name,
      data: Buffer.from(tar.subarray(dataStart, dataStart + size)),
      mode: Number.isNaN(mode) ? 0o644 : mode,
      size,
      typeflag,
      ...(linkName === "" ? {} : { linkName }),
    };
    entries.push(entry);
    offset = dataStart + Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  }
  if (offset + TAR_BLOCK_SIZE <= tar.length && !tar.subarray(offset, offset + TAR_BLOCK_SIZE).every((byte) => byte === 0)) {
    // Trailing bytes after the last complete entry that are not the
    // zero-block terminator mean the archive was cut short.
    throw new Error("invalid .pkg.tar.zst: truncated tar archive");
  }
  return entries;
}

/* ------------------------------------------------------------------ */
/* buildArchPackage                                                    */
/* ------------------------------------------------------------------ */

export interface BuildArchPackageOptions {
  /** Base `nsh package --target linux` output dir (`-o` of the tar.gz format). */
  nshDir: string;
  /**
   * App identity from `nsh.json` `name`, e.g. `SyncDoodad`. This is the
   * executable file name and the base output's top-level directory name;
   * NSH strips whitespace from it, so it must not contain any (see
   * `test/nsh-identity.test.ts`). Not a human-facing display name.
   */
  appName: string;
  /** App id, e.g. `com.cybtachyon.syncdoodad` (install prefix + share basenames). */
  id: string;
  /** Combinatorial version, e.g. `0.1.19` (becomes `pkgver`). */
  version: string;
  arch: ArchPackageArch;
  /** Destination `.pkg.tar.zst` path (parent directories are created). */
  outPath: string;
  pkgname?: string;
  pkgdesc?: string;
  url?: string;
  packager?: string;
  license?: string;
  depends?: readonly string[];
  builddate?: number;
  installdate?: number;
}

export interface BuildArchPackageResult {
  outPath: string;
  fileName: string;
  /** Tar entry names in stored (sorted) order, including `.PKGINFO`. */
  entryNames: string[];
  pkgInfo: PkgInfo;
  /** Sum of regular-file bytes in the package, excluding `.PKGINFO`. */
  size: number;
}

async function pathIsFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function pathIsDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

interface CollectedFile {
  /** Forward-slash path relative to the collected root. */
  relativePath: string;
  absolutePath: string;
}

/** Recursively collect regular files under `root`, sorted by relative path. */
async function collectFiles(root: string): Promise<CollectedFile[]> {
  const found: CollectedFile[] = [];
  const walk = async (current: string): Promise<void> => {
    const dirents = (await readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const dirent of dirents) {
      const full = join(current, dirent.name);
      if (dirent.isDirectory()) {
        await walk(full);
      } else if (dirent.isFile()) {
        found.push({ relativePath: relative(root, full).split(sep).join("/"), absolutePath: full });
      }
    }
  };
  await walk(root);
  return found;
}

/** Share destination for a well-known base-output basename, or `undefined`. */
function shareDestinationFor(basename: string, id: string): string | undefined {
  if (basename === `${id}.desktop`) return `usr/share/applications/${id}.desktop`;
  if (basename === `${id}.png`) return `usr/share/icons/hicolor/256x256/apps/${id}.png`;
  if (basename === `${id}.metainfo.xml`) return `usr/share/metainfo/${id}.metainfo.xml`;
  return undefined;
}

/**
 * Build a `.pkg.tar.zst` from a base `nsh package --target linux`
 * output dir and write it to `outPath`. Throws when the base output
 * lacks the executable, `nsh/bundle.nshc`, or `nsh/app.json`.
 */
/**
 * Locate the app tree in a base output dir: nested under `<Name>/`,
 * or flat (the executable directly under the `-o` dir). Throws when
 * neither layout is present.
 */
async function resolveAppRoot(nshDir: string, appName: string): Promise<{ appRoot: string; nested: boolean }> {
  const nestedRoot = join(nshDir, appName);
  if (await pathIsDirectory(nestedRoot)) {
    return { appRoot: nestedRoot, nested: true };
  }
  if (await pathIsFile(nestedRoot)) {
    // Flat layout: the executable sits directly in the `-o` dir.
    return { appRoot: nshDir, nested: false };
  }
  throw new Error(
    `arch package: base nsh package output in ${nshDir} is missing required entries: ` +
      `${appName}/${appName}, ${appName}/nsh/bundle.nshc, ${appName}/nsh/app.json`,
  );
}

/** Throw unless `appRoot` contains the executable, `nsh/bundle.nshc`, and `nsh/app.json`. */
async function assertRequiredEntries(
  appRoot: string,
  nshDir: string,
  appName: string,
  nested: boolean,
): Promise<void> {
  const required = [appName, "nsh/bundle.nshc", "nsh/app.json"];
  const missing: string[] = [];
  for (const entry of required) {
    if (!(await pathIsFile(join(appRoot, entry)))) missing.push(entry);
  }
  if (missing.length > 0) {
    const display = missing.map((entry) => (nested ? `${appName}/${entry}` : entry));
    throw new Error(
      `arch package: base nsh package output in ${nshDir} is missing required entries: ${display.join(", ")}`,
    );
  }
}

/**
 * Collect the package entries from the app tree: every file under
 * `appRoot` at `usr/lib/<id>/…` (executable `0755`, rest `0644`),
 * well-known share basenames redirected to `usr/share/…` (including
 * copies beside a nested `<Name>/` tree), plus the `/usr/bin/<Name>`
 * symlink. `.PKGINFO` is appended by the caller, once the total size
 * of these entries is known.
 */
async function collectPackageEntries(
  appRoot: string,
  nshDir: string,
  nested: boolean,
  appName: string,
  id: string,
): Promise<PkgTarZstEntryInput[]> {
  const entries: PkgTarZstEntryInput[] = [];
  const placedShare = new Set<string>();
  const pushFile = async (absolutePath: string, destination: string, mode: number): Promise<void> => {
    entries.push({ name: destination, data: await readFile(absolutePath), mode });
  };
  for (const file of await collectFiles(appRoot)) {
    const shareDestination = shareDestinationFor(basename(file.absolutePath), id);
    if (shareDestination !== undefined) {
      placedShare.add(basename(file.absolutePath));
      await pushFile(file.absolutePath, shareDestination, 0o644);
    } else {
      await pushFile(
        file.absolutePath,
        `usr/lib/${id}/${file.relativePath}`,
        file.relativePath === appName ? 0o755 : 0o644,
      );
    }
  }
  if (nested) {
    // Share files may also sit beside the `<Name>/` tree, directly
    // under the `-o` dir (never the `.tar.gz` archive itself).
    for (const file of await collectFiles(nshDir)) {
      if (file.relativePath.startsWith(`${appName}/`)) continue;
      const shareDestination = shareDestinationFor(basename(file.absolutePath), id);
      if (shareDestination === undefined || placedShare.has(basename(file.absolutePath))) continue;
      placedShare.add(basename(file.absolutePath));
      await pushFile(file.absolutePath, shareDestination, 0o644);
    }
  }
  entries.push({
    name: `usr/bin/${appName}`,
    data: Buffer.alloc(0),
    mode: 0o777,
    linkName: `/usr/lib/${id}/${appName}`,
  });
  return entries;
}

/**
 * Build a `.pkg.tar.zst` from a base `nsh package --target linux`
 * output dir and write it to `outPath`. Throws when the base output
 * lacks the executable, `nsh/bundle.nshc`, or `nsh/app.json`.
 */
export async function buildArchPackage(options: BuildArchPackageOptions): Promise<BuildArchPackageResult> {
  const { nshDir, appName, id, version, arch, outPath } = options;
  if (appName === "" || id === "") {
    throw new Error("buildArchPackage: appName and id must be non-empty");
  }
  const { appRoot, nested } = await resolveAppRoot(nshDir, appName);
  await assertRequiredEntries(appRoot, nshDir, appName, nested);
  const entries = await collectPackageEntries(appRoot, nshDir, nested, appName, id);

  const size = entries.reduce((sum, entry) => sum + (entry.data?.length ?? 0), 0);
  const pkgInfo = buildPkgInfo({
    pkgname: options.pkgname,
    pkgver: version,
    pkgdesc: options.pkgdesc,
    url: options.url,
    builddate: options.builddate,
    installdate: options.installdate,
    packager: options.packager,
    size,
    arch,
    license: options.license,
    depends: options.depends,
  });
  entries.push({ name: ".PKGINFO", data: Buffer.from(renderPkgInfo(pkgInfo), "utf8"), mode: 0o644 });

  const bytes = createPkgTarZst(entries);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, bytes);
  return {
    outPath,
    fileName: basename(outPath),
    entryNames: entries.map((entry) => entry.name).sort(compareEntryNames),
    pkgInfo,
    size,
  };
}
