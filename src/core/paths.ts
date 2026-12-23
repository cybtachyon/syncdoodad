/**
 * Path jail: the only way core code resolves a caller-supplied relative
 * path against a trusted root.
 *
 * `resolveWithin` rejects absolute paths, NUL bytes, and `..` escapes
 * lexically, then canonicalizes the nearest existing ancestor with
 * `fs.realpath` so a symlinked directory inside the root cannot smuggle
 * a write outside it (even when the final file does not exist yet).
 * All failures raise {@link PathEscapeError} (`ERR_PATH_ESCAPE`).
 *
 * Logical roots (`wow_wtf`, `staging`, `app_data`) are mapped by
 * {@link RootRegistry}; callers never see raw root paths.
 */
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { PathEscapeError, UnknownRootError } from "./errors.js";

/** Logical root names understood by the rest of the app. */
export type RootName = "wow_wtf" | "staging" | "app_data";

/** Injectable filesystem surface used by the jail (defaults to node:fs). */
export interface PathJailFs {
  realpath(path: string): Promise<string>;
}

export const defaultPathJailFs: PathJailFs = { realpath };

function hasNullByte(value: string): boolean {
  return value.includes("\0");
}

/** True when `candidate` is `root` itself or a descendant of it. */
export function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function assertWithin(root: string, candidate: string, what: string): void {
  if (!isWithin(root, candidate)) {
    throw new PathEscapeError(
      `${what} escapes root ${JSON.stringify(root)}: ${JSON.stringify(candidate)}`,
    );
  }
}

/**
 * Canonicalize `candidate`, falling back to its lexical form when the
 * path (or any ancestor up to the filesystem root) does not exist yet.
 * Returns the canonical existing prefix joined with the not-yet-existing
 * remainder, so symlinks in existing ancestors are honoured.
 */
async function canonicalizeNearestExisting(
  candidate: string,
  fs: PathJailFs,
): Promise<string> {
  const remainder: string[] = [];
  let current = resolve(candidate);
  for (;;) {
    try {
      const canonical = await fs.realpath(current);
      return remainder.length === 0 ? canonical : join(canonical, ...remainder.reverse());
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
      const parent = dirname(current);
      if (parent === current) {
        // Reached the filesystem root without a hit: lexical fallback.
        return resolve(candidate);
      }
      remainder.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve `relative` inside `root`, rejecting escapes.
 *
 * @throws {PathEscapeError} on absolute paths, NUL bytes, lexical `..`
 *   escapes, or canonical (symlink) escapes.
 */
export async function resolveWithin(
  root: string,
  relativePath: string,
  fs: PathJailFs = defaultPathJailFs,
): Promise<string> {
  if (typeof relativePath !== "string") {
    throw new PathEscapeError("relative path must be a string");
  }
  if (hasNullByte(relativePath)) {
    throw new PathEscapeError("relative path contains a NUL byte");
  }
  if (hasNullByte(root)) {
    throw new PathEscapeError("root path contains a NUL byte");
  }
  // Reject absolute paths in both path flavours, including drive-relative
  // ("C:foo") and UNC ("\\\\server\\share") forms, regardless of the
  // host platform.
  if (
    isAbsolute(relativePath) ||
    /^[a-zA-Z]:/.test(relativePath) ||
    relativePath.startsWith("/") ||
    relativePath.startsWith("\\")
  ) {
    throw new PathEscapeError(`absolute paths are not allowed: ${JSON.stringify(relativePath)}`);
  }
  if (relativePath === "") {
    return canonicalizeNearestExisting(resolve(root), fs);
  }

  const lexicalRoot = resolve(root);
  const lexical = resolve(lexicalRoot, relativePath);
  assertWithin(lexicalRoot, lexical, "path");

  const canonicalRoot = await canonicalizeNearestExisting(lexicalRoot, fs);
  const canonical = await canonicalizeNearestExisting(lexical, fs);
  // A root that itself does not exist yet canonicalizes lexically, so
  // this check is only meaningful when the root exists; when the root
  // does not exist, canonical === lexical (up to the existing prefix)
  // and the lexical check above already passed.
  assertWithin(canonicalRoot, canonical, "canonicalized path");
  return canonical;
}

/**
 * Registry mapping logical root names to absolute filesystem roots.
 * Instances are plain data holders: tests build their own registries
 * against `tmpdir()` trees; there is no module-level singleton.
 */
export class RootRegistry {
  private readonly roots: ReadonlyMap<string, string>;
  private readonly fs: PathJailFs;

  constructor(roots: Readonly<Record<string, string>>, fs: PathJailFs = defaultPathJailFs) {
    this.roots = new Map(Object.entries(roots));
    this.fs = fs;
  }

  has(name: string): boolean {
    return this.roots.has(name);
  }

  /** Absolute filesystem root for `name`. Throws {@link UnknownRootError}. */
  get(name: string): string {
    const root = this.roots.get(name);
    if (root === undefined) {
      throw new UnknownRootError(name);
    }
    return root;
  }

  /** Resolve `relative` inside the named root. */
  async resolve(name: string, relativePath: string): Promise<string> {
    return resolveWithin(this.get(name), relativePath, this.fs);
  }
}

/**
 * Thin jailed-filesystem facade over a {@link RootRegistry}. The name
 * mirrors the planned `nshm:saves` capability: plugins address logical
 * roots, never raw filesystem paths.
 */
export class JailedFs {
  private readonly registry: RootRegistry;

  constructor(registry: RootRegistry) {
    this.registry = registry;
  }

  async resolve(root: RootName | string, relativePath: string): Promise<string> {
    return this.registry.resolve(root, relativePath);
  }

  /** Alias for {@link resolve}, matching the jail's core operation name. */
  async resolveWithin(root: RootName | string, relativePath: string): Promise<string> {
    return this.resolve(root, relativePath);
  }
}
