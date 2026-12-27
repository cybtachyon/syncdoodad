/**
 * Package the NSH Linux release with the Rust `nsh` CLI:
 *
 *   nsh package --target linux [-o <nsh-out>/linux-<format>] --app-version <v> --build <n>
 *
 * run from the repo root (entry defaults from `nsh.json` `"entry"`;
 * `--entry` forwards a positional entry override). Produces, under
 * `release/`:
 *
 * - `syncdoodad-<version>-linux-<arch>.tar.gz` — the base output
 *   (`--format` omitted): `<Name>/` containing the `<Name>` executable,
 *   `nsh/bundle.nshc` and `nsh/app.json`, plus the `<Name>.tar.gz` archive.
 * - `syncdoodad-<version>-linux-<arch>.AppImage`
 * - `syncdoodad-<version>-linux-<arch>.flatpak` — a real `.flatpak`
 *   bundle only. When `flatpak-builder` is absent NSH writes only the
 *   `flatpak/<id>.yml` manifest, and this script FAILS the whole run
 *   naming `flatpak-builder`; there is no manifest-only fallback and no
 *   `--flatpak-manifest-ok` flag. The `.yml` manifest is never published.
 * - `syncdoodad_<version>_<deb-arch>.deb` and
 *   `syncdoodad-<version>-1.<arch>.rpm` — NSH's native names, published
 *   exactly as written (discovered by extension in the per-format `-o`
 *   dir), not renamed to the canonical `syncdoodad-*-linux-*` form.
 * - `syncdoodad-<version>-1-<arch>.pkg.tar.zst` — built by
 *   `scripts/arch-package.ts` from the base output (NSH has no
 *   `--format arch`): `usr/lib/<id>/` layout with a `/usr/bin`
 *   symlink, desktop entry / icon / metainfo under `usr/share/`,
 *   and `.PKGINFO` depending on `gtk4` + `webkitgtk-6.0`. The base
 *   `-o` dir is kept until this is built, even when `tar.gz` itself
 *   is not published.
 * - `release/SHA256SUMS`, written once over every published artifact
 *   via the shared `writeSha256sums` helper from `build-release.ts`.
 *
 * Native output names are not stable enough to hard-code, so each
 * format's artifact is discovered by scanning its per-format `-o` dir
 * for exactly one file with the expected extension; zero or more than
 * one is a hard error.
 *
 * **Combinatorial versioning** (no `--version`/`--build` flags — the
 * version is always derived): major/minor come from `dist/release.json`
 * (written by `scripts/generate.ts` from `package.json`); the patch is
 * the commit count from `git rev-list --count HEAD`. Effective
 * `--app-version` is `major.minor.<patch>` and `--build` is
 * `((major * 100) + minor) * 10000 + patch` (patch must be < 10000).
 * Derivation lives in `scripts/versioning.ts` (TASK-002).
 *
 * The `arch` format is built locally by `scripts/arch-package.ts`
 * (TASK-004) from the base output, so it needs no extra tooling
 * beyond Node's `zstd`. Requesting `arch` without `tar.gz` still
 * runs the base `nsh package` once to obtain the base output; the
 * intermediate `.tar.gz` is then not published.
 *
 * Prerequisites: Linux host, `nsh` CLI on PATH, git, and
 * `dist/release.json` (run `scripts/generate.ts` first). AppImage
 * additionally needs `appimagetool` (`NSH_APPIMAGETOOL`); Flatpak needs
 * `flatpak-builder` (see above). Artifacts are unsigned.
 *
 * Run standalone: `pnpm run tsx -- scripts/package-linux.ts [--arch x86_64|aarch64] [--formats tar.gz,appimage,flatpak,deb,rpm,arch] [--out-dir DIR] [--nsh-out DIR] [--entry ENTRY] [--keep-nsh-out]`
 */
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { archPackageFileName, buildArchPackage } from "./arch-package.js";
import { writeSha256sums } from "./build-release.js";
import { forEachFlag } from "./cli-args.js";
import { defaultCommandRunner, runChecked, type CommandRunner } from "./command-runner.js";
import { defaultGitRunner } from "./generate.js";
import {
  derivePackageVersion,
  readAppIdentity,
  type GitRunner,
} from "./versioning.js";

export type { CommandResult, CommandRunner } from "./command-runner.js";
export { defaultCommandRunner } from "./command-runner.js";

/** Default output directory (parser default and `packageLinux` fallback). */
export const DEFAULT_OUT_DIR = "release";
/** Default `nsh package -o` directory (parser default and fallback). */
export const DEFAULT_NSH_OUT = ".nsh/out";

