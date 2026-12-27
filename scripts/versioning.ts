/**
 * Shared combinatorial versioning for the `nsh package` release scripts
 * (`package-windows.ts`, `package-linux.ts`, and `package-macos.ts`).
 *
 * Major/minor come from `dist/release.json` (written by
 * `scripts/generate.ts` from `package.json`); the patch is the commit
 * count from `git rev-list --count HEAD`. The effective `--app-version`
 * is `major.minor.<patch>` and `--build` is
 * `((major * 100) + minor) * 10000 + patch` (patch must be < 10000).
 *
 * Moved verbatim from `package-windows.ts` so both packaging scripts
 * derive versions identically; no behaviour change.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { type GitRunner } from "./generate.js";

export type { GitRunner };

/** `minor` (and `major`) are packed at this stride in combinatorial builds. */
export const BUILD_MAJOR_MINOR_STRIDE = 100;
/** Patch (commit count) must stay below this to fit the build number. */
export const MAX_PATCH_EXCLUSIVE = 10_000;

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
export async function readJsonObject(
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
export function requireStringField(object: Record<string, unknown>, path: string, field: string): string {
  const value = object[field];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${path} has no non-empty "${field}" string`);
  }
  return value;
}

export async function readMajorMinor(rootDir: string): Promise<{ major: number; minor: number }> {
  const path = join(rootDir, "dist", "release.json");
  const releaseJson = await readJsonObject(path, "dist/release.json", " (run scripts/generate.ts first)");
  return parseReleaseVersion(requireStringField(releaseJson, "dist/release.json", "version"));
}

/** Whether a parsed `nsh.json` names a non-empty top-level `icon`. */
export function hasIconField(nshJson: Record<string, unknown>): boolean {
  return typeof nshJson["icon"] === "string" && nshJson["icon"] !== "";
}

/**
 * App `name` + `id` from `nsh.json` (the identity the packagers read),
 * plus whether it names an `icon` — computed from the same single
 * `nsh.json` read so callers never re-read the file for the icon check.
 */
export async function readAppIdentity(rootDir: string): Promise<{
  name: string;
  id: string;
  hasIcon: boolean;
}> {
  const path = join(rootDir, "nsh.json");
  const nshJson = await readJsonObject(path, "nsh.json", " at the repository root");
  return {
    name: requireStringField(nshJson, "nsh.json", "name"),
    id: requireStringField(nshJson, "nsh.json", "id"),
    hasIcon: hasIconField(nshJson),
  };
}

/** App display `name` from `nsh.json` (Windows packaging needs only this). */
export async function readAppName(rootDir: string): Promise<string> {
  const path = join(rootDir, "nsh.json");
  const nshJson = await readJsonObject(path, "nsh.json", " at the repository root");
  return requireStringField(nshJson, "nsh.json", "name");
}

export interface DerivedPackageVersion {
  major: number;
  minor: number;
  patch: number;
  version: string;
  build: number;
}

/**
 * Derive the full combinatorial version: major/minor from
 * `dist/release.json`, patch from `git rev-list --count HEAD` via `gitRun`.
 */
export async function derivePackageVersion(
  rootDir: string,
  gitRun: GitRunner,
): Promise<DerivedPackageVersion> {
  const { major, minor } = await readMajorMinor(rootDir);
  const countText = gitRun(["rev-list", "--count", "HEAD"]).trim();
  if (!/^\d+$/.test(countText)) {
    throw new Error(`git rev-list --count HEAD returned a non-numeric commit count: ${JSON.stringify(countText)}`);
  }
  const patch = Number.parseInt(countText, 10);
  const { version, build } = computeCombinatorialVersion(major, minor, patch);
  return { major, minor, patch, version, build };
}
