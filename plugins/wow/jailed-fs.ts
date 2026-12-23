/**
 * The jailed filesystem layer — the ONLY plugin file that imports
 * `node:fs` (or `node:fs/promises`).
 *
 * Every other module in `plugins/wow/` goes through {@link WowJail}
 * (logical roots `wow` / `staging` / `app_data`, resolved with the
 * TASK-003 `resolveWithin` jail) or the read-only {@link nodeDiscoveryFs}
 * adapter. Writes are atomic via `core/atomic.ts` (temp file in the
 * same directory, fsync, rename). A grep test enforces this boundary.
 */
import type { Stats } from "node:fs";
import { readFile as fsReadFile, readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import { readFile, readdir, stat, unlink } from "node:fs/promises";
import { sep } from "node:path";

import { atomicWriteFile, atomicWriteJson } from "../../src/core/atomic.js";
import { resolveWithin } from "../../src/core/paths.js";
import type { DiscoveryFs, DiscoveryStat } from "./discover.js";

/** Absolute roots the jail maps logical root names onto. */
export interface WowRoots {
  /** Absolute WoW install root containing flavor directories. */
  wowRoot: string;
  /** Absolute staging root for this plugin: `<app_data>/staging/wow`. */
  stagingRoot: string;
  /** Absolute app data root (machine overrides, local meta live here). */
  appDataRoot: string;
}

export type WowRootName = "wow" | "staging" | "app_data";

export interface WowFileStat {
  isFile(): boolean;
  isDirectory(): boolean;
  /** Last-modified time, milliseconds since the Unix epoch. */
  mtimeMs: number;
  size: number;
}

function toWowStat(info: Stats): WowFileStat {
  return {
    isFile: () => info.isFile(),
    isDirectory: () => info.isDirectory(),
    mtimeMs: info.mtimeMs,
    size: info.size,
  };
}

/**
 * Read-only {@link DiscoveryFs} backed by `node:fs/promises`. Used
 * only by `discover.ts` enumeration helpers (`.toc` reads, directory
 * listings). Extract/inject reads and writes go through
 * {@link WowJail} so they stay jailed.
 */
export const nodeDiscoveryFs: DiscoveryFs = {
  readdir: (path) => fsReaddir(path),
  stat: async (path): Promise<DiscoveryStat> => {
    const info = await fsStat(path);
    return { isFile: () => info.isFile(), isDirectory: () => info.isDirectory() };
  },
  readFile: (path, encoding) => fsReadFile(path, encoding),
};

/**
 * Path-jailed file access for the WoW plugin. All paths are relative
 * to a logical root; absolute paths and `..` / symlink escapes are
 * rejected by `resolveWithin`.
 */
export class WowJail {
  private readonly roots: Readonly<Record<WowRootName, string>>;

  constructor(roots: WowRoots) {
    this.roots = {
      wow: roots.wowRoot,
      staging: roots.stagingRoot,
      app_data: roots.appDataRoot,
    };
  }

  private rootPath(root: WowRootName): string {
    const value = this.roots[root];
    if (value === undefined) {
      throw new Error(`unknown WowJail root: ${root}`);
    }
    return value;
  }

  /** Resolve `relative` inside `root`, rejecting escapes. */
  async resolve(root: WowRootName, relative: string): Promise<string> {
    return resolveWithin(this.rootPath(root), relative);
  }

  /** Read a file's bytes inside `root`. Throws ENOENT when absent. */
  // Return type inferred from `readFile`: an explicit `Promise<Buffer>`
  // annotation disagrees with the `Buffer` generic in newer
  // `@types/node` under TS 7 (used by `nsh check`).
  async readFile(root: WowRootName, relative: string) {
    return readFile(await this.resolve(root, relative));
  }

  /** Atomically write `data` inside `root`, creating parent dirs. */
  async writeAtomic(root: WowRootName, relative: string, data: string | Uint8Array): Promise<void> {
    await atomicWriteFile(await this.resolve(root, relative), data);
  }

  /** Atomically write `value` as JSON inside `root`. */
  async writeJsonAtomic(root: WowRootName, relative: string, value: unknown): Promise<void> {
    await atomicWriteJson(await this.resolve(root, relative), value);
  }

  /** List entry names of a directory inside `root`. */
  async readdir(root: WowRootName, relative: string): Promise<string[]> {
    return readdir(await this.resolve(root, relative));
  }

  /** Stat a path inside `root`, or `undefined` when it does not exist. */
  async stat(root: WowRootName, relative: string): Promise<WowFileStat | undefined> {
    try {
      return toWowStat(await stat(await this.resolve(root, relative)));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async exists(root: WowRootName, relative: string): Promise<boolean> {
    return (await this.stat(root, relative)) !== undefined;
  }

  /** Remove a file inside `root` (no-op when absent). */
  async remove(root: WowRootName, relative: string): Promise<void> {
    try {
      await unlink(await this.resolve(root, relative));
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error;
    }
  }

  /**
   * Recursively collect relative file paths under `relative` inside
   * `root`, sorted lexicographically. Directory entries are visited
   * in sorted order; symlinked directories are not followed.
   */
  async walkFiles(root: WowRootName, relative: string): Promise<string[]> {
    const found: string[] = [];
    const stack: { dirRel: string }[] = [{ dirRel: relative }];
    while (stack.length > 0) {
      const current = stack.pop() as { dirRel: string };
      const absolute = await this.resolve(root, current.dirRel);
      let entries;
      try {
        entries = await readdir(absolute, { withFileTypes: true });
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") continue;
        throw error;
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const childRel = current.dirRel === "" ? entry.name : `${current.dirRel}${sep}${entry.name}`;
        if (entry.isDirectory()) {
          stack.push({ dirRel: childRel });
        } else if (entry.isFile()) {
          found.push(childRel);
        }
      }
    }
    return found.sort();
  }

  /** Parent directory (relative) of a relative path, or `""` at top level. */
  static parentRelative(relative: string): string {
    const index = Math.max(relative.lastIndexOf("/"), relative.lastIndexOf(sep));
    return index === -1 ? "" : relative.slice(0, index);
  }
}

export function createWowJail(roots: WowRoots): WowJail {
  return new WowJail(roots);
}

/** Convert an absolute path under `root` to a root-relative path with `/` separators. */
export function toRelative(root: string, absolute: string): string {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (!absolute.startsWith(prefix)) {
    throw new Error(`path ${absolute} is not under root ${root}`);
  }
  return absolute.slice(prefix.length).split(sep).join("/");
}
