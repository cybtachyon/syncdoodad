/**
 * Package the NSH Windows release with the Rust `nsh` CLI:
 *
 *   nsh package --target windows -o <nsh-out> --app-version <v> --build <n>
 *
 * run from the repo root (entry defaults from `nsh.json` `"entry"`;
 * `--entry` forwards a positional entry override). Produces, under
 * `release/`:
 *
 * - `syncdoodad-<version>-windows-<arch>.zip` — the NSH zip renamed from
 *   the generated `<Name>.zip`, containing `<Name>.exe` +
 *   `nsh/bundle.nshc` + `nsh/app.json` (validated with the existing
 *   `zipEntryNames` helper from `build-release.ts`).
 * - `syncdoodad-<version>-windows-<arch>-setup.exe` — the Inno Setup 6
 *   installer. If `nsh package` already produced `<Name>-setup.exe`
 *   (Inno Setup 6 found), it is used as-is. Otherwise `ISCC.exe` is
 *   located (`ISCC` env var → `PATH` via `where`/`which` →
 *   `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`) and the generated
 *   `<Name>.iss` is compiled explicitly in the nsh-out directory; the
 *   result is renamed to the canonical name. Missing `ISCC.exe` fails
 *   with an actionable error.
 * - `release/SHA256SUMS`, merged for both artifacts via the shared
 *   `writeSha256sums` helper from `build-release.ts`.
 *
 * **Combinatorial versioning** (no `--version`/`--build` flags — the
 * version is always derived): major/minor come from `dist/release.json`
 * (written by `scripts/generate.ts` from `package.json`); the patch is
 * the commit count from `git rev-list --count HEAD`. Effective
 * `--app-version` is `major.minor.<patch>` and `--build` is
 * `((major * 100) + minor) * 10000 + patch` (patch must be < 10000).
 *
 * The generated `.iss` is the single source of truth for installer
 * metadata (AppId, per-user `PrivilegesRequired=lowest`, version); this
 * script never hand-writes an `.iss` template. Its
 * `ArchitecturesAllowed` is validated against `--arch` (x64 requires
 * `x64compatible`, arm64 requires `arm64`) — a mismatch is a hard error.
 * Artifacts are unsigned; `nsh` version pinning lives in the workflow.
 *
 * Prerequisites: Windows host, `nsh` CLI on PATH, git, and
 * `dist/release.json` (run `scripts/generate.ts` first). Inno Setup 6
 * is optional: `nsh package` auto-compiles the installer when it is
 * installed, otherwise the `ISCC.exe` fallback compiles it.
 *
 * Run standalone: `pnpm run tsx -- scripts/package-windows.ts [--arch x64|arm64] [--out-dir DIR] [--nsh-out DIR] [--entry ENTRY] [--iscc PATH] [--keep-nsh-out]`
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { writeSha256sums, zipEntryNames } from "./build-release.js";
import { forEachFlag } from "./cli-args.js";
import { defaultGitRunner, type GitRunner } from "./generate.js";

/** Default output directory (parser default and `packageWindows` fallback). */
export const DEFAULT_OUT_DIR = "release";
/** Default `nsh package -o` directory (parser default and fallback). */
export const DEFAULT_NSH_OUT = ".nsh/out";
/** File name of the Inno Setup 6 compiler, as probed on PATH / by default. */
export const ISCC_EXE = "ISCC.exe";
/** Inno Setup 6 release pinned for the install hint (see PLAN decisions). */
export const INNO_SETUP_VERSION = "6.7.3";
/** winget package id for Inno Setup 6. */
export const INNO_SETUP_WINGET_ID = "JRSoftware.InnoSetup";
/** `minor` (and `major`) are packed at this stride in combinatorial builds. */
const BUILD_MAJOR_MINOR_STRIDE = 100;
/** Patch (commit count) must stay below this to fit the build number. */
const MAX_PATCH_EXCLUSIVE = 10_000;

