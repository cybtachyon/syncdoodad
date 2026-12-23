/**
 * Errors raised by the Lua SavedVariables surgeon. Like the core
 * errors, each carries a stable machine-readable `code`.
 */
import { SyncDoodadError } from "../core/errors.js";

/**
 * A SavedVariables source could not be parsed. The message always
 * names the 1-based line (and column, when known) so a bad dump can be
 * located without a debugger.
 */
export class LuaParseError extends SyncDoodadError {
  readonly line: number;
  readonly column: number | undefined;

  constructor(message: string, line: number, column?: number) {
    const where =
      column === undefined ? `line ${line}` : `line ${line}, column ${column}`;
    super("ERR_LUA_PARSE", `Lua parse error at ${where}: ${message}`);
    this.line = line;
    this.column = column;
  }
}

/** A source exceeded {@link MAX_LUA_FILE_BYTES} before parsing. */
export class LuaFileTooLargeError extends SyncDoodadError {
  readonly byteLength: number;
  readonly limit: number;

  constructor(byteLength: number, limit: number) {
    super(
      "ERR_LUA_TOO_LARGE",
      `Lua source is ${byteLength} bytes, exceeding the ${limit} byte limit`,
    );
    this.byteLength = byteLength;
    this.limit = limit;
  }
}
