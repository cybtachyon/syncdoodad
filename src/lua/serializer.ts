/**
 * Deterministic serializer for parsed SavedVariables.
 *
 * Canonical format (stable, diff-friendly, order-preserving):
 *
 * - One top-level assignment per line block, in parsed order:
 *   `Name = <value>`. The output ends with exactly one `\n`.
 * - Non-empty tables are multi-line with two-space indentation and a
 *   trailing comma on every entry, including the last. Empty tables
 *   serialize as `{}`.
 * - Entries keep their parsed order. A numeric key that is the next
 *   expected array index is written bare (`"item",`); any other
 *   numeric key is written explicitly (`[3] = ...`). String keys
 *   that are plain identifiers are written bare (`key = ...`),
 *   otherwise as `["key"] = ...`.
 * - Strings are double-quoted; `\n`, `\t`, `\r`, `"` and `\` use
 *   short escapes, other control characters use `\ddd` (3 digits).
 * - Numbers are written in JS shortest round-trip form (`String(n)`),
 *   so hex input becomes decimal output; values compare deep-equal
 *   after a round-trip even though the text changes.
 * - `nil` entries are omitted, as WoW omits them.
 *
 * Like the parser, serialization is iterative (explicit frame stack),
 * so deeply nested tables cannot exhaust the call stack.
 */
import { isReservedWord } from "./lexer.js";
import { isLuaTable, type LuaAssignment, type LuaFile, type LuaKey, type LuaTable, type LuaValue } from "./types.js";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Cannot serialize non-finite Lua number: ${String(value)}`);
  }
  return String(value);
}

function formatString(value: string): string {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\t") out += "\\t";
    else if (char === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += `\\${String(code).padStart(3, "0")}`;
    else out += char;
  }
  return `${out}"`;
}

function formatScalar(value: string | number | boolean | null): string {
  if (typeof value === "string") return formatString(value);
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return "nil";
}

function hasVisibleEntries(table: LuaTable): boolean {
  return table.entries.some(([, value]) => value !== null);
}

interface SerializeFrame {
  table: LuaTable;
  /** Indent level of the closing `}` (entries sit one level deeper). */
  indent: number;
  index: number;
  /** Next array index that may be written bare (positional). */
  nextPositional: number;
}

function keyPrefix(key: LuaKey, frame: SerializeFrame): string {
  if (typeof key === "number") {
    if (key === frame.nextPositional) {
      frame.nextPositional += 1;
      return "";
    }
    if (Number.isInteger(key) && key >= frame.nextPositional) {
      frame.nextPositional = key + 1;
    }
    return `[${formatNumber(key)}] = `;
  }
  if (IDENTIFIER.test(key) && !isReservedWord(key)) {
    return `${key} = `;
  }
  return `[${formatString(key)}] = `;
}

/** Serialize a parsed file back to canonical SavedVariables text. */
export function serializeLua(file: LuaFile): string {
  const lines: string[] = [];

  for (const assignment of file.variables as LuaAssignment[]) {
    const { name, value } = assignment;
    if (!isLuaTable(value) || !hasVisibleEntries(value)) {
      lines.push(`${name} = ${isLuaTable(value) ? "{}" : formatScalar(value)}`);
      continue;
    }
    lines.push(`${name} = {`);
    const stack: SerializeFrame[] = [
      { table: value, indent: 0, index: 0, nextPositional: 1 },
    ];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as SerializeFrame;
      if (frame.index >= frame.table.entries.length) {
        stack.pop();
        // Nested tables are field values, so their closing brace
        // takes the entry's trailing comma; the top-level `}` does not.
        lines.push(`${"  ".repeat(frame.indent)}}${stack.length > 0 ? "," : ""}`);
        continue;
      }
      const [key, entryValue] = frame.table.entries[frame.index] as [LuaKey, LuaValue];
      frame.index += 1;
      if (entryValue === null) continue; // nil entries are omitted
      const prefix = `${"  ".repeat(frame.indent + 1)}${keyPrefix(key, frame)}`;
      if (isLuaTable(entryValue)) {
        if (!hasVisibleEntries(entryValue)) {
          lines.push(`${prefix}{},`);
        } else {
          lines.push(`${prefix}{`);
          stack.push({ table: entryValue, indent: frame.indent + 1, index: 0, nextPositional: 1 });
        }
      } else {
        lines.push(`${prefix}${formatScalar(entryValue)},`);
      }
    }
  }

  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
