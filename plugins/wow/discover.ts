/**
 * WoW install / add-on discovery, derived from what is actually
 * installed — never from a hard-coded add-on list.
 *
 * - {@link discoverInstalls} enumerates flavor directories (manifest
 *   flavor names) that contain a `WTF/` subdirectory.
 * - {@link enumerateAddons} reads the `.toc` file in each
 *   `Interface/AddOns/<dir>` directory
 *   metadata (`## Title`, `## SavedVariables`,
 *   `## SavedVariablesPerCharacter`, `## Interface`,
 *   `## X-Category`, `## X-SyncDoodad-Class`) so the sync set follows
 *   the installed add-ons.
 * - {@link findSavedVariables} walks every `.lua` file under
 *   `WTF/Account/<acct>/.../SavedVariables/` (account-wide and
 *   per-character files, at any depth under a `SavedVariables` dir).
 *
 * File access goes through the injectable {@link DiscoveryFs} surface;
 * the production implementation lives in the jailed layer
 * (`jailed-fs.ts`, the only plugin file importing `node:fs`).
 * `Interface/AddOns` code, `Cache/`, and `Logs/` are never collected.
 */
import { join, sep } from "node:path";

import { nodeDiscoveryFs } from "./jailed-fs.js";
import { WOW_FLAVORS } from "./manifest.js";

export interface DiscoveryStat {
  isFile(): boolean;
  isDirectory(): boolean;
}

/** Minimal read-only filesystem surface used by discovery. */
export interface DiscoveryFs {
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<DiscoveryStat>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
}

export interface DiscoveredInstall {
  /** Flavor directory name, e.g. `_retail_`. */
  flavor: string;
  /** Absolute path of the flavor directory. */
  flavorDir: string;
  /** Absolute path of `<flavorDir>/WTF`. */
  wtfDir: string;
}

export type SyncClass = "A" | "B" | "file";

export interface TocMetadata {
  /** `## Title`, or the add-on directory name when absent. */
  title: string;
  /** `## Interface` value, verbatim, when present. */
  interfaceVersion?: string;
  /** `## SavedVariables` names (comma-separated in the .toc). */
  savedVariables: string[];
  /** `## SavedVariablesPerCharacter` names. */
  savedVariablesPerCharacter: string[];
  /** `## X-Category`, when present. */
  category?: string;
  /** `## X-SyncDoodad-Class` opt-in (`A` or `B`), when valid. */
  syncClass?: "A" | "B";
}

export interface DiscoveredAddon extends TocMetadata {
  /** Directory name under `Interface/AddOns`, e.g. `Auctionator`. */
  dirName: string;
  /** Absolute path of the `.toc` file that was parsed. */
  tocPath: string;
}

/** Parse one `.toc` file's text into metadata. Unknown `##` keys are ignored. */
export function parseToc(text: string, fallbackTitle: string): TocMetadata {
  let title: string | undefined;
  let interfaceVersion: string | undefined;
  let category: string | undefined;
  let syncClass: "A" | "B" | undefined;
  const savedVariables: string[] = [];
  const savedVariablesPerCharacter: string[] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    const match = /^##\s*([^:]+):\s*(.*?)\s*$/.exec(line);
    if (match === null) continue;
    const key = match[1]?.trim();
    const value = match[2] ?? "";
    switch (key) {
      case "Title":
        title = value;
        break;
      case "Interface":
        interfaceVersion = value;
        break;
      case "SavedVariables":
        savedVariables.push(...splitTocList(value));
        break;
      case "SavedVariablesPerCharacter":
        savedVariablesPerCharacter.push(...splitTocList(value));
        break;
      case "X-Category":
        category = value;
        break;
      case "X-SyncDoodad-Class":
        if (value === "A" || value === "B") syncClass = value;
        break;
      default:
        break;
    }
  }
  const result: TocMetadata = {
    title: title !== undefined && title !== "" ? title : fallbackTitle,
    savedVariables: dedupe(savedVariables),
    savedVariablesPerCharacter: dedupe(savedVariablesPerCharacter),
  };
  if (interfaceVersion !== undefined && interfaceVersion !== "") {
    result.interfaceVersion = interfaceVersion;
  }
  if (category !== undefined && category !== "") result.category = category;
  if (syncClass !== undefined) result.syncClass = syncClass;
  return result;
}

function splitTocList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

