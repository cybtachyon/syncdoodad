/**
 * The `nshm:lua` staging contract, in TypeScript.
 *
 * `extractKeys` stages only the requested top-level variables from a
 * SavedVariables file into a {@link StagingBlob}; `patchKeys` merges a
 * blob back into a target file, keeping local values for
 * `ignoreKeyPaths` (dot paths from the top-level variable, `*`
 * matching exactly one segment — e.g. `ElvDB.profiles.*.movers`).
 * TASK-005 mirrors this exact semantics in Rust against the shared
 * golden fixtures in `test/fixtures/lua/`.
 */
import { InvalidArgumentError } from "../core/errors.js";
import { getMachineContext } from "../core/machine.js";
import { parseLua } from "./parser.js";
import { serializeLua } from "./serializer.js";
import {
  cloneLuaValue,
  isLuaTable,
  luaFileEquals,
  LUA_BLOB_FORMAT,
  type ExtractOptions,
  type LuaFile,
  type LuaKey,
  type LuaTable,
  type LuaValue,
  type PatchResult,
  type StagingBlob,
} from "./types.js";

/**
 * Extract only `topLevelVars` from `source` into a staging blob.
 * Requested variables that are absent are reported in `missing[]`
 * (in request order, de-duplicated) rather than raising. A duplicate
 * request is staged once. `exportedAt` defaults to now (ISO-8601)
 * and `machineId` defaults to the local machine context, where
 * `SYNC_DOODAD_MACHINE_ID` wins verbatim.
 */
