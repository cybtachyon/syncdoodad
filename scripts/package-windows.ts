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
import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { writeSha256sums, zipEntryNames } from "./build-release.js";
import { defaultGitRunner, type GitRunner } from "./generate.js";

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
    outDir: "release",
    nshOut: ".nsh/out",
    keepNshOut: false,
  };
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
      case "--arch": {
        const value = takeValue();
        if (!isPackageWindowsArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        parsed.arch = value;
        break;
      }
      case "--out-dir":
        parsed.outDir = takeValue();
        break;
      case "--nsh-out":
        parsed.nshOut = takeValue();
        break;
      case "--entry":
        parsed.entry = takeValue();
        break;
      case "--iscc":
        parsed.iscc = takeValue();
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
        throw new Error(`unknown argument: ${token}`);
    }
  }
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
  if (commitCount >= 10000) {
    throw new Error(
      `patch (commit count) ${commitCount} >= 10000 does not fit the combinatorial build number; ` +
        "split the history or rebase the version scheme",
    );
  }
  return {
    version: `${major}.${minor}.${commitCount}`,
    build: ((major * 100) + minor) * 10000 + commitCount,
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

async function readMajorMinor(rootDir: string): Promise<{ major: number; minor: number }> {
  const releaseJsonPath = join(rootDir, "dist", "release.json");
  let text: string;
  try {
    text = await readFile(releaseJsonPath, "utf8");
  } catch (error) {
    throw new Error(
      `dist/release.json not found (run scripts/generate.ts first): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`dist/release.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("dist/release.json must contain a JSON object");
  }
  const version = (parsed as Record<string, unknown>)["version"];
  if (typeof version !== "string" || version === "") {
    throw new Error('dist/release.json has no non-empty "version" string');
  }
  return parseReleaseVersion(version);
}

async function readAppName(rootDir: string): Promise<string> {
  const nshJsonPath = join(rootDir, "nsh.json");
  let text: string;
  try {
    text = await readFile(nshJsonPath, "utf8");
  } catch (error) {
    throw new Error(
      `nsh.json not found at the repository root: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`nsh.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("nsh.json must contain a JSON object");
  }
  const name = (parsed as Record<string, unknown>)["name"];
  if (typeof name !== "string" || name === "") {
    throw new Error('nsh.json has no non-empty "name" string');
  }
  return name;
}

/* ------------------------------------------------------------------ */
/* Zip / .iss validation                                               */
/* ------------------------------------------------------------------ */

/** Entries the generated `<Name>.zip` must contain. */
export function expectedZipEntries(appName: string): string[] {
  return [`${appName}.exe`, "nsh/bundle.nshc", "nsh/app.json"];
}

/** Throw unless `entryNames` contains every entry of `expectedZipEntries`. */
export function validateZipEntries(entryNames: readonly string[], appName: string): void {
  const missing = expectedZipEntries(appName).filter((entry) => !entryNames.includes(entry));
  if (missing.length > 0) {
    throw new Error(
      `packaged zip is missing required entries: ${missing.join(", ")} ` +
        `(found: ${entryNames.join(", ") || "none"})`,
    );
  }
}

/** Read a packaged zip and validate its entry list against `appName`. */
export async function validatePackagedZip(zipPath: string, appName: string): Promise<string[]> {
  const entryNames = zipEntryNames(await readFile(zipPath));
  validateZipEntries(entryNames, appName);
  return entryNames;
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
  const fromPath = which("ISCC.exe");
  if (fromPath !== undefined && fromPath !== "") {
    return fromPath;
  }
  const localAppData = probes.localAppData ?? env["LOCALAPPDATA"];
  if (localAppData !== undefined && localAppData !== "") {
    const candidate = join(localAppData, "Programs", "Inno Setup 6", "ISCC.exe");
    if (exists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const ISCC_INSTALL_HINT =
  "winget install --exact --id JRSoftware.InnoSetup --version 6.7.3";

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
  const outDir = resolve(rootDir, options.outDir ?? "release");
  const nshOutDir = resolve(rootDir, options.nshOut ?? ".nsh/out");

  const { major, minor } = await readMajorMinor(rootDir);
  const countText = gitRun(["rev-list", "--count", "HEAD"]).trim();
  if (!/^\d+$/.test(countText)) {
    throw new Error(`git rev-list --count HEAD returned a non-numeric commit count: ${JSON.stringify(countText)}`);
  }
  const patch = Number.parseInt(countText, 10);
  const { version, build } = computeCombinatorialVersion(major, minor, patch);
  const appName = await readAppName(rootDir);

  // Start from a clean nsh-out so stale artifacts from a previous run
  // can never mask a failure or be picked up as fresh output.
  await rm(nshOutDir, { recursive: true, force: true });
  await mkdir(nshOutDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  const packageArgs: string[] = [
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
  ];
  runChecked(run, "nsh", packageArgs, rootDir);

  const generatedZip = join(nshOutDir, `${appName}.zip`);
  const generatedIss = join(nshOutDir, `${appName}.iss`);
  const generatedSetup = join(nshOutDir, `${appName}-setup.exe`);
  if (!(await pathExists(generatedZip))) {
    throw new Error(`nsh package did not produce ${generatedZip}`);
  }
  if (!(await pathExists(generatedIss))) {
    throw new Error(`nsh package did not produce ${generatedIss}`);
  }
  const entryNames = await validatePackagedZip(generatedZip, appName);
  validateIssArch(await readFile(generatedIss, "utf8"), arch);

  let installerSource: "nsh" | "iscc";
  if (await pathExists(generatedSetup)) {
    // Inno Setup 6 was found by `nsh package`; use its installer as-is.
    installerSource = "nsh";
  } else {
    installerSource = "iscc";
    const exists = deps.exists ?? existsSync;
    let isccPath: string | undefined;
    if (options.iscc !== undefined) {
      if (!exists(options.iscc)) {
        throw new Error(
          `ISCC.exe not found at --iscc path ${JSON.stringify(options.iscc)}; ` +
            `install Inno Setup 6 with: ${ISCC_INSTALL_HINT}`,
        );
      }
      isccPath = options.iscc;
    } else {
      isccPath = findIscc({
        ...(deps.which !== undefined ? { which: deps.which } : {}),
        ...(deps.exists !== undefined ? { exists: deps.exists } : {}),
        ...(deps.env !== undefined ? { env: deps.env } : {}),
      });
    }
    if (isccPath === undefined) {
      throw new Error(
        `ISCC.exe not found (checked $ISCC, PATH, and %LOCALAPPDATA%\\Programs\\Inno Setup 6); ` +
          `install Inno Setup 6 with: ${ISCC_INSTALL_HINT}`,
      );
    }
    // Compile in the nsh-out directory: ISCC writes <Name>-setup.exe
    // next to the .iss by default.
    runChecked(run, isccPath, [generatedIss], nshOutDir);
    if (!(await pathExists(generatedSetup))) {
      throw new Error(`ISCC.exe did not produce ${generatedSetup}`);
    }
  }

  const zipPath = join(outDir, `syncdoodad-${version}-windows-${arch}.zip`);
  const setupPath = join(outDir, `syncdoodad-${version}-windows-${arch}-setup.exe`);
  await cp(generatedZip, zipPath);
  await cp(generatedSetup, setupPath);
  const sha256sumsPath = await writeSha256sums(outDir, [zipPath, setupPath]);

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
