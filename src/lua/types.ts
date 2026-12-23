/**
 * Value model and shared constants for the Lua SavedVariables surgeon
 * (the TS reference implementation of the `nshm:lua` contract).
 *
 * SavedVariables files are Lua 5.1 table constructors assigned to
 * globals, e.g. `AuctionatorDB = { ... }`. Values are represented with
 * an explicit, insertion-ordered {@link LuaTable} instead of plain JS
 * objects: plain objects lose key order, reorder integer-like keys,
 * and cannot distinguish "absent" from a stored `nil`.
 */

/** A table key: a string (named field) or a number (array index). */
export type LuaKey = string | number;

/**
 * An ordered Lua table. `entries` is in first-insertion order;
 * re-assigning an existing key updates its value in place without
 * moving it. A `nil` value is never stored: like WoW, an entry whose
 * value is `nil` is omitted entirely.
 */
export interface LuaTable {
  entries: [LuaKey, LuaValue][];
}

/** A Lua value as found in a SavedVariables file. */
export type LuaValue = string | number | boolean | null | LuaTable;

/** One top-level global assignment, e.g. `ElvDB = { ... }`. */
export interface LuaAssignment {
  name: string;
  value: LuaValue;
}

/** A parsed SavedVariables file: its top-level assignments, in order. */
export interface LuaFile {
  variables: LuaAssignment[];
}

/**
 * Maximum size of a Lua / Config.wtf source accepted by the parsers
 * (64 MiB). Larger inputs are rejected with
 * {@link LuaFileTooLargeError} before any tokenizing happens, so a
 * hostile or corrupted file cannot exhaust memory.
 */
export const MAX_LUA_FILE_BYTES = 64 * 1024 * 1024;

/** Format tag carried by every {@link StagingBlob}. */
export const LUA_BLOB_FORMAT = "syncdoodad/lua-blob@1" as const;

/**
 * A staged extraction: only the requested top-level variables that
 * were present in the source, plus the names that were absent.
 * `variables` is a plain record keyed by top-level variable name in
 * request order (names are Lua identifiers, so they are never
 * integer-like keys that JS would reorder).
 */
export interface StagingBlob {
  format: typeof LUA_BLOB_FORMAT;
  /** ISO-8601 UTC timestamp of the extraction. */
  exportedAt: string;
  /** Originating machine; `SYNC_DOODAD_MACHINE_ID` wins verbatim. */
  machineId: string;
  variables: Record<string, LuaValue>;
  /** Requested variable names that were not present in the source. */
  missing: string[];
}

export interface ExtractOptions {
  /** ISO-8601 timestamp stamped into the blob; defaults to now. */
  exportedAt?: string;
  /**
   * Machine id stamped into the blob; defaults to the local
   * {@link MachineContext} id, where `SYNC_DOODAD_MACHINE_ID` wins
   * verbatim over the host-fingerprint hash.
   */
  machineId?: string;
}

export interface PatchResult {
  /** Serialized merged source, or the original source when unchanged. */
  source: string;
  /** Whether the merge actually changed the target's structure. */
  changed: boolean;
  /**
   * Concrete dot-paths (e.g. `ElvDB.profiles.Default.movers`) where an
   * ignore pattern matched, both sides had a value, and the local
   * (target) value was kept over the incoming one. Order follows the
   * merge traversal; duplicates are removed.
   */
  preservedPaths: string[];
}

/** A scalar value in a `Config.wtf` `SET key value` line. */
export type ConfigValue = string | number | boolean;

export type ConfigLine =
  | {
      kind: "set";
      key: string;
      value: ConfigValue;
      /** Whether the value was double-quoted in the source line. */
      quoted: boolean;
      /**
       * The value token exactly as written in the source (`1.0`,
       * `"false"`, ...). Serialization reuses it verbatim so a
       * round-trip is byte-stable; {@link setConfigValue} rewrites it.
       */
      rawValue: string;
    }
  | {
      kind: "raw";
      /** Verbatim line: comment, blank line, or non-`SET` content. */
      text: string;
    };