/* ------------------------------------------------------------------ */
/* Argument / platform helpers                                         */
/* ------------------------------------------------------------------ */

/** Architectures accepted by the Windows packaging step. */
export type PackageWindowsArch = "x64" | "arm64";

export function isPackageWindowsArch(value: string): value is PackageWindowsArch {
  return value === "x64" || value === "arm64";
}

export function defaultPackageWindowsArch(): PackageWindowsArch {
  if (process.arch === "x64" || process.arch === "arm64") {
    return process.arch;
  }
  throw new Error(`unsupported host architecture: ${process.arch} (use --arch x64|arm64)`);
}

export interface PackageWindowsArgs {
  arch: PackageWindowsArch;
  outDir: string;
  nshOut: string;
  entry?: string;
  iscc?: string;
  keepNshOut: boolean;
}

export function parsePackageWindowsArgs(argv: readonly string[]): PackageWindowsArgs {
  const parsed: PackageWindowsArgs = {
    arch: defaultPackageWindowsArch(),
    outDir: DEFAULT_OUT_DIR,
    nshOut: DEFAULT_NSH_OUT,
    keepNshOut: false,
  };
  forEachFlag(argv, (flag) => {
    switch (flag.name) {
      case "--arch": {
        const value = flag.takeValue();
        if (!isPackageWindowsArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        parsed.arch = value;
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
      case "--iscc":
        parsed.iscc = flag.takeValue();
        break;
      case "--keep-nsh-out":
        parsed.keepNshOut = true;
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: package-windows [--arch x64|arm64] [--out-dir DIR] [--nsh-out DIR] [--entry ENTRY] [--iscc PATH] [--keep-nsh-out]",
        );
      default:
        throw new Error(`unknown argument: ${flag.raw}`);
    }
  });
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Combinatorial versioning                                            */
/* ------------------------------------------------------------------ */

export interface CombinatorialVersion {
  version: string;
  build: number;
}

/**
 * Derive the effective `--app-version` / `--build` pair from
 * major/minor (from `dist/release.json`) and the commit count (patch).
 * Build packs the components as `((major * 100) + minor) * 10000 + patch`,
 * so the patch must stay below 10000.
 */
export function computeCombinatorialVersion(
  major: number,
  minor: number,
  commitCount: number,
): CombinatorialVersion {
  const components: ReadonlyArray<readonly [string, number]> = [
    ["major", major],
    ["minor", minor],
    ["patch", commitCount],
  ];
  for (const [label, value] of components) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${label} must be a non-negative integer, got ${value}`);
    }
  }
  if (commitCount >= MAX_PATCH_EXCLUSIVE) {
    throw new Error(
      `patch (commit count) ${commitCount} >= ${MAX_PATCH_EXCLUSIVE} does not fit the combinatorial build number; ` +
        "split the history or rebase the version scheme",
    );
  }
  return {
    version: `${major}.${minor}.${commitCount}`,
    build: ((major * BUILD_MAJOR_MINOR_STRIDE) + minor) * MAX_PATCH_EXCLUSIVE + commitCount,
  };
}

/** Split a `major.minor.patch` version string into its major/minor parts. */
export function parseReleaseVersion(version: string): { major: number; minor: number } {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(version.trim());
  if (match === null) {
    throw new Error(
      `dist/release.json version ${JSON.stringify(version)} is not of the form major.minor.patch`,
    );
  }
  return { major: Number.parseInt(match[1] as string, 10), minor: Number.parseInt(match[2] as string, 10) };
}

/**
 * Read and JSON-parse `path`, which must contain an object. `label` is the
 * display name used in errors; `notFoundHint` is appended to the
 * read-failure message (e.g. the prerequisite command).
 */
async function readJsonObject(
  path: string,
  label: string,
  notFoundHint: string,
): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new Error(
      `${label} not found${notFoundHint}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must contain a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/** Non-empty string field of a JSON object read by {@link readJsonObject}. */
function requireStringField(object: Record<string, unknown>, path: string, field: string): string {
  const value = object[field];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${path} has no non-empty "${field}" string`);
  }
  return value;
}

async function readMajorMinor(rootDir: string): Promise<{ major: number; minor: number }> {
  const path = join(rootDir, "dist", "release.json");
  const releaseJson = await readJsonObject(path, "dist/release.json", " (run scripts/generate.ts first)");
  return parseReleaseVersion(requireStringField(releaseJson, "dist/release.json", "version"));
}

async function readAppName(rootDir: string): Promise<string> {
  const path = join(rootDir, "nsh.json");
  const nshJson = await readJsonObject(path, "nsh.json", " at the repository root");
  return requireStringField(nshJson, "nsh.json", "name");
}

/**
 * Derive the full combinatorial version: major/minor from
 * `dist/release.json`, patch from `git rev-list --count HEAD` via `gitRun`.
 */
async function derivePackageVersion(
  rootDir: string,
  gitRun: GitRunner,
): Promise<{ major: number; minor: number; patch: number; version: string; build: number }> {
  const { major, minor } = await readMajorMinor(rootDir);
  const countText = gitRun(["rev-list", "--count", "HEAD"]).trim();
  if (!/^\d+$/.test(countText)) {
    throw new Error(`git rev-list --count HEAD returned a non-numeric commit count: ${JSON.stringify(countText)}`);
  }
  const patch = Number.parseInt(countText, 10);
  const { version, build } = computeCombinatorialVersion(major, minor, patch);
  return { major, minor, patch, version, build };
}

/* ------------------------------------------------------------------ */
/* Zip / .iss validation                                               */
/* ------------------------------------------------------------------ */

/** Entries the generated `<Name>.zip` must contain. */
export function expectedZipEntries(appName: string): string[] {
  return [`${appName}.exe`, "nsh/bundle.nshc", "nsh/app.json"];
}

/**
 * Throw unless `entryNames` contains every entry of `expectedZipEntries`.
 * Real `nsh package` 0.10.1 nests the payload under a top-level
 * `<Name>/` folder in the zip; a single leading `<Name>/` prefix is
 * stripped before checking so both layouts validate.
 */
export function validateZipEntries(entryNames: readonly string[], appName: string): void {
  const prefix = `${appName}/`;
  const normalized = entryNames.map((entry) => (entry.startsWith(prefix) ? entry.slice(prefix.length) : entry));
  const missing = expectedZipEntries(appName).filter((entry) => !normalized.includes(entry));
  if (missing.length > 0) {
    throw new Error(
      `packaged zip is missing required entries: ${missing.join(", ")} ` +
        `(found: ${entryNames.join(", ") || "none"})`,
    );
  }
}

/**
 * Validate the generated `.iss` against `--arch`: `x64` requires
 * `ArchitecturesAllowed` to include `x64compatible`, `arm64` requires
 * `arm64`. A missing entry or a mismatch is a hard error — never ship
 * a wrong-arch installer.
 */
export function validateIssArch(issText: string, arch: PackageWindowsArch): void {
  const match = /^ArchitecturesAllowed\s*=\s*(\S.*)$/im.exec(issText);
  if (match === null) {
    throw new Error(
      `.iss has no ArchitecturesAllowed entry; cannot verify the installer arch for --arch ${arch}`,
    );
  }
  const tokens = (match[1] as string).trim().split(/\s+/);
  const required = arch === "x64" ? "x64compatible" : "arm64";
  if (!tokens.includes(required)) {
    throw new Error(
      `.iss ArchitecturesAllowed=${tokens.join(" ")} does not allow ${arch} ` +
        `(requires ${required}); refusing to ship a wrong-arch installer`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* ISCC.exe discovery                                                  */
/* ------------------------------------------------------------------ */

export interface IsccProbes {
  /** Environment snapshot; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** PATH probe: resolve an executable name, or undefined when absent. */
  which?: (name: string) => string | undefined;
  /** Existence probe for explicit paths; defaults to `fs.existsSync`. */
  exists?: (path: string) => boolean;
  /** `%LOCALAPPDATA%` override (defaults to `env.LOCALAPPDATA`). */
  localAppData?: string;
}

function defaultWhich(name: string): string | undefined {
  const finder = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(finder, [name], { encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) return undefined;
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
}

/**
 * Locate `ISCC.exe` (Inno Setup 6 compiler), in order:
 * 1. the `ISCC` environment variable,
 * 2. `PATH` via `where`/`which`,
 * 3. `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe` (last resort).
 * Explicit-path candidates (1 and 3) must pass the existence probe;
 * the `which` result is trusted. Returns undefined when not found.
 */
export function findIscc(probes: IsccProbes = {}): string | undefined {
  const env = probes.env ?? process.env;
  const exists = probes.exists ?? existsSync;
  const which = probes.which ?? defaultWhich;

  const fromEnv = env["ISCC"];
  if (fromEnv !== undefined && fromEnv !== "" && exists(fromEnv)) {
    return fromEnv;
  }
  const fromPath = which(ISCC_EXE);
  if (fromPath !== undefined && fromPath !== "") {
    return fromPath;
  }
  const localAppData = probes.localAppData ?? env["LOCALAPPDATA"];
  if (localAppData !== undefined && localAppData !== "") {
    const candidate = join(localAppData, "Programs", "Inno Setup 6", ISCC_EXE);
    if (exists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const ISCC_INSTALL_HINT =
  `winget install --exact --id ${INNO_SETUP_WINGET_ID} --version ${INNO_SETUP_VERSION}`;

/** `IsccProbes` for {@link findIscc} assembled from a `PackageWindowsDeps`. */
function isccProbesFromDeps(deps: PackageWindowsDeps): IsccProbes {
  return {
    ...(deps.which !== undefined ? { which: deps.which } : {}),
    ...(deps.exists !== undefined ? { exists: deps.exists } : {}),
    ...(deps.env !== undefined ? { env: deps.env } : {}),
  };
}

/**
 * Resolve the ISCC.exe to compile the installer with: an explicit
 * `--iscc` path (must exist), or `findIscc` over the injected probes.
 * Throws with the pinned Inno Setup 6 install hint when absent.
 */
function resolveIsccPath(iscc: string | undefined, deps: PackageWindowsDeps): string {
  if (iscc !== undefined) {
    if (!(deps.exists ?? existsSync)(iscc)) {
      throw new Error(
        `${ISCC_EXE} not found at --iscc path ${JSON.stringify(iscc)}; ` +
          `install Inno Setup 6 with: ${ISCC_INSTALL_HINT}`,
      );
    }
    return iscc;
  }
  const found = findIscc(isccProbesFromDeps(deps));
  if (found === undefined) {
    throw new Error(
      `${ISCC_EXE} not found (checked $ISCC, PATH, and %LOCALAPPDATA%\\Programs\\Inno Setup 6); ` +
        `install Inno Setup 6 with: ${ISCC_INSTALL_HINT}`,
    );
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* Injectable command runner                                           */
/* ------------------------------------------------------------------ */

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Spawn one command synchronously; tests inject fakes instead. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: { cwd?: string },
) => CommandResult;

export function defaultCommandRunner(
  command: string,
  args: readonly string[],
  options: { cwd?: string } = {},
): CommandResult {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

function runChecked(run: CommandRunner, command: string, args: readonly string[], cwd: string): void {
  const result = run(command, args, { cwd });
  if (result.error !== undefined) {
    throw new Error(`failed to run ${command} ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited ${result.status ?? "unknown"}: ${result.stderr.trim()}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* Packaging                                                           */
/* ------------------------------------------------------------------ */

export interface PackageWindowsOptions {
  rootDir: string;
  arch?: PackageWindowsArch;
  outDir?: string;
  nshOut?: string;
  entry?: string;
  iscc?: string;
  keepNshOut?: boolean;
}

export interface PackageWindowsDeps {
  run?: CommandRunner;
  gitRun?: GitRunner;
  which?: (name: string) => string | undefined;
  exists?: (path: string) => boolean;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: string;
}

export interface PackageWindowsResult {
  version: string;
  build: number;
  major: number;
  minor: number;
  patch: number;
  arch: PackageWindowsArch;
  appName: string;
  zipPath: string;
  setupPath: string;
  sha256sumsPath: string;
  nshOutDir: string;
  entryNames: string[];
  /** "nsh" when `nsh package` compiled the installer, "iscc" via the fallback. */
  installerSource: "nsh" | "iscc";
}

async function pathExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** The three artifacts `nsh package` is expected to write into `nshOutDir`. */
interface GeneratedArtifacts {
  zip: string;
  iss: string;
  setup: string;
}

function generatedArtifactPaths(nshOutDir: string, appName: string): GeneratedArtifacts {
  return {
    zip: join(nshOutDir, `${appName}.zip`),
    iss: join(nshOutDir, `${appName}.iss`),
    setup: join(nshOutDir, `${appName}-setup.exe`),
  };
}

/** Canonical `release/` names for one version/arch pair. */
function canonicalArtifactPaths(outDir: string, version: string, arch: PackageWindowsArch): {
  zipPath: string;
  setupPath: string;
} {
  const base = `syncdoodad-${version}-windows-${arch}`;
  return { zipPath: join(outDir, `${base}.zip`), setupPath: join(outDir, `${base}-setup.exe`) };
}

/**
 * Fail unless `nsh package` produced the zip and .iss, then validate the
 * zip's entry list and the .iss arch. Returns the zip entry names.
 */
async function validateGeneratedArtifacts(
  artifacts: GeneratedArtifacts,
  appName: string,
  arch: PackageWindowsArch,
): Promise<string[]> {
  for (const path of [artifacts.zip, artifacts.iss]) {
    if (!(await pathExists(path))) throw new Error(`nsh package did not produce ${path}`);
  }
  const entryNames = zipEntryNames(await readFile(artifacts.zip));
  validateZipEntries(entryNames, appName);
  validateIssArch(await readFile(artifacts.iss, "utf8"), arch);
  return entryNames;
}

/**
 * Obtain the installer: reuse the one `nsh package` already compiled, or
 * compile the generated `.iss` with ISCC.exe in the nsh-out directory
 * (ISCC writes `<Name>-setup.exe` next to the .iss by default).
 */
async function ensureInstaller(
  artifacts: GeneratedArtifacts,
  nshOutDir: string,
  options: PackageWindowsOptions,
  deps: PackageWindowsDeps,
): Promise<"nsh" | "iscc"> {
  const run = deps.run ?? defaultCommandRunner;
  if (await pathExists(artifacts.setup)) return "nsh";
  runChecked(run, resolveIsccPath(options.iscc, deps), [artifacts.iss], nshOutDir);
  if (!(await pathExists(artifacts.setup))) {
    throw new Error(`${ISCC_EXE} did not produce ${artifacts.setup}`);
  }
  return "iscc";
}

/**
 * Remove previous canonical zip/installer artifacts for `arch` from
 * `outDir`. `writeSha256sums` merges into any existing `SHA256SUMS` and
 * keeps entries whose files still exist, so without this a stale zip
 * from an earlier local run (e.g. `syncdoodad-0.1.0-windows-x64.zip`)
 * would survive into the new `SHA256SUMS`. Other-arch artifacts are
 * left alone so building both arches locally keeps both sets.
 */
async function cleanStaleWindowsArtifacts(outDir: string, arch: PackageWindowsArch): Promise<void> {
  const zipPattern = new RegExp(`^syncdoodad-.+-windows-${arch}\\.zip$`);
  const setupPattern = new RegExp(`^syncdoodad-.+-windows-${arch}-setup\\.exe$`);
  for (const name of await readdir(outDir)) {
    if (zipPattern.test(name) || setupPattern.test(name)) {
      await rm(join(outDir, name), { force: true });
    }
  }
}

/** Copy the generated zip + installer to their canonical names and checksum both. */
async function publishArtifacts(
  artifacts: GeneratedArtifacts,
  outDir: string,
  version: string,
  arch: PackageWindowsArch,
): Promise<{ zipPath: string; setupPath: string; sha256sumsPath: string }> {
  await cleanStaleWindowsArtifacts(outDir, arch);
  const { zipPath, setupPath } = canonicalArtifactPaths(outDir, version, arch);
  await cp(artifacts.zip, zipPath);
  await cp(artifacts.setup, setupPath);
  return { zipPath, setupPath, sha256sumsPath: await writeSha256sums(outDir, [zipPath, setupPath]) };
}

/**
 * Run `nsh package --target windows` and produce the canonical
 * `release/syncdoodad-<version>-windows-<arch>.zip` and
 * `...-setup.exe`, updating `release/SHA256SUMS` for both. Throws on
 * any failure (missing inputs, bad zip/.iss arch, missing ISCC.exe).
 */
export async function packageWindows(
  options: PackageWindowsOptions,
  deps: PackageWindowsDeps = {},
): Promise<PackageWindowsResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") {
    throw new Error(
      `package-windows.ts is Windows-only (host platform: ${platform}); run it on Windows`,
    );
  }
  const run = deps.run ?? defaultCommandRunner;
  const gitRun = deps.gitRun ?? defaultGitRunner;
  const arch = options.arch ?? defaultPackageWindowsArch();
  const rootDir = resolve(options.rootDir);
  const outDir = resolve(rootDir, options.outDir ?? DEFAULT_OUT_DIR);
  const nshOutDir = resolve(rootDir, options.nshOut ?? DEFAULT_NSH_OUT);

  const { major, minor, patch, version, build } = await derivePackageVersion(rootDir, gitRun);
  const appName = await readAppName(rootDir);

  // Start from a clean nsh-out so stale artifacts from a previous run
  // can never mask a failure or be picked up as fresh output.
  await rm(nshOutDir, { recursive: true, force: true });
  await mkdir(nshOutDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  runChecked(
    run,
    "nsh",
    [
      "package",
      "--target",
      "windows",
      "-o",
      nshOutDir,
      "--app-version",
      version,
      "--build",
      String(build),
      ...(options.entry !== undefined ? [options.entry] : []),
    ],
    rootDir,
  );

  const artifacts = generatedArtifactPaths(nshOutDir, appName);
  const entryNames = await validateGeneratedArtifacts(artifacts, appName, arch);
  const installerSource = await ensureInstaller(artifacts, nshOutDir, options, deps);
  const { zipPath, setupPath, sha256sumsPath } = await publishArtifacts(artifacts, outDir, version, arch);

  if (options.keepNshOut !== true) {
    await rm(nshOutDir, { recursive: true, force: true });
  }
  return {
    version,
    build,
    major,
    minor,
    patch,
    arch,
    appName,
    zipPath,
    setupPath,
    sha256sumsPath,
    nshOutDir,
    entryNames,
    installerSource,
  };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function main(): Promise<number> {
  try {
    const args = parsePackageWindowsArgs(process.argv.slice(2));
    const result = await packageWindows({
      rootDir: repoRoot(),
      arch: args.arch,
      outDir: args.outDir,
      nshOut: args.nshOut,
      ...(args.entry !== undefined ? { entry: args.entry } : {}),
      ...(args.iscc !== undefined ? { iscc: args.iscc } : {}),
      keepNshOut: args.keepNshOut,
    });
    process.stdout.write(
      `zip: ${result.zipPath}\nsetup: ${result.setupPath}\nSHA256SUMS: ${result.sha256sumsPath}\n` +
        `version: ${result.version} build: ${result.build} arch: ${result.arch} ` +
        `installer: ${result.installerSource}\n`,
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
