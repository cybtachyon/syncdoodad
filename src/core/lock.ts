/**
 * Single-instance lock and a per-plugin async mutex.
 *
 * `SingleInstanceLock` creates its lock file exclusively (`wx`) and
 * records `{pid, startedAt, hostname}`. An existing lock is reclaimed
 * only when it is provably stale: its pid is dead (`process.kill(pid,
 * 0)` raises `ESRCH`), the file is older than `staleAfterMs`, or its
 * contents are corrupt. A live, fresh lock raises
 * {@link AlreadyRunningError} (`ERR_ALREADY_RUNNING`).
 *
 * `Mutex` serializes async critical sections in FIFO acquisition
 * order, for per-plugin inject work.
 */
import { hostname as osHostname } from "node:os";
import { open, readFile, unlink } from "node:fs/promises";

import { AlreadyRunningError, LockError } from "./errors.js";

/** Default staleness horizon: a lock older than this is stale even if
 * its pid still answers, so a crashed-but-unreaped holder cannot wedge
 * the app forever. */
export const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Acquisition attempts before giving up on a contended lock file. */
const MAX_ACQUIRE_ATTEMPTS = 3;

export interface LockFileContents {
  pid: number;
  /** ISO-8601 UTC timestamp of acquisition. */
  startedAt: string;
  hostname: string;
}

export interface SingleInstanceLockFs {
  open(path: string, flags: string): Promise<{
    writeFile(data: string): Promise<void>;
    close(): Promise<void>;
  }>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  unlink(path: string): Promise<void>;
}

export interface SingleInstanceLockDeps {
  fs?: SingleInstanceLockFs;
  /** Own process id; defaults to `process.pid`. */
  pid?: number;
  hostname?: () => string;
  /** Current time in ms; defaults to `Date.now`. */
  now?: () => number;
  /** Pid liveness probe; defaults to `process.kill(pid, 0)`. */
  isPidAlive?: (pid: number) => boolean;
  /** Age beyond which a lock is stale even if its pid is alive. */
  staleAfterMs?: number;
}

const defaultFs: SingleInstanceLockFs = { open, readFile, unlink };

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as { code?: unknown } | null)?.code === "EPERM";
  }
}

function parseLockContents(raw: string): LockFileContents | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { pid, startedAt, hostname } = parsed as Record<string, unknown>;
    if (
      typeof pid !== "number" ||
      typeof startedAt !== "string" ||
      typeof hostname !== "string" ||
      Number.isNaN(Date.parse(startedAt))
    ) {
      return undefined;
    }
    return { pid, startedAt, hostname };
  } catch {
    return undefined;
  }
}

export class SingleInstanceLock {
  private readonly path: string;
  private readonly fs: SingleInstanceLockFs;
  private readonly pid: number;
  private readonly getHostname: () => string;
  private readonly now: () => number;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly staleAfterMs: number;
  private held = false;

  constructor(path: string, deps: SingleInstanceLockDeps = {}) {
    this.path = path;
    this.fs = deps.fs ?? defaultFs;
    this.pid = deps.pid ?? process.pid;
    this.getHostname = deps.hostname ?? osHostname;
    this.now = deps.now ?? Date.now;
    this.isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
    this.staleAfterMs = deps.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  }

  get isHeld(): boolean {
    return this.held;
  }

  /**
   * Acquire the lock. Stale locks are removed and acquisition retried;
   * a live, fresh lock throws {@link AlreadyRunningError}. Calling
   * `acquire()` on an already-held lock is a no-op.
   */
  async acquire(): Promise<void> {
    if (this.held) return;
    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
      try {
        const handle = await this.fs.open(this.path, "wx");
        try {
          const contents: LockFileContents = {
            pid: this.pid,
            startedAt: new Date(this.now()).toISOString(),
            hostname: this.getHostname(),
          };
          await handle.writeFile(JSON.stringify(contents));
        } finally {
          await handle.close();
        }
        this.held = true;
        return;
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "EEXIST") {
          throw new LockError(`failed to create lock file ${this.path}`, { cause: error });
        }
        const existing = await this.readExisting();
        if (existing === undefined) {
          // Unreadable/corrupt: treat as stale and retry once or twice.
          await this.removeQuietly();
          continue;
        }
        const ageMs = this.now() - Date.parse(existing.startedAt);
        const stale = !this.isPidAlive(existing.pid) || ageMs > this.staleAfterMs;
        if (!stale) {
          throw new AlreadyRunningError(
            `Sync Doodad is already running (pid ${existing.pid} on ${existing.hostname}, started ${existing.startedAt})`,
          );
        }
        await this.removeQuietly();
      }
    }
    throw new LockError(`could not acquire lock ${this.path} after retries`);
  }

  /** Release the lock. Idempotent; a missing file is not an error. */
  async release(): Promise<void> {
    if (!this.held) return;
    this.held = false;
    await this.removeQuietly();
  }

  private async readExisting(): Promise<LockFileContents | undefined> {
    try {
      return parseLockContents(await this.fs.readFile(this.path, "utf8"));
    } catch {
      return undefined;
    }
  }

  private async removeQuietly(): Promise<void> {
    try {
      await this.fs.unlink(this.path);
    } catch {
      // Already gone (or unremovable): acquisition will surface the
      // real error on the next attempt.
    }
  }
}

export type MutexRelease = () => void;

/**
 * Async mutex with FIFO queueing: callers acquire in the order they
 * call {@link Mutex.acquire}, and each holder must invoke the returned
 * release exactly once (extra calls are ignored).
 */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async acquire(): Promise<MutexRelease> {
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  }

  /** Run `fn` exclusively, releasing even when it throws. */
  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Alias for {@link runExclusive}. */
  withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.runExclusive(fn);
  }
}