export function extractKeys(
  source: string,
  topLevelVars: readonly string[],
  options: ExtractOptions = {},
): StagingBlob {
  const file = parseLua(source);
  const byName = new Map<string, LuaValue>();
  for (const assignment of file.variables) {
    byName.set(assignment.name, assignment.value);
  }
  const variables: Record<string, LuaValue> = {};
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const name of topLevelVars) {
    if (seen.has(name)) continue;
    seen.add(name);
    const value = byName.get(name);
    if (value === undefined) {
      missing.push(name);
    } else {
      // defineProperty, not assignment: a variable named "__proto__"
      // must become an own property, not mutate the prototype.
      Object.defineProperty(variables, name, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return {
    format: LUA_BLOB_FORMAT,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    machineId: options.machineId ?? getMachineContext().machineId,
    variables,
    missing,
  };
}

interface IgnorePattern {
  raw: string;
  segments: string[];
}

function parseIgnorePatterns(ignoreKeyPaths: readonly string[]): IgnorePattern[] {
  const patterns: IgnorePattern[] = [];
  for (const raw of ignoreKeyPaths) {
    if (typeof raw !== "string" || raw === "") {
      throw new InvalidArgumentError(`ignore key path must be a non-empty string, got ${JSON.stringify(raw)}`);
    }
    const segments = raw.split(".");
    if (segments.some((segment) => segment === "")) {
      throw new InvalidArgumentError(`ignore key path '${raw}' has an empty segment`);
    }
    patterns.push({ raw, segments });
  }
  return patterns;
}

/** Whole-path match: same length, each segment equal or `*` (one segment only). */
function matchesIgnore(patterns: readonly IgnorePattern[], path: readonly string[]): boolean {
  return patterns.some(
    (pattern) =>
      pattern.segments.length === path.length &&
      pattern.segments.every((segment, index) => segment === "*" || segment === path[index]),
  );
}

function keyToSegment(key: LuaKey): string {
  return typeof key === "number" ? String(key) : key;
}

/**
 * Deep-merge `incoming` into a fresh copy of `target`, returning the
 * new table. Ignored paths keep the target subtree and (when both
 * sides had the key) are recorded in `preserved`. Inputs are never
 * mutated: blob-only subtrees are cloned in.
 */
function mergeTables(
  target: LuaTable,
  incoming: LuaTable,
  path: string[],
  patterns: readonly IgnorePattern[],
  preserved: string[],
  seenPreserved: Set<string>,
): LuaTable {
  const result: LuaTable = { entries: [] };
  const incomingByKey = new Map<string, LuaValue>();
  for (const [key, value] of incoming.entries) {
    incomingByKey.set(typeof key === "number" ? `n:${key}` : `s:${key}`, value);
  }
  const lookupIncoming = (key: LuaKey): LuaValue | undefined =>
    incomingByKey.get(typeof key === "number" ? `n:${key}` : `s:${key}`);

  for (const [key, targetValue] of target.entries) {
    const childPath = [...path, keyToSegment(key)];
    const incomingValue = lookupIncoming(key);
    if (incomingValue === undefined) {
      result.entries.push([key, cloneLuaValue(targetValue)]);
      continue;
    }
    if (matchesIgnore(patterns, childPath)) {
      const concrete = childPath.join(".");
      if (!seenPreserved.has(concrete)) {
        seenPreserved.add(concrete);
        preserved.push(concrete);
      }
      result.entries.push([key, cloneLuaValue(targetValue)]);
      continue;
    }
    if (isLuaTable(targetValue) && isLuaTable(incomingValue)) {
      result.entries.push([key, mergeTables(targetValue, incomingValue, childPath, patterns, preserved, seenPreserved)]);
    } else if (incomingValue === null) {
      result.entries.push([key, cloneLuaValue(targetValue)]);
    } else {
      result.entries.push([key, cloneLuaValue(incomingValue)]);
    }
  }

  const targetKeys = new Set<string>();
  for (const [key] of target.entries) {
    targetKeys.add(typeof key === "number" ? `n:${key}` : `s:${key}`);
  }
  for (const [key, incomingValue] of incoming.entries) {
    if (targetKeys.has(typeof key === "number" ? `n:${key}` : `s:${key}`)) continue;
    if (incomingValue === null) continue;
    if (matchesIgnore(patterns, [...path, keyToSegment(key)])) continue; // never import an ignored path
    result.entries.push([key, cloneLuaValue(incomingValue)]);
  }
  return result;
}

/**
 * Merge `blob` variables into the target source.
 *
 * Tables merge recursively (blob-only keys are appended, target-only
 * keys preserved, shared scalar keys take the blob value). Non-table
 * collisions take the blob value. Ignore patterns keep local values
 * for whole subtrees and never import blob-only values at ignored
 * paths. When the merge changes nothing, the original `targetSource`
 * is returned verbatim (comments and formatting intact) with
 * `changed: false`; otherwise the merged file is serialized in the
 * canonical format. The blob is never mutated.
 */
export function patchKeys(
  targetSource: string,
  blob: StagingBlob,
  ignoreKeyPaths: readonly string[] = [],
): PatchResult {
  if (blob === null || typeof blob !== "object" || blob.format !== LUA_BLOB_FORMAT) {
    throw new InvalidArgumentError(
      `patchKeys requires a blob with format ${JSON.stringify(LUA_BLOB_FORMAT)}`,
    );
  }
  if (blob.variables === null || typeof blob.variables !== "object") {
    throw new InvalidArgumentError("patchKeys requires a blob with a variables record");
  }
  const patterns = parseIgnorePatterns(ignoreKeyPaths);
  const target = parseLua(targetSource);

  const merged: LuaFile = { variables: [] };
  const preserved: string[] = [];
  const seenPreserved = new Set<string>();
  const targetByName = new Map<string, LuaValue>();
  for (const assignment of target.variables) {
    targetByName.set(assignment.name, assignment.value);
  }

  for (const assignment of target.variables) {
    const incomingValue = Object.prototype.hasOwnProperty.call(blob.variables, assignment.name)
      ? blob.variables[assignment.name]
      : undefined;
    if (incomingValue === undefined) {
      merged.variables.push({ name: assignment.name, value: cloneLuaValue(assignment.value) });
      continue;
    }
    if (matchesIgnore(patterns, [assignment.name])) {
      if (!seenPreserved.has(assignment.name)) {
        seenPreserved.add(assignment.name);
        preserved.push(assignment.name);
      }
      merged.variables.push({ name: assignment.name, value: cloneLuaValue(assignment.value) });
      continue;
    }
    if (isLuaTable(assignment.value) && isLuaTable(incomingValue)) {
      merged.variables.push({
        name: assignment.name,
        value: mergeTables(assignment.value, incomingValue, [assignment.name], patterns, preserved, seenPreserved),
      });
    } else if (incomingValue === null) {
      merged.variables.push({ name: assignment.name, value: cloneLuaValue(assignment.value) });
    } else {
      merged.variables.push({ name: assignment.name, value: cloneLuaValue(incomingValue) });
    }
  }

  for (const [name, incomingValue] of Object.entries(blob.variables)) {
    if (targetByName.has(name)) continue;
    if (incomingValue === null) continue;
    if (matchesIgnore(patterns, [name])) continue; // never import an ignored top-level variable
    merged.variables.push({ name, value: cloneLuaValue(incomingValue) });
  }

  if (luaFileEquals(target, merged)) {
    return { source: targetSource, changed: false, preservedPaths: preserved };
  }
  return { source: serializeLua(merged), changed: true, preservedPaths: preserved };
}
