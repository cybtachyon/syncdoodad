/**
 * Line-based `Config.wtf` parser/serializer.
 *
 * `Config.wtf` is a flat list of `SET key value` directives plus
 * comments and blank lines. Parsing preserves every line's kind,
 * order, and (for non-`SET` lines) verbatim text, so a
 * parse → serialize round-trip reproduces the input. Machine-
 * specific directives such as the `gx*` resolution/window keys are
 * NOT filtered here: the caller decides which keys are machine-local
 * (e.g. every key starting with `gx`) and passes that key list to
 * its own merge logic, using {@link getConfigValue} /
 * {@link setConfigValue} against this representation.
 */
import { assertWithinBudget } from "./parser.js";
import type { ConfigLine, ConfigValue, ConfigWtfFile } from "./types.js";

const SET_LINE = /^\s*SET\s+(\S+)\s+(.+?)\s*$/;
const NUMBER_TOKEN = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

function unquote(raw: string): string {
  return raw.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function parseValueToken(raw: string): { value: ConfigValue; quoted: boolean } {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return { value: unquote(raw), quoted: true };
  }
  if (NUMBER_TOKEN.test(raw)) {
    return { value: Number(raw), quoted: false };
  }
  if (raw === "true") return { value: true, quoted: false };
  if (raw === "false") return { value: false, quoted: false };
  return { value: raw, quoted: false };
}

function needsQuoting(value: string): boolean {
  if (value === "" || /[\s"\\]/.test(value)) return true;
  if (NUMBER_TOKEN.test(value) || value === "true" || value === "false") return true;
  return false;
}

function formatValue(value: ConfigValue, quoted: boolean): string {
  if (typeof value === "string" && (quoted || needsQuoting(value))) {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return String(value);
}

/** Parse `Config.wtf` text, preserving comments, blanks, and order. */
export function parseConfigWtf(source: string): ConfigWtfFile {
  assertWithinBudget(source);
  if (source === "") return { lines: [] };
  const rawLines = source.split(/\r\n|\n|\r/);
  // A trailing terminator produces one empty artifact, not a blank line.
  if (rawLines[rawLines.length - 1] === "") rawLines.pop();
  const lines: ConfigLine[] = rawLines.map((text) => {
    const match = SET_LINE.exec(text);
    if (match === null) return { kind: "raw", text } as ConfigLine;
    const { value, quoted } = parseValueToken(match[2] as string);
    return {
      kind: "set",
      key: match[1] as string,
      value,
      quoted,
      rawValue: match[2] as string,
    } as ConfigLine;
  });
  return { lines };
}

/** Serialize back to `Config.wtf` text (trailing newline when non-empty). */
export function serializeConfigWtf(file: ConfigWtfFile): string {
  if (file.lines.length === 0) return "";
  const rendered = file.lines.map((line) =>
    line.kind === "set" ? `SET ${line.key} ${line.rawValue}` : line.text,
  );
  return `${rendered.join("\n")}\n`;
}

/**
 * Effective value of `key` (the last `SET` wins, as WoW applies
 * lines in order), or `undefined` when the key is absent.
 */
export function getConfigValue(file: ConfigWtfFile, key: string): ConfigValue | undefined {
  let found: ConfigValue | undefined;
  for (const line of file.lines) {
    if (line.kind === "set" && line.key === key) found = line.value;
  }
  return found;
}

/**
 * Set `key` to `value`, updating every existing `SET` line for the
 * key (so no stale duplicate survives) or appending a new line at
 * the end when the key is absent. Mutates `file`.
 */
export function setConfigValue(file: ConfigWtfFile, key: string, value: ConfigValue): void {
  let found = false;
  for (const line of file.lines) {
    if (line.kind === "set" && line.key === key) {
      // A string set on a previously quoted directive stays quoted.
      line.quoted =
        typeof value === "string" && (line.quoted || needsQuoting(value));
      line.value = value;
      line.rawValue = formatValue(value, line.quoted);
      found = true;
    }
  }
  if (!found) {
    const quoted = typeof value === "string" && needsQuoting(value);
    file.lines.push({ kind: "set", key, value, quoted, rawValue: formatValue(value, quoted) });
  }
}
