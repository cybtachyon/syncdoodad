/**
 * Atomic file writes: write to a temp file in the SAME directory as the
 * target, fsync it, then rename over the target. Readers therefore only
 * ever see the old or the new contents, never a partial write. On any
 * failure the temp file is removed and an {@link AtomicWriteError}
 * (`ERR_ATOMIC_WRITE`) carrying the original error as `cause` is thrown.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

import { AtomicWriteError } from "./errors.js";

/** Minimal writable handle; satisfied by node:fs/promises `FileHandle`. */
export interface AtomicFileHandle {
  writeFile(data: string | Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** Injectable filesystem surface used by atomic writes. */
export interface AtomicFs {
  open(path: string, flags: string): Promise<AtomicFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
}

export interface AtomicWriteDeps {
  fs?: AtomicFs;
  /** Process id embedded in the temp name; defaults to `process.pid`. */
  pid?: number;
  /** Random component of the temp name; defaults to a UUID. */
  randomSuffix?: () => string;
}

const defaultFs: AtomicFs = {
  open,
  rename,
  unlink,
  mkdir: (path, options) => mkdir(path, options),
};

export type AtomicWriteData = string | Uint8Array;

/**
 * Write `data` to `filePath` atomically. The temp file is named
 * `<filePath>.tmp-<pid>-<rand>` in the target's directory and is
 * fsynced before the rename. The parent directory is created
 * (recursively) when missing.
 */
export async function atomicWriteFile(
  filePath: string,
  data: AtomicWriteData,
  deps: AtomicWriteDeps = {},
): Promise<void> {
  const fs = deps.fs ?? defaultFs;
  const pid = deps.pid ?? process.pid;
  const rand = deps.randomSuffix?.() ?? randomUUID();
  const tmpPath = `${filePath}.tmp-${pid}-${rand}`;

  let handle: AtomicFileHandle | undefined;
  try {
    await fs.mkdir(dirname(filePath), { recursive: true });
    handle = await fs.open(tmpPath, "wx");
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // Best effort: the unlink below is what matters.
      }
    }
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Temp may never have been created; ignore cleanup errors.
    }
    if (error instanceof AtomicWriteError) throw error;
    throw new AtomicWriteError(`atomic write failed for ${filePath}`, { cause: error });
  }
}

/**
 * Atomically write `value` as JSON (2-space indent, trailing newline
 * unless `space` is given explicitly). `space` mirrors
 * `JSON.stringify`'s third argument.
 */
export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  options: { space?: number | string; deps?: AtomicWriteDeps } = {},
): Promise<void> {
  const serialized = `${JSON.stringify(value, null, options.space ?? 2)}\n`;
  await atomicWriteFile(filePath, serialized, options.deps);
}
