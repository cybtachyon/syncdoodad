/**
 * Generate release metadata for the current build:
 * - `dist/release.json`: `{ version, tag, commit, builtAt, platform,
 *   arch, license: "MPL-2.0" }` — version from `package.json`, tag from
 *   `git describe` (falling back to `v<version>` when git is
 *   unavailable), commit from `git rev-parse HEAD` (falling back to
 *   `"unknown"`).
 * - `dist/RELEASE-NOTES.md`: the CHANGELOG.md section for the version,
 *   falling back to the `Unreleased` section. Fails when neither exists
 *   unless `--allow-no-notes` is given, in which case the file contains
 *   `See CHANGELOG.md`.
 *
 * Run standalone: `pnpm run tsx -- scripts/generate.ts [--version X] [--tag Y] [--allow-no-notes] [--out-dir DIR]`
 */
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface ReleaseInfo {
  version: string;
  tag: string;
  commit: string;
  builtAt: string;
  platform: string;
  arch: string;
  license: "MPL-2.0";
}

/** Run a git command and return trimmed stdout; throws on non-zero exit. */
export type GitRunner = (args: readonly string[]) => string;

export function defaultGitRunner(args: readonly string[]): string {
  const result = spawnSync("git", [...args], { encoding: "utf8" });
  if (result.error !== undefined) {
    throw new Error(`failed to run git ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} exited ${result.status ?? "unknown"}: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

const HEADING_PATTERN = /^##\s+(?:\[([^\]]+)\]|(\S+))(?:\s+.*)?$/;

/** Extract the body of the `## [<heading>]` (or bare `## <heading>`) section, or null. */
export function parseChangelogSection(changelog: string, heading: string): string | null {
  const wanted = heading.trim().toLowerCase();
  const lines = changelog.split(/\r?\n/);
  let inSection = false;
  const body: string[] = [];
  for (const line of lines) {
    const match = HEADING_PATTERN.exec(line);
    if (match !== null) {
      const found = (match[1] ?? match[2] ?? "").trim().toLowerCase();
      if (inSection) {
        return body.join("\n").trim();
      }
      inSection = found === wanted;
      continue;
    }
    if (inSection) {
      body.push(line);
    }
  }
  return inSection ? body.join("\n").trim() : null;
}

/**
 * Release notes for `version`: the version's own CHANGELOG section,
 * falling back to `Unreleased`. Returns null when neither exists.
 */
export function findReleaseNotes(changelog: string, version: string): string | null {
  const own = parseChangelogSection(changelog, version);
  if (own !== null && own !== "") return own;
  const unreleased = parseChangelogSection(changelog, "Unreleased");
  if (unreleased !== null && unreleased !== "") return unreleased;
  return null;
}

export function buildReleaseInfo(input: {
  version: string;
  tag: string;
  commit: string;
  builtAt?: string;
  platform?: string;
  arch?: string;
}): ReleaseInfo {
  if (input.version === "") throw new Error("release version must not be empty");
  return {
    version: input.version,
    tag: input.tag,
    commit: input.commit,
    builtAt: input.builtAt ?? new Date().toISOString(),
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    license: "MPL-2.0",
  };
}

export interface GenerateArgs {
  version?: string;
  tag?: string;
  allowNoNotes: boolean;
  outDir: string;
  changelog: string;
  packagePath: string;
}

export function parseGenerateArgs(argv: readonly string[]): GenerateArgs {
  const parsed: GenerateArgs = {
    allowNoNotes: false,
    outDir: "dist",
    changelog: "CHANGELOG.md",
    packagePath: "package.json",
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
      case "--version":
        parsed.version = takeValue();
        break;
      case "--tag":
        parsed.tag = takeValue();
        break;
      case "--allow-no-notes":
        parsed.allowNoNotes = true;
        break;
      case "--out-dir":
        parsed.outDir = takeValue();
        break;
      case "--changelog":
        parsed.changelog = takeValue();
        break;
      case "--package":
        parsed.packagePath = takeValue();
        break;
      case "--help":
      case "-h":
        throw new Error(
          "usage: generate [--version X] [--tag Y] [--allow-no-notes] [--out-dir DIR] [--changelog FILE] [--package FILE]",
        );
      default:
        throw new Error(`unknown argument: ${token}`);
    }
  }
  return parsed;
}

export interface GenerateOptions {
  /** Repository root containing package.json / CHANGELOG.md. */
  rootDir: string;
  version?: string;
  tag?: string;
  allowNoNotes?: boolean;
  outDir?: string;
  changelogPath?: string;
  packagePath?: string;
  /** Injectable for tests; defaults to the real `git` executable. */
  gitRun?: GitRunner;
  builtAt?: string;
}

export interface GenerateResult {
  releaseInfo: ReleaseInfo;
  releaseJsonPath: string;
  notesPath: string;
  notesFrom: "version" | "unreleased" | "fallback";
}

async function readPackageVersion(path: string): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  const version = (parsed as Record<string, unknown>)["version"];
  if (typeof version !== "string" || version === "") {
    throw new Error(`${path} has no non-empty "version" string`);
  }
  return version;
}

/**
 * Write `dist/release.json` and `dist/RELEASE-NOTES.md` under
 * `outDir` (default `dist/`). Throws when the CHANGELOG has neither a
 * section for the version nor `Unreleased` and `allowNoNotes` is false.
 */
export async function generateRelease(options: GenerateOptions): Promise<GenerateResult> {
  const gitRun = options.gitRun ?? defaultGitRunner;
  const version = options.version ?? (await readPackageVersion(join(options.rootDir, options.packagePath ?? "package.json")));
  let tag = options.tag;
  if (tag === undefined) {
    try {
      tag = gitRun(["describe", "--tags", "--always"]);
      if (tag === "") tag = `v${version}`;
    } catch {
      tag = `v${version}`;
    }
  }
  let commit = "unknown";
  try {
    const resolved = gitRun(["rev-parse", "HEAD"]);
    if (resolved !== "") commit = resolved;
  } catch {
    // Fallback: "unknown". Builds from a source tarball have no git.
  }

  const changelogPath = join(options.rootDir, options.changelogPath ?? "CHANGELOG.md");
  let changelog: string | null = null;
  try {
    changelog = await readFile(changelogPath, "utf8");
  } catch {
    // Missing CHANGELOG.md behaves like "no matching section" below.
  }
  let notes: string | null = null;
  let notesFrom: GenerateResult["notesFrom"] = "fallback";
  if (changelog !== null) {
    const own = parseChangelogSection(changelog, version);
    if (own !== null && own !== "") {
      notes = own;
      notesFrom = "version";
    } else {
      const unreleased = parseChangelogSection(changelog, "Unreleased");
      if (unreleased !== null && unreleased !== "") {
        notes = unreleased;
        notesFrom = "unreleased";
      }
    }
  }
  if (notes === null && options.allowNoNotes !== true) {
    throw new Error(
      `CHANGELOG.md has no section for version ${version} and no Unreleased section; ` +
        "add one or pass --allow-no-notes",
    );
  }
  if (notes === null) notes = "See CHANGELOG.md";

  const releaseInfo = buildReleaseInfo({
    version,
    tag,
    commit,
    ...(options.builtAt !== undefined ? { builtAt: options.builtAt } : {}),
  });
  const outDir = resolve(options.rootDir, options.outDir ?? "dist");
  await mkdir(outDir, { recursive: true });
  const releaseJsonPath = join(outDir, "release.json");
  const notesPath = join(outDir, "RELEASE-NOTES.md");
  await writeFile(releaseJsonPath, `${JSON.stringify(releaseInfo, null, 2)}\n`, "utf8");
  await writeFile(notesPath, `${notes.replace(/\s+$/, "")}\n`, "utf8");
  return { releaseInfo, releaseJsonPath, notesPath, notesFrom };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function main(): Promise<number> {
  try {
    const args = parseGenerateArgs(process.argv.slice(2));
    const result = await generateRelease({
      rootDir: repoRoot(),
      ...(args.version !== undefined ? { version: args.version } : {}),
      ...(args.tag !== undefined ? { tag: args.tag } : {}),
      allowNoNotes: args.allowNoNotes,
      outDir: args.outDir,
      changelogPath: args.changelog,
      packagePath: args.packagePath,
    });
    process.stdout.write(
      `release.json: ${result.releaseJsonPath} (${result.releaseInfo.tag}, ${result.releaseInfo.commit})\n` +
        `RELEASE-NOTES.md: ${result.notesPath} (from ${result.notesFrom} section)\n`,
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
