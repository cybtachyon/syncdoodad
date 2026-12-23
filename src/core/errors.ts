/**
 * Shared error classes for the core primitives.
 *
 * Every error carries a stable, machine-readable `code` so callers (and
 * later tasks) can branch without matching on message text. Codes are
 * part of the public contract and must not be renamed casually.
 */

export class SyncDoodadError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

/** A path escaped its jailed root, was absolute, or contained NUL bytes. */
export class PathEscapeError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_PATH_ESCAPE", message, options);
  }
}

/** A logical root name was not registered in a {@link RootRegistry}. */
export class UnknownRootError extends SyncDoodadError {
  constructor(root: string, options?: { cause?: unknown }) {
    super("ERR_UNKNOWN_ROOT", `Unknown logical root: ${JSON.stringify(root)}`, options);
  }
}

/** A caller supplied an argument that violates a primitive's contract. */
export class InvalidArgumentError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_INVALID_ARGUMENT", message, options);
  }
}

/** Another live instance already holds the single-instance lock. */
export class AlreadyRunningError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_ALREADY_RUNNING", message, options);
  }
}

/** An exclusive lock file could not be acquired or released cleanly. */
export class LockError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_LOCK", message, options);
  }
}

/** An atomic write failed; the temp file (if any) was cleaned up. */
export class AtomicWriteError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_ATOMIC_WRITE", message, options);
  }
}
