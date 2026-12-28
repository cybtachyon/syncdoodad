/**
 * Package the NSH macOS release with the Rust `nsh` CLI:
 *
 *   nsh package --target macos -o <nsh-out> --arch <arm64|x86_64|universal>
 *     --app-version <v> --build <n> [--sign <identity|->] [<entry>]
 *
 * run from the repo root (entry defaults from `nsh.json` `"entry"`;
 * a positional entry override is forwarded at the end, as in the
 * Windows/Linux packagers). Produces, under `release/`:
 *
 * - `syncdoodad-<version>-macos-<arch>.zip` — the `<Name>.app` bundle
 *   archived with `ditto -c -k --keepParent <Name>.app` (the only
 *   archive NSH 0.10.1 emits for macOS; there is no dmg/zip format).
 *   `ditto` preserves signatures and extended attributes, so a
 *   PowerShell/Node zip must never be used for this. Zip only: no
 *   `.tar.gz` updater archive.
 * - `release/SHA256SUMS`, written over the published zip via the
 *   shared `writeSha256sums` helper from `build-release.ts`.
 *
 * The `.app` is validated before anything is published: it must
 * contain `Contents/Info.plist`, `Contents/MacOS/<Name>`,
 * `Contents/Resources/nsh/bundle.nshc` and
 * `Contents/Resources/nsh/app.json` (plus `Contents/Resources/AppIcon.icns`
 * when `nsh.json` names an `icon`), and `Info.plist` must report
 * `CFBundleIdentifier` == `nsh.json` `id`, `CFBundleShortVersionString`
 * == the derived version and `CFBundleVersion` == the derived build.
 * Any mismatch is a hard error — never ship a wrong-arch or
 * wrong-version bundle.
 *
 * **Combinatorial versioning** (no `--version`/`--build` flags — the
 * version is always derived): major/minor come from `dist/release.json`
 * (written by `scripts/generate.ts` from `package.json`); the patch is
 * the commit count from `git rev-list --count HEAD`. Effective
 * `--app-version` is `major.minor.<patch>` and `--build` is
 * `((major * 100) + minor) * 10000 + patch` (patch must be < 10000).
 * Derivation lives in `scripts/versioning.ts`.
 *
 * **Signing is unsigned by default.** `--sign` is a passthrough only:
 * `--sign -` builds an ad-hoc signature, and a Developer ID identity
 * adds Hardened Runtime + timestamp. This script never invents an
 * identity and never reads secrets. Signing, notarisation and the
 * Mac App Store / `--format pkg` installer are maintainer steps on a
 * Mac with credentials — not done by this script or by CI. Unsigned
 * builds trigger a Gatekeeper warning on other Macs until then.
 *
 * Prerequisites: macOS 14.0+ host, Xcode Command Line Tools
 * (`sips`/`codesign`/`ditto`), `nsh` CLI 0.10.1 on PATH, git, and
 * `dist/release.json` (run `scripts/generate.ts` first). A TSX app
 * needs no Rust toolchain. The local default `--arch` is the host
 * architecture; CI uses `--arch universal`, which requires a fat
 * (arm64 + x86_64) `runtime/macos/nsh-macos-app` runner — CI makes it
 * universal with the `Make NSH macOS runner universal` lipo step in
 * `release.yml`, since `setup-nsh` installs only the host-arch one.
 *
 * Run standalone: `pnpm run tsx -- scripts/package-macos.ts [--arch arm64|x86_64|universal] [--out-dir DIR] [--nsh-out DIR] [--entry ENTRY] [--sign IDENTITY] [--keep-nsh-out]`
 */
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { writeSha256sums } from "./build-release.js";
import { forEachFlag } from "./cli-args.js";
import { defaultCommandRunner, runChecked, type CommandRunner } from "./command-runner.js";
import { defaultGitRunner } from "./generate.js";
import { collectRelativeFiles } from "./relative-files.js";
import {
  derivePackageVersion,
  hasIconField,
  readAppIdentity,
  readJsonObject,
  type GitRunner,
} from "./versioning.js";

export type { CommandResult, CommandRunner } from "./command-runner.js";
export { defaultCommandRunner } from "./command-runner.js";

/** Default output directory (parser default and `packageMacos` fallback). */
export const DEFAULT_OUT_DIR = "release";
/** Default `nsh package -o` directory (parser default and fallback). */
export const DEFAULT_NSH_OUT = ".nsh/out";