async function isDirectory(fs: DiscoveryFs, path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(fs: DiscoveryFs, path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Enumerate flavor installs under `root` (an absolute install root).
 * Only manifest flavors with a `WTF/` subdirectory are returned, in
 * manifest flavor order.
 */
export async function discoverInstalls(
  root: string,
  fs: DiscoveryFs = nodeDiscoveryFs,
): Promise<DiscoveredInstall[]> {
  const discovery = fs;
  const installs: DiscoveredInstall[] = [];
  for (const flavor of WOW_FLAVORS) {
    const flavorDir = join(root, flavor);
    if (!(await isDirectory(discovery, flavorDir))) continue;
    const wtfDir = join(flavorDir, "WTF");
    if (!(await isDirectory(discovery, wtfDir))) continue;
    installs.push({ flavor, flavorDir, wtfDir });
  }
  return installs;
}

/**
 * Enumerate installed add-ons of one flavor from
 * `Interface/AddOns/<dir>/*.toc`. Directories without a `.toc` file
 * are skipped (they are not loadable add-ons). Sorted by dir name.
 */
export async function enumerateAddons(
  flavorDir: string,
  fs: DiscoveryFs = nodeDiscoveryFs,
): Promise<DiscoveredAddon[]> {
  const discovery = fs;
  const addonsRoot = join(flavorDir, "Interface", "AddOns");
  let entries: string[];
  try {
    entries = await discovery.readdir(addonsRoot);
  } catch {
    return [];
  }
  const addons: DiscoveredAddon[] = [];
  for (const dirName of entries.sort()) {
    const dir = join(addonsRoot, dirName);
    if (!(await isDirectory(discovery, dir))) continue;
    let children: string[];
    try {
      children = await discovery.readdir(dir);
    } catch {
      continue;
    }
    const tocNames = children.filter((name) => name.toLowerCase().endsWith(".toc")).sort();
    const tocName = tocNames[0];
    if (tocName === undefined) continue;
    const tocPath = join(dir, tocName);
    if (!(await isFile(discovery, tocPath))) continue;
    const text = await discovery.readFile(tocPath, "utf8");
    addons.push({ ...parseToc(text, dirName), dirName, tocPath });
  }
  return addons;
}

/** Directory segments that must never contribute SavedVariables. */
const EXCLUDED_SEGMENTS = new Set(["Cache", "Logs", "Interface"]);

/**
 * Walk `wtfDir` and return absolute paths of every `*.lua` file under
 * a `SavedVariables` directory (account-wide and per-character files,
 * any depth). `Cache/`, `Logs/`, and `Interface/` subtrees are
 * pruned. Results are sorted lexicographically.
 */
export async function findSavedVariables(
  wtfDir: string,
  fs: DiscoveryFs = nodeDiscoveryFs,
): Promise<string[]> {
  const discovery = fs;
  const found: string[] = [];
  const stack: { dir: string; underSavedVariables: boolean }[] = [{ dir: wtfDir, underSavedVariables: false }];
  while (stack.length > 0) {
    const current = stack.pop() as { dir: string; underSavedVariables: boolean };
    let entries: string[];
    try {
      entries = await discovery.readdir(current.dir);
    } catch {
      continue;
    }
    for (const name of entries.sort()) {
      const path = join(current.dir, name);
      let stat: DiscoveryStat;
      try {
        stat = await discovery.stat(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (EXCLUDED_SEGMENTS.has(name)) continue;
        stack.push({ dir: path, underSavedVariables: current.underSavedVariables || name === "SavedVariables" });
      } else if (stat.isFile() && current.underSavedVariables && name.toLowerCase().endsWith(".lua")) {
        found.push(path);
      }
    }
  }
  return found.sort();
}

/**
 * Find the discovered add-on owning a SavedVariables file, by file
 * basename: `Auctionator.lua` matches `Auctionator`, and
 * `ElvUI-<char>-<realm>.lua` also matches `ElvUI` (per-character
 * files). Returns `undefined` for unowned files.
 */
export function addonNameForSavedVariable(
  filePath: string,
  addons: readonly DiscoveredAddon[],
): string | undefined {
  const base = filePath.split(sep).pop() ?? "";
  const stem = base.replace(/\.lua$/i, "");
  for (const addon of addons) {
    if (stem === addon.dirName || stem.startsWith(`${addon.dirName}-`)) return addon.dirName;
  }
  return undefined;
}