/* ------------------------------------------------------------------ */
/* Argument / platform helpers                                         */
/* ------------------------------------------------------------------ */

/** Architectures accepted by the Linux packaging step. */
export type PackageLinuxArch = "x86_64" | "aarch64";

export function isPackageLinuxArch(value: string): value is PackageLinuxArch {
  return value === "x86_64" || value === "aarch64";
}

export function defaultPackageLinuxArch(): PackageLinuxArch {
  if (process.arch === "x64") return "x86_64";
  if (process.arch === "arm64") return "aarch64";
  throw new Error(`unsupported host architecture: ${process.arch} (use --arch x86_64|aarch64)`);
}

/** Formats `nsh package --target linux` can emit, plus the local Arch builder. */
export type PackageLinuxFormat = "tar.gz" | "appimage" | "flatpak" | "deb" | "rpm" | "arch";

/** Default `--formats` set: every NSH format plus the Arch builder (TASK-004). */
export const DEFAULT_PACKAGE_LINUX_FORMATS: readonly PackageLinuxFormat[] = [
  "tar.gz",
  "appimage",
  "flatpak",
  "deb",
  "rpm",
  "arch",
];

export function isPackageLinuxFormat(value: string): value is PackageLinuxFormat {
  return (DEFAULT_PACKAGE_LINUX_FORMATS as readonly string[]).includes(value);
}

export interface PackageLinuxArgs {
  arch: PackageLinuxArch;
  formats: PackageLinuxFormat[];
  outDir: string;
  nshOut: string;
  entry?: string;
  keepNshOut: boolean;
}

/** Parse one `--formats` value: comma-separated tokens, trimmed, de-duplicated. */
export function parsePackageLinuxFormats(value: string): PackageLinuxFormat[] {
  const formats: PackageLinuxFormat[] = [];
  for (const token of value.split(",")) {
    const trimmed = token.trim();
    if (!isPackageLinuxFormat(trimmed)) {
      throw new Error(
        `invalid --formats ${JSON.stringify(value)}: unknown format ${JSON.stringify(trimmed)} ` +
          `(expected ${DEFAULT_PACKAGE_LINUX_FORMATS.join("|")})`,
      );
    }
    if (!formats.includes(trimmed)) formats.push(trimmed);
  }
  if (formats.length === 0) {
    throw new Error(`invalid --formats ${JSON.stringify(value)}: no formats given`);
  }
  return formats;
}