/* ------------------------------------------------------------------ */
/* Argument / platform helpers                                         */
/* ------------------------------------------------------------------ */

/** Architectures accepted by the macOS packaging step. */
export type PackageMacosArch = "arm64" | "x86_64" | "universal";

export function isPackageMacosArch(value: string): value is PackageMacosArch {
  return value === "arm64" || value === "x86_64" || value === "universal";
}

/**
 * Host-native default arch: `arm64` on Apple silicon, `x86_64` on
 * Intel. `universal` is never the local default (CI passes it
 * explicitly); an unmapped host arch is a hard error unless `--arch`
 * was given.
 */
export function defaultPackageMacosArch(): PackageMacosArch {
  if (process.arch === "arm64") return "arm64";
  if (process.arch === "x64") return "x86_64";
  throw new Error(`unsupported host architecture: ${process.arch} (use --arch arm64|x86_64|universal)`);
}

export interface PackageMacosArgs {
  arch: PackageMacosArch;
  outDir: string;
  nshOut: string;
  entry?: string;
  /** Signing identity passthrough; `"-"` for an ad-hoc signature. Absent = unsigned. */
  sign?: string;
  keepNshOut: boolean;
}

export function parsePackageMacosArgs(argv: readonly string[]): PackageMacosArgs {
  let archGiven = false;
  const parsed: PackageMacosArgs = {
    arch: "arm64",
    outDir: DEFAULT_OUT_DIR,
    nshOut: DEFAULT_NSH_OUT,
    keepNshOut: false,
  };
  forEachFlag(argv, (flag) => {
    switch (flag.name) {
      case "--arch": {
        const value = flag.takeValue();
        if (!isPackageMacosArch(value)) throw new Error(`invalid --arch ${JSON.stringify(value)}`);
        archGiven = true;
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
      case "--sign":
        parsed.sign = flag.takeValue();
        break;
      case "--keep-nsh-out":
        parsed.keepNshOut = true;
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: package-macos [--arch arm64|x86_64|universal] [--out-dir DIR] [--nsh-out DIR] " +
            "[--entry ENTRY] [--sign IDENTITY] [--keep-nsh-out]",
        );
      default:
        throw new Error(`unknown argument: ${flag.raw}`);
    }
  });
  // Resolve the host default only when --arch was not given, so an
  // explicit --arch still works on a host whose process.arch is unmapped.
  if (!archGiven) parsed.arch = defaultPackageMacosArch();
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Naming                                                              */
/* ------------------------------------------------------------------ */

/** Canonical `release/` file name for one version/arch pair. */
export function macosArtifactFileName(version: string, arch: PackageMacosArch): string {
  return `syncdoodad-${version}-macos-${arch}.zip`;
}

/** Canonical `release/` path for one version/arch pair. */
export function macosArtifactPath(outDir: string, version: string, arch: PackageMacosArch): string {
  return join(outDir, macosArtifactFileName(version, arch));
}

/* ------------------------------------------------------------------ */
/* Stale cleanup                                                       */
/* ------------------------------------------------------------------ */

/**
 * Remove previous artifacts for `arch` from `outDir` so
 * `writeSha256sums` (which merges into an existing `SHA256SUMS`)
 * cannot retain a stale version. Other-arch artifacts stay.
 */
export async function cleanStaleMacosArtifacts(outDir: string, arch: PackageMacosArch): Promise<void> {
  const pattern = new RegExp(`^syncdoodad-.+-macos-${arch}\\.zip$`);
  let names: string[];
  try {
    names = await readdir(outDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (pattern.test(name)) {
      await rm(join(outDir, name), { force: true });
    }
  }
}

/* ------------------------------------------------------------------ */
/* .app / Info.plist validation                                        */
/* ------------------------------------------------------------------ */

/**
 * Entries the generated `<Name>.app` must contain, as paths relative
 * to the `nsh package -o` dir (the directory scanned by validation).
 * `AppIcon.icns` is required only when `nsh.json` names an `icon`.
 */
export function expectedAppEntries(appName: string, hasIcon: boolean): string[] {
  return [
    `${appName}.app/Contents/Info.plist`,
    `${appName}.app/Contents/MacOS/${appName}`,
    `${appName}.app/Contents/Resources/nsh/bundle.nshc`,
    `${appName}.app/Contents/Resources/nsh/app.json`,
    ...(hasIcon ? [`${appName}.app/Contents/Resources/AppIcon.icns`] : []),
  ];
}

/**
 * Throw unless `entries` (file paths relative to the `-o` dir, as
 * collected by walking it — so every entry is a file) contains the
 * required `.app` payload. This also sanity-checks the executable:
 * it is present only if it is a regular file.
 */
export function validateAppEntries(entries: readonly string[], appName: string, hasIcon: boolean): void {
  const present = new Set(entries.map((entry) => entry.split(sep).join("/")));
  const missing = expectedAppEntries(appName, hasIcon).filter((entry) => !present.has(entry));
  if (missing.length > 0) {
    throw new Error(
      `macOS app bundle is missing required entries: ${missing.join(", ")} ` +
        `(found: ${entries.join(", ") || "none"})`,
    );
  }
}

/**
 * Extract `<key>…</key>` / `<string|integer>…</string|integer>` pairs
 * from an `Info.plist` XML document into a plain map. Only the scalar
 * value forms the packager checks are handled; other value types
 * (arrays, dicts, booleans) are ignored.
 */
export function parseInfoPlist(xmlText: string): Record<string, string> {
  const values: Record<string, string> = {};
  const pattern = /<key>([^<]+)<\/key>\s*<(string|integer)>([^<]*)<\/\2>/g;
  for (const match of xmlText.matchAll(pattern)) {
    values[match[1] as string] = match[3] as string;
  }
  return values;
}

export interface InfoPlistExpectation {
  appId: string;
  version: string;
  build: number;
}

/**
 * Throw unless the `Info.plist` XML reports `CFBundleIdentifier`
 * == `appId`, `CFBundleShortVersionString` == `version` and
 * `CFBundleVersion` == `build`. A missing or mismatched key is a hard
 * error — never ship a wrong-version bundle.
 */
export function validateInfoPlist(xmlText: string, expected: InfoPlistExpectation): void {
  const plist = parseInfoPlist(xmlText);
  const checks: ReadonlyArray<readonly [string, string]> = [
    ["CFBundleIdentifier", expected.appId],
    ["CFBundleShortVersionString", expected.version],
    ["CFBundleVersion", String(expected.build)],
  ];
  for (const [key, wanted] of checks) {
    const actual = plist[key];
    if (actual === undefined) {
      throw new Error(`Info.plist has no ${key} (expected ${JSON.stringify(wanted)})`);
    }
    if (actual !== wanted) {
      throw new Error(
        `Info.plist ${key} is ${JSON.stringify(actual)}, expected ${JSON.stringify(wanted)}; ` +
          `refusing to ship a wrong-version bundle`,
      );
    }
  }
}

/** Whether `nsh.json` names a top-level `icon` (drives the `AppIcon.icns` check). */
export async function nshJsonHasIcon(rootDir: string): Promise<boolean> {
  const nshJson = await readJsonObject(join(rootDir, "nsh.json"), "nsh.json", " at the repository root");
  return hasIconField(nshJson);
}

/* ------------------------------------------------------------------ */
/* Packaging                                                           */
/* ------------------------------------------------------------------ */

export interface PackageMacosOptions {
  rootDir: string;
  arch?: PackageMacosArch;
  outDir?: string;
  nshOut?: string;
  entry?: string;
  /** Signing identity passthrough; `"-"` for ad-hoc. Absent = unsigned. */
  sign?: string;
  keepNshOut?: boolean;
}

export interface PackageMacosDeps {
  run?: CommandRunner;
  gitRun?: GitRunner;
  platform?: string;
}

export interface PackageMacosResult {
  version: string;
  build: number;
  major: number;
  minor: number;
  patch: number;
  arch: PackageMacosArch;
  appName: string;
  appId: string;
  zipPath: string;
  sha256sumsPath: string;
  nshOutDir: string;
  /** Whether `nsh.json` named an icon (so `AppIcon.icns` was required). */
  hasIcon: boolean;
}

/**
 * Run `nsh package --target macos` into `nshOutDir` (the entry
 * defaults from `nsh.json`; a positional entry override is forwarded
 * last, and `--sign` is forwarded only when given).
 */
function runNshPackage(
  run: CommandRunner,
  options: {
    nshOutDir: string;
    rootDir: string;
    arch: PackageMacosArch;
    version: string;
    build: number;
    sign?: string;
    entry?: string;
  },
): void {
  runChecked(
    run,
    "nsh",
    [
      "package",
      "--target",
      "macos",
      "-o",
      options.nshOutDir,
      "--arch",
      options.arch,
      "--app-version",
      options.version,
      "--build",
      String(options.build),
      ...(options.sign !== undefined ? ["--sign", options.sign] : []),
      ...(options.entry !== undefined ? [options.entry] : []),
    ],
    options.rootDir,
  );
}

/**
 * Validate the `.app` in `nshOutDir` before publishing anything:
 * required entries, then `Info.plist` identity/version/build against
 * the derived values.
 */
async function validateMacosBundle(
  nshOutDir: string,
  appName: string,
  hasIcon: boolean,
  expected: InfoPlistExpectation,
): Promise<void> {
  validateAppEntries(await collectRelativeFiles(nshOutDir), appName, hasIcon);
  validateInfoPlist(
    await readFile(join(nshOutDir, `${appName}.app`, "Contents", "Info.plist"), "utf8"),
    expected,
  );
}

/**
 * Archive the validated `.app` from `nshOutDir` with `ditto` (so the
 * zip contains `<Name>.app` at its root) and write `SHA256SUMS`.
 * Stale same-arch zips are cleaned first so `writeSha256sums` cannot
 * retain an old version.
 */
async function publishMacosZip(
  run: CommandRunner,
  nshOutDir: string,
  outDir: string,
  version: string,
  arch: PackageMacosArch,
  appName: string,
): Promise<{ zipPath: string; sha256sumsPath: string }> {
  await cleanStaleMacosArtifacts(outDir, arch);
  const zipPath = macosArtifactPath(outDir, version, arch);
  runChecked(run, "ditto", ["-c", "-k", "--keepParent", `${appName}.app`, zipPath], nshOutDir);
  return { zipPath, sha256sumsPath: await writeSha256sums(outDir, [zipPath]) };
}

/**
 * Run `nsh package --target macos`, validate the `<Name>.app` bundle,
 * archive it with `ditto`, and publish `release/SHA256SUMS`. Throws on
 * any failure (non-macOS host, missing inputs, missing/mismatched
 * `.app` entries or `Info.plist` values, `nsh`/`ditto` failure).
 * Nothing is published when validation fails.
 */
export async function packageMacos(
  options: PackageMacosOptions,
  deps: PackageMacosDeps = {},
): Promise<PackageMacosResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin") {
    throw new Error(
      `package-macos.ts is macOS-only (host platform: ${platform}); run it on macOS`,
    );
  }
  const run = deps.run ?? defaultCommandRunner;
  const gitRun = deps.gitRun ?? defaultGitRunner;
  const arch = options.arch ?? defaultPackageMacosArch();
  const rootDir = resolve(options.rootDir);
  const outDir = resolve(rootDir, options.outDir ?? DEFAULT_OUT_DIR);
  const nshOutDir = resolve(rootDir, options.nshOut ?? DEFAULT_NSH_OUT);

  const { major, minor, patch, version, build } = await derivePackageVersion(rootDir, gitRun);
  const { name: appName, id: appId, hasIcon } = await readAppIdentity(rootDir);

  // Start from a clean nsh-out so stale artifacts from a previous run
  // can never mask a failure or be picked up as fresh output.
  await rm(nshOutDir, { recursive: true, force: true });
  await mkdir(nshOutDir, { recursive: true });
  await mkdir(outDir, { recursive: true });

  runNshPackage(run, {
    nshOutDir,
    rootDir,
    arch,
    version,
    build,
    ...(options.sign !== undefined ? { sign: options.sign } : {}),
    ...(options.entry !== undefined ? { entry: options.entry } : {}),
  });
  await validateMacosBundle(nshOutDir, appName, hasIcon, { appId, version, build });
  const { zipPath, sha256sumsPath } = await publishMacosZip(run, nshOutDir, outDir, version, arch, appName);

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
    appId,
    zipPath,
    sha256sumsPath,
    nshOutDir,
    hasIcon,
  };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function main(): Promise<number> {
  try {
    const args = parsePackageMacosArgs(process.argv.slice(2));
    const result = await packageMacos({
      rootDir: repoRoot(),
      arch: args.arch,
      outDir: args.outDir,
      nshOut: args.nshOut,
      ...(args.entry !== undefined ? { entry: args.entry } : {}),
      ...(args.sign !== undefined ? { sign: args.sign } : {}),
      keepNshOut: args.keepNshOut,
    });
    process.stdout.write(
      `zip: ${result.zipPath}\nSHA256SUMS: ${result.sha256sumsPath}\n` +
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
