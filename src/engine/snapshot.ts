/**
 * Rolling `.bak` snapshots taken before `inject()` overwrites a game
 * file.
 *
 * Naming (newest first): `<file>.bak`, `<file>.bak.1`, `<file>.bak.2`
 * — at most {@link DEFAULT_MAX_BACKUPS} (3) backups are kept. The
 * newest backup is written via a temp file in the same directory,
 * fsynced, then renamed over `<file>.bak` (see
 * `core/atomic.ts`), so a reader never sees a partial backup.
 * A missing source is a no-op: there is nothing worth preserving.
 */
import { readFile, rename, stat } from "node:fs/promises";

import { atomicWriteFile, type AtomicWriteDeps } from "../core/atomic.js";
import { InvalidArgumentError } from "../core/errors.js";

/** Default number of rolling backups retained per file. */
export const DEFAULT_MAX_BACKUPS = 3;

export interface SnapshotFs {
  stat(path: string): Promise<unknown>;
  readFile(path: string): Promise<Uint8Array>;
  rename(oldPath: string, newPath: string): Promise<void>;
}

export interface SnapshotDeps {
  fs?: SnapshotFs;
  atomicWriteDeps?: AtomicWriteDeps;
}

const defaultFs: SnapshotFs = {
  stat: (path) => stat(path),
  readFile: (path) => readFile(path),
  rename: (oldPath, newPath) => rename(oldPath, newPath),
};

/** Backup path for `index`: 0 → `<file>.bak`, 1 → `<file>.bak.1`, … */
export function backupPath(filePath: string, index: number): string {
  return index === 0 ? `${filePath}.bak` : `${filePath}.bak.${index}`;
}

async function exists(fs: SnapshotFs, path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Snapshot `filePath` into the rolling backup chain, keeping at most
 * `maxBackups` copies. Returns the path of the newest backup, or
 * `undefined` when the source is missing (no-op) or `maxBackups` is 0.
 */
export async function snapshotFile(
  filePath: string,
  maxBackups: number = DEFAULT_MAX_BACKUPS,
  deps: SnapshotDeps = {},
): Promise<string | undefined> {
  if (!Number.isInteger(maxBackups) || maxBackups < 0) {
    throw new InvalidArgumentError("snapshotFile requires a non-negative integer maxBackups");
  }
  if (maxBackups === 0) return undefined;
  const fs = deps.fs ?? defaultFs;
  if (!(await exists(fs, filePath))) return undefined;

  // Rotate older backups down first (`.bak.1` → `.bak.2`, `.bak` →
  // `.bak.1`); the previous oldest is overwritten and thereby pruned,
  // so the chain never exceeds `maxBackups`.
  for (let index = maxBackups - 1; index >= 1; index--) {
    const source = backupPath(filePath, index - 1);
    if (await exists(fs, source)) {
      await fs.rename(source, backupPath(filePath, index));
    }
  }
  const newest = backupPath(filePath, 0);
  const contents = await fs.readFile(filePath);
  await atomicWriteFile(newest, contents, deps.atomicWriteDeps ?? {});
  return newest;
}