/** A parsed `Config.wtf`, preserving every line and its order. */
export interface ConfigWtfFile {
  lines: ConfigLine[];
}

/** Type guard: is this value a {@link LuaTable}? */
export function isLuaTable(value: LuaValue): value is LuaTable {
  return typeof value === "object" && value !== null && "entries" in value;
}

/** Create an empty {@link LuaTable}, optionally pre-filled in order. */
export function makeLuaTable(entries: [LuaKey, LuaValue][] = []): LuaTable {
  return { entries: entries.map(([key, value]) => [key, value] as [LuaKey, LuaValue]) };
}

/** Look up `key` in `table`; `undefined` when absent. */
export function luaTableGet(table: LuaTable, key: LuaKey): LuaValue | undefined {
  for (const [entryKey, value] of table.entries) {
    if (entryKey === key) return value;
  }
  return undefined;
}

/**
 * Assign `key` to `value`, preserving first-insertion order. Assigning
 * `null` removes the entry (Lua `nil` semantics); assigning an
 * existing key updates its value in place.
 */
export function luaTableSet(table: LuaTable, key: LuaKey, value: LuaValue): void {
  const normalizedKey = typeof key === "number" && Object.is(key, -0) ? 0 : key;
  for (let i = 0; i < table.entries.length; i++) {
    const entry = table.entries[i] as [LuaKey, LuaValue];
    if (entry[0] === normalizedKey) {
      if (value === null) {
        table.entries.splice(i, 1);
      } else {
        entry[1] = value;
      }
      return;
    }
  }
  if (value !== null) {
    table.entries.push([normalizedKey, value]);
  }
}

/**
 * Deep-copy a Lua value. Iterative (explicit stack), so deeply
 * nested tables do not blow the JS call stack.
 */
export function cloneLuaValue(value: LuaValue): LuaValue {
  if (!isLuaTable(value)) return value;
  const root: LuaTable = { entries: [] };
  interface CloneFrame {
    source: LuaTable;
    target: LuaTable;
    index: number;
  }
  const stack: CloneFrame[] = [{ source: value, target: root, index: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1] as CloneFrame;
    if (frame.index >= frame.source.entries.length) {
      stack.pop();
      continue;
    }
    const [key, child] = frame.source.entries[frame.index] as [LuaKey, LuaValue];
    frame.index += 1;
    if (isLuaTable(child)) {
      const copy: LuaTable = { entries: [] };
      frame.target.entries.push([key, copy]);
      stack.push({ source: child, target: copy, index: 0 });
    } else {
      frame.target.entries.push([key, child]);
    }
  }
  return root;
}

/**
 * Structural equality of two Lua values, including table key order.
 * Iterative (explicit stack) for the same reason as
 * {@link cloneLuaValue}.
 */
export function luaValueEquals(a: LuaValue, b: LuaValue): boolean {
  const stack: [LuaValue, LuaValue][] = [[a, b]];
  while (stack.length > 0) {
    const [left, right] = stack.pop() as [LuaValue, LuaValue];
    if (isLuaTable(left) || isLuaTable(right)) {
      if (!isLuaTable(left) || !isLuaTable(right)) return false;
      if (left.entries.length !== right.entries.length) return false;
      for (let i = 0; i < left.entries.length; i++) {
        const [leftKey, leftValue] = left.entries[i] as [LuaKey, LuaValue];
        const [rightKey, rightValue] = right.entries[i] as [LuaKey, LuaValue];
        if (leftKey !== rightKey) return false;
        stack.push([leftValue, rightValue]);
      }
    } else if (left !== right) {
      return false;
    }
  }
  return true;
}

/** Structural equality of two parsed files, including assignment order. */
export function luaFileEquals(a: LuaFile, b: LuaFile): boolean {
  if (a.variables.length !== b.variables.length) return false;
  for (let i = 0; i < a.variables.length; i++) {
    const left = a.variables[i] as LuaAssignment;
    const right = b.variables[i] as LuaAssignment;
    if (left.name !== right.name || !luaValueEquals(left.value, right.value)) {
      return false;
    }
  }
  return true;
}