export function parsePackageLinuxArgs(argv: readonly string[]): PackageLinuxArgs {
  let arch: PackageLinuxArch | undefined;
  let formats: PackageLinuxFormat[] | undefined;
  const parsed: PackageLinuxArgs = {
    arch: "x86_64",
    formats: [],
    outDir: DEFAULT_OUT_DIR,
    nshOut: DEFAULT_NSH_OUT,
    keepNshOut: false,
  };
  forEachFlag(argv, (flag) => {
    switch (flag.name) {
      case "--arch": {
        const value = flag.takeValue();
        if (!isPackageLinuxArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        arch = value;
        parsed.arch = value;
        break;
      }
      case "--formats": {
        // Repeatable: accumulate across occurrences (comma-separated
        // values within one occurrence are merged by the helper).
        const value = flag.takeValue();
        for (const format of parsePackageLinuxFormats(value)) {
          if (formats === undefined) formats = [];
          if (!formats.includes(format)) formats.push(format);
        }
        parsed.formats = formats ?? [];
        break;
      }
      case "--out-dir":
        parsed.outDir = flag.takeValue();
        break;
      case "--nsh-out":
        parsed.nshOut = flag.takeValue();
        break;
      case "--entry":
        parsed.entry = flag.takeValue();
        break;
      case "--keep-nsh-out":
        parsed.keepNshOut = true;
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: package-linux [--arch x86_64|aarch64] [--formats tar.gz,appimage,flatpak,deb,rpm,arch] " +
            "[--out-dir DIR] [--nsh-out DIR] [--entry ENTRY] [--keep-nsh-out]",
        );
      default:
        throw new Error(`unknown argument: ${flag.raw}`);
    }
  });
  // Resolve the default only when --arch was not given, so an explicit
  // --arch still works on a host whose process.arch is unmapped.
  if (arch === undefined) parsed.arch = defaultPackageLinuxArch();
  if (formats === undefined) parsed.formats = [...DEFAULT_PACKAGE_LINUX_FORMATS];
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Naming                                                              */
/* ------------------------------------------------------------------ */

/** Debian arch token for a Linux arch: `x86_64` → `amd64`, `aarch64` → `arm64`. */
export function debArchFor(arch: PackageLinuxArch): "amd64" | "arm64" {
  return arch === "x86_64" ? "amd64" : "arm64";
}

/** RPM arch token for a Linux arch (same token as the NSH `--arch` value). */
export function rpmArchFor(arch: PackageLinuxArch): PackageLinuxArch {
  return arch;
}

/**
 * Canonical `release/` file name for one format/version/arch. deb and
 * RPM use NSH's native names (which `packageLinux` also publishes
 * as-written); `arch` uses the native pacman form from `arch-package.ts`.
 */
export function canonicalArtifactFileName(
  format: PackageLinuxFormat,
  version: string,
  arch: PackageLinuxArch,
): string {
  switch (format) {
    case "tar.gz":
      return `syncdoodad-${version}-linux-${arch}.tar.gz`;
    case "appimage":
      return `syncdoodad-${version}-linux-${arch}.AppImage`;
    case "flatpak":
      return `syncdoodad-${version}-linux-${arch}.flatpak`;
    case "deb":
      return `syncdoodad_${version}_${debArchFor(arch)}.deb`;
    case "rpm":
      return `syncdoodad-${version}-1.${rpmArchFor(arch)}.rpm`;
    case "arch":
      // Single source of truth for the pacman file name (incl. rel).
      return archPackageFileName(version, arch);
  }
}

export function canonicalArtifactPath(
  outDir: string,
  format: PackageLinuxFormat,
  version: string,
  arch: PackageLinuxArch,
): string {
  return join(outDir, canonicalArtifactFileName(format, version, arch));
}

/** File extension (including any dot) used to discover a format's artifact. */
export function formatExtension(format: PackageLinuxFormat): string {
  switch (format) {
    case "tar.gz":
      return ".tar.gz";
    case "appimage":
      return ".AppImage";
    case "flatpak":
      return ".flatpak";
    case "deb":
      return ".deb";
    case "rpm":
      return ".rpm";
    case "arch":
      return ".pkg.tar.zst";
  }
}

/* ------------------------------------------------------------------ */
/* Artifact discovery (pure)                                           */
/* ------------------------------------------------------------------ */

/**
 * Return the single entry in `entries` (file names or `/`-separated
 * relative paths) whose basename ends with `extension`
 * (case-insensitive). Throws when there are zero or more than one.
 */
export function findSingleArtifactByExtension(
  entries: readonly string[],
  extension: string,
  label: string,
): string {
  const wanted = extension.toLowerCase();
  const matches = entries.filter((entry) => basename(entry).toLowerCase().endsWith(wanted));
  if (matches.length === 0) {
    throw new Error(`${label}: expected exactly one *${extension} file, found none`);
  }
  if (matches.length > 1) {
    throw new Error(
      `${label}: expected exactly one *${extension} file, found ${matches.length}: ${matches.join(", ")}`,
    );
  }
  return matches[0] as string;
}

/** Recursively collect file paths under `dir`, as `/`-separated relative paths. */
async function collectRelativeFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let dirents;
    try {
      dirents = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      const full = join(current, dirent.name);
      if (dirent.isDirectory()) {
        await walk(full);
      } else if (dirent.isFile()) {
        found.push(relative(dir, full).split(sep).join("/"));
      }
    }
  };
  await walk(dir);
  return found;
}

/**
 * Discover the single artifact with `extension` under `dir` (recursive).
 * `missingHint`, when given, replaces the generic zero-match error —
 * used for Flatpak, where zero `.flatpak` files means `flatpak-builder`
 * was absent.
 */
async function discoverSingleArtifactInDir(
  dir: string,
  extension: string,
  label: string,
  missingHint?: string,
): Promise<string> {
  const entries = await collectRelativeFiles(dir);
  try {
    return join(dir, findSingleArtifactByExtension(entries, extension, label));
  } catch (error) {
    if (missingHint !== undefined && error instanceof Error && /found none/.test(error.message)) {
      throw new Error(missingHint, { cause: error });
    }
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Base output validation (pure + fs)                                  */
/* ------------------------------------------------------------------ */

/** Entries the base (`--format` omitted) `-o` dir must contain, relative to it. */
export function expectedBaseOutputEntries(appName: string): string[] {
  return [`${appName}/${appName}`, `${appName}/nsh/bundle.nshc`, `${appName}/nsh/app.json`];
}

/**
 * Throw unless `entries` (relative paths under the base `-o` dir)
 * contains the required trio: the `<Name>` executable plus
 * `nsh/bundle.nshc` and `nsh/app.json`. Accepts the documented
 * `<Name>/`-nested layout and, tolerantly, a flat layout directly
 * under the `-o` dir.
 */
export function validateBaseOutputEntries(entries: readonly string[], appName: string): void {
  const present = new Set(entries.map((entry) => entry.split(sep).join("/")));
  const nested = expectedBaseOutputEntries(appName);
  if (nested.every((entry) => present.has(entry))) return;
  const flat = [appName, "nsh/bundle.nshc", "nsh/app.json"];
  if (flat.every((entry) => present.has(entry))) return;
  const missing = nested.filter((entry) => !present.has(entry));
  throw new Error(
    `base nsh package output is missing required entries: ${missing.join(", ")} ` +
      `(found: ${entries.join(", ") || "none"})`,
  );
}

/** Validate the trio in the base `-o` dir, then that exactly one `.tar.gz` exists. */
async function validateBaseOutput(dir: string, appName: string): Promise<void> {
  const entries = await collectRelativeFiles(dir);
  validateBaseOutputEntries(entries, appName);
  findSingleArtifactByExtension(entries, ".tar.gz", `base nsh package output in ${dir}`);
}

/* ------------------------------------------------------------------ */
/* Stale cleanup                                                       */
/* ------------------------------------------------------------------ */

/**
 * Remove previous artifacts for `arch` from `outDir` so `writeSha256sums`
 * (which merges into an existing `SHA256SUMS`) cannot retain a stale
 * version. Recognises both naming families: canonical
 * `syncdoodad-*-linux-<arch>.*` (including `.pkg.tar.zst`) and NSH's /
 * the Arch builder's native deb (`syncdoodad_*_<amd64|arm64>.deb`),
 * RPM (`syncdoodad-*-1.<arch>.rpm`) and pacman
 * (`syncdoodad-*-1-<arch>.pkg.tar.zst`) names. Other-arch artifacts stay.
 */
export async function cleanStaleLinuxArtifacts(outDir: string, arch: PackageLinuxArch): Promise<void> {
  // Canonical-family extensions come from `formatExtension` (the single
  // home for per-format extensions) rather than a second hand-list.
  const canonicalExtensions = DEFAULT_PACKAGE_LINUX_FORMATS.map((format) =>
    formatExtension(format).slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const patterns = [
    new RegExp(`^syncdoodad-.+-linux-${arch}\\.(?:${canonicalExtensions.join("|")})$`),
    new RegExp(`^syncdoodad_.+_${debArchFor(arch)}\\.deb$`),
    new RegExp(`^syncdoodad-.+-\\d+\\.${rpmArchFor(arch)}\\.rpm$`),
    new RegExp(`^syncdoodad-.+-\\d+-${arch}\\.pkg\\.tar\\.zst$`),
  ];
  let names: string[];
  try {
    names = await readdir(outDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (patterns.some((pattern) => pattern.test(name))) {
      await rm(join(outDir, name), { force: true });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Packaging                                                           */
/* ------------------------------------------------------------------ */

export interface PackageLinuxOptions {
  rootDir: string;
  arch?: PackageLinuxArch;
  formats?: readonly PackageLinuxFormat[];
  outDir?: string;
  nshOut?: string;
  entry?: string;
  keepNshOut?: boolean;
}

export interface PackageLinuxDeps {
  run?: CommandRunner;
  gitRun?: GitRunner;
  platform?: string;
}

export interface PackageLinuxArtifact {
  format: PackageLinuxFormat;
  path: string;
}

export interface PackageLinuxResult {
  version: string;
  build: number;
  major: number;
  minor: number;
  patch: number;
  arch: PackageLinuxArch;
  appName: string;
  appId: string;
  /** Per-format published artifact paths, in the order formats were built. */
  artifacts: PackageLinuxArtifact[];
  /** The same artifacts keyed by format. */
  artifactsByFormat: Partial<Record<PackageLinuxFormat, string>>;
  sha256sumsPath: string;
  nshOutDir: string;
  tarGzPath?: string;
  appImagePath?: string;
  flatpakPath?: string;
  debPath?: string;
  rpmPath?: string;
  archPath?: string;
}

interface DiscoveredArtifact {
  format: PackageLinuxFormat;
  sourcePath: string;
  destinationPath: string;
}

interface BuildFormatOptions {
  run: CommandRunner;
  format: PackageLinuxFormat;
  formatDir: string;
  rootDir: string;
  version: string;
  build: number;
  entry: string | undefined;
  outDir: string;
  arch: PackageLinuxArch;
  appName: string;
}

async function buildFormat(options: BuildFormatOptions): Promise<DiscoveredArtifact> {
  const { run, format, formatDir, rootDir, version, build, entry, outDir, arch, appName } = options;
  const label =
    format === "tar.gz"
      ? `base nsh package output in ${formatDir}`
      : `nsh package --format ${format} output in ${formatDir}`;
  runChecked(
    run,
    "nsh",
    [
      "package",
      "--target",
      "linux",
      ...(format === "tar.gz" ? [] : ["--format", format]),
      "-o",
      formatDir,
      "--app-version",
      version,
      "--build",
      String(build),
      ...(entry !== undefined ? [entry] : []),
    ],
    rootDir,
  );
  if (format === "tar.gz") {
    await validateBaseOutput(formatDir, appName);
  }
  const extension = formatExtension(format);
  const sourcePath = await discoverSingleArtifactInDir(
    formatDir,
    extension,
    label,
    format === "flatpak"
      ? `nsh package --format flatpak did not produce a .flatpak bundle in ${formatDir} ` +
          `(only the flatpak/<id>.yml manifest was written): install flatpak-builder ` +
          `(and flatpak) and re-run; there is no manifest-only fallback`
      : undefined,
  );
  // deb/RPM keep NSH's native names exactly as written; every other
  // format is renamed to its canonical `syncdoodad-<version>-linux-<arch>` name.
  const destinationPath =
    format === "deb" || format === "rpm"
      ? join(outDir, basename(sourcePath))
      : canonicalArtifactPath(outDir, format, version, arch);
  return { format, sourcePath, destinationPath };
}

/**
 * Build the Arch package from the base output. When `tar.gz` was not
 * requested, run the base `nsh package` once just for this (its
 * `.tar.gz` is not published).
 */
async function buildArchArtifact(options: {
  run: CommandRunner;
  baseFormatDir: string;
  rootDir: string;
  version: string;
  build: number;
  entry: string | undefined;
  outDir: string;
  arch: PackageLinuxArch;
  appName: string;
  appId: string;
  nshOutDir: string;
  baseBuilt: boolean;
}): Promise<DiscoveredArtifact> {
  const { run, baseFormatDir, rootDir, version, build, entry, outDir, arch, appName, appId, nshOutDir } = options;
  if (!options.baseBuilt) {
    await buildFormat({ run, format: "tar.gz", formatDir: baseFormatDir, rootDir, version, build, entry, outDir, arch, appName });
  }
  const stagedArchPath = join(nshOutDir, "linux-arch", archPackageFileName(version, arch));
  await buildArchPackage({
    nshDir: baseFormatDir,
    appName,
    id: appId,
    version,
    arch,
    outPath: stagedArchPath,
  });
  return {
    format: "arch",
    sourcePath: stagedArchPath,
    destinationPath: canonicalArtifactPath(outDir, "arch", version, arch),
  };
}

/**
 * Publish every discovered artifact (after all formats succeeded, so a
 * failure publishes nothing partial): clean stale same-arch artifacts
 * first so `writeSha256sums` cannot retain an old version, copy, then
 * write `SHA256SUMS`. Returns the `SHA256SUMS` path.
 */
async function publishDiscoveredArtifacts(
  outDir: string,
  arch: PackageLinuxArch,
  discovered: readonly DiscoveredArtifact[],
): Promise<string> {
  await cleanStaleLinuxArtifacts(outDir, arch);
  for (const artifact of discovered) {
    await cp(artifact.sourcePath, artifact.destinationPath);
  }
  return writeSha256sums(
    outDir,
    discovered.map((artifact) => artifact.destinationPath),
  );
}

/**
 * Run `nsh package --target linux` once per requested format and
 * produce the canonical `release/` artifacts plus `SHA256SUMS`.
 * Throws on any failure (non-Linux host, missing inputs, invalid base
 * output, zero/multiple artifacts, Flatpak without `flatpak-builder`,
 * or an incomplete base output for the Arch builder).
 */
export async function packageLinux(
  options: PackageLinuxOptions,
  deps: PackageLinuxDeps = {},
): Promise<PackageLinuxResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "linux") {
    throw new Error(
      `package-linux.ts is Linux-only (host platform: ${platform}); run it on Linux`,
    );
  }
  const formats = [...(options.formats ?? DEFAULT_PACKAGE_LINUX_FORMATS)];
  if (formats.length === 0) {
    throw new Error("package-linux: no formats requested");
  }

  const run = deps.run ?? defaultCommandRunner;
  const gitRun = deps.gitRun ?? defaultGitRunner;
  const arch = options.arch ?? defaultPackageLinuxArch();
  const rootDir = resolve(options.rootDir);
  const outDir = resolve(rootDir, options.outDir ?? DEFAULT_OUT_DIR);
  const nshOutDir = resolve(rootDir, options.nshOut ?? DEFAULT_NSH_OUT);

  const { major, minor, patch, version, build } = await derivePackageVersion(rootDir, gitRun);
  const { name: appName, id: appId } = await readAppIdentity(rootDir);

  // Start from a clean nsh-out so stale artifacts from a previous run
  // can never mask a failure or be picked up as fresh output.
  await rm(nshOutDir, { recursive: true, force: true });
  await mkdir(nshOutDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const discovered: DiscoveredArtifact[] = [];
  const baseFormatDir = join(nshOutDir, "linux-tar.gz");
  let baseBuilt = false;
  for (const format of formats.filter((candidate) => candidate !== "arch")) {
    const formatDir = join(nshOutDir, `linux-${format}`);
    discovered.push(
      await buildFormat({
        run,
        format,
        formatDir,
        rootDir,
        version,
        build,
        entry: options.entry,
        outDir,
        arch,
        appName,
      }),
    );
    if (format === "tar.gz") baseBuilt = true;
  }
  if (formats.includes("arch")) {
    // Arch is derived from the base output, so it is built last and
    // the base `-o` dir is kept until now. When `tar.gz` was not
    // requested, run the base `nsh package` once just for this; its
    // `.tar.gz` is not published.
    discovered.push(await buildArchArtifact({
      run,
      baseFormatDir,
      rootDir,
      version,
      build,
      entry: options.entry,
      outDir,
      arch,
      appName,
      appId,
      nshOutDir,
      baseBuilt,
    }));
  }

  // Publish only after every format succeeded: a Flatpak failure must
  // fail the whole run without publishing a partial set. Clean stale
  // same-arch artifacts first so SHA256SUMS cannot retain old versions.
  const sha256sumsPath = await publishDiscoveredArtifacts(outDir, arch, discovered);

  if (options.keepNshOut !== true) {
    await rm(nshOutDir, { recursive: true, force: true });
  }

  const artifacts: PackageLinuxArtifact[] = discovered.map(({ format, destinationPath }) => ({
    format,
    path: destinationPath,
  }));
  const artifactsByFormat: Partial<Record<PackageLinuxFormat, string>> = {};
  for (const { format, path } of artifacts) artifactsByFormat[format] = path;

  return {
    version,
    build,
    major,
    minor,
    patch,
    arch,
    appName,
    appId,
    artifacts,
    artifactsByFormat,
    sha256sumsPath,
    nshOutDir,
    ...(artifactsByFormat["tar.gz"] !== undefined ? { tarGzPath: artifactsByFormat["tar.gz"] } : {}),
    ...(artifactsByFormat["appimage"] !== undefined ? { appImagePath: artifactsByFormat["appimage"] } : {}),
    ...(artifactsByFormat["flatpak"] !== undefined ? { flatpakPath: artifactsByFormat["flatpak"] } : {}),
    ...(artifactsByFormat["deb"] !== undefined ? { debPath: artifactsByFormat["deb"] } : {}),
    ...(artifactsByFormat["rpm"] !== undefined ? { rpmPath: artifactsByFormat["rpm"] } : {}),
    ...(artifactsByFormat["arch"] !== undefined ? { archPath: artifactsByFormat["arch"] } : {}),
  };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function main(): Promise<number> {
  try {
    const args = parsePackageLinuxArgs(process.argv.slice(2));
    const result = await packageLinux({
      rootDir: repoRoot(),
      arch: args.arch,
      formats: args.formats,
      outDir: args.outDir,
      nshOut: args.nshOut,
      ...(args.entry !== undefined ? { entry: args.entry } : {}),
      keepNshOut: args.keepNshOut,
    });
    const lines = result.artifacts.map(({ format, path }) => `${format}: ${path}`);
    process.stdout.write(
      `${lines.join("\n")}\nSHA256SUMS: ${result.sha256sumsPath}\n` +
        `version: ${result.version} build: ${result.build} arch: ${result.arch}\n`,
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
