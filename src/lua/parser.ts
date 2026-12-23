/**
 * Iterative parser for Lua 5.1 SavedVariables files.
 *
 * Grammar accepted (and nothing else — everything else is a parse
 * error with a line number, never silent corruption):
 *
 *   file      := assignment* EOF
 *   assignment:= NAME "=" value
 *   value     := scalar | table
 *   scalar    := STRING | NUMBER | "true" | "false" | "nil"
 *              | ("-" | "+") NUMBER
 *   table     := "{" [ field { ("," | ";") field } ["," | ";"] ] "}"
 *   field     := value                       (positional)
 *              | NAME "=" value              (named)
 *              | "[" (STRING | ["-"|"+"] NUMBER) "]" "=" value
 *
 * `local` declarations, function definitions/calls, operators,
 * `return`, and any other statement are rejected. `nil` table
 * entries are dropped, as WoW drops them; duplicate keys keep the
 * first position and take the last value.
 *
 * The parser is a state machine over an explicit stack of table
 * frames — it never recurses, so a table nested thousands of levels
 * deep parses without exhausting the JS call stack.
 */
import { LuaFileTooLargeError, LuaParseError } from "./errors.js";
import { lex, isReservedWord, type Token } from "./lexer.js";
import { MAX_LUA_FILE_BYTES, type LuaFile, type LuaKey, type LuaTable, type LuaValue } from "./types.js";

type FrameState =
  | "field" // expecting a field or `}`
  | "value" // keyed field: expecting the value
  | "separator" // field complete: expecting `,` `;` or `}`
  | "key" // after `[`: expecting the key literal
  | "keyClose" // after key literal: expecting `]`
  | "keyEquals"; // after `]`: expecting `=`

interface TableFrame {
  table: LuaTable;
  state: FrameState;
  nextPositional: number;
  pendingKey: LuaKey | undefined;
  pendingSign: 1 | -1 | undefined;
}

function describe(token: Token): string {
  if (token.kind === "eof") return "end of file";
  if (token.kind === "string") return `string ${JSON.stringify(String(token.value))}`;
  if (token.kind === "number") return `number ${String(token.value)}`;
  if (token.kind === "name") return `'${String(token.value)}'`;
  return `'${String(token.value)}'`;
}

function isPunct(token: Token, value: string): boolean {
  return token.kind === "punct" && token.value === value;
}

function fail(token: Token, message: string): never {
  throw new LuaParseError(message, token.line, token.column);
}

/** Reject sources over {@link MAX_LUA_FILE_BYTES} (measured in UTF-8 bytes). */
export function assertWithinBudget(source: string): void {
  const byteLength = new TextEncoder().encode(source).length;
  if (byteLength > MAX_LUA_FILE_BYTES) {
    throw new LuaFileTooLargeError(byteLength, MAX_LUA_FILE_BYTES);
  }
}

/** Parse a SavedVariables source into an ordered {@link LuaFile}. */
export function parseLua(source: string): LuaFile {
  assertWithinBudget(source);
  const tokens = lex(source);
  const file: LuaFile = { variables: [] };
  const stack: TableFrame[] = [];
  let position = 0;

  let expecting: "name" | "equals" | "value" = "name";
  let pendingName: string | undefined;

  const current = (): Token => tokens[position] as Token;
  const lookahead = (): Token => tokens[Math.min(position + 1, tokens.length - 1)] as Token;
  const take = (): Token => tokens[position++] as Token;

  const addEntry = (table: LuaTable, key: LuaKey, value: LuaValue): void => {
    if (value === null) return; // nil entries are omitted, as WoW does
    const normalizedKey = typeof key === "number" && Object.is(key, -0) ? 0 : key;
    for (const entry of table.entries) {
      if (entry[0] === normalizedKey) {
        entry[1] = value; // duplicate key: last value, first position
        return;
      }
    }
    table.entries.push([normalizedKey, value]);
  };

  const addAssignment = (name: string, value: LuaValue): void => {
    for (const assignment of file.variables) {
      if (assignment.name === name) {
        assignment.value = value;
        return;
      }
    }
    file.variables.push({ name, value });
  };

  /** Attach a just-finished value to its parent (table frame or top level). */
  const completeValue = (value: LuaValue): void => {
    const frame = stack[stack.length - 1];
    if (frame === undefined) {
      if (pendingName === undefined) {
        fail(current(), "internal error: value without a pending assignment");
      }
      addAssignment(pendingName, value);
      pendingName = undefined;
      expecting = "name";
      return;
    }
    if (frame.state === "value") {
      if (frame.pendingKey === undefined) {
        fail(current(), "internal error: keyed field without a pending key");
      }
      addEntry(frame.table, frame.pendingKey, value);
      frame.pendingKey = undefined;
      frame.state = "separator";
      return;
    }
    // Positional field: the index advances even when the value is nil.
    const index = frame.nextPositional;
    frame.nextPositional += 1;
    addEntry(frame.table, index, value);
    frame.state = "separator";
  };

  /**
   * Begin a value at `token`. Returns true when the token was
   * consumed as the start of a value (a scalar completes at once,
   * `{` pushes a frame, a sign arms `pendingSign` on the frame).
   */
  const startValue = (token: Token): boolean => {
    if (isPunct(token, "{")) {
      take();
      stack.push({ table: { entries: [] }, state: "field", nextPositional: 1, pendingKey: undefined, pendingSign: undefined });
      return true;
    }
    if (token.kind === "string") {
      take();
      completeValue(String(token.value));
      return true;
    }
    if (token.kind === "number") {
      take();
      completeValue(Number(token.value));
      return true;
    }
    if (token.kind === "name") {
      const word = String(token.value);
      if (word === "true" || word === "false" || word === "nil") {
        take();
        completeValue(word === "true" ? true : word === "false" ? false : null);
        return true;
      }
      if (word === "local") fail(token, "`local` declarations are not allowed in SavedVariables; use a global assignment");
      if (word === "function") fail(token, "function definitions are not allowed in SavedVariables");
      if (isReservedWord(word)) fail(token, `expected a value, found reserved word '${word}'`);
      if (isPunct(lookahead(), "(")) fail(token, `function call '${word}(...)' is not allowed in SavedVariables`);
      fail(token, `expected a value, found '${word}'`);
    }
    if (isPunct(token, "-") || isPunct(token, "+")) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) {
        // Top-level signed number: only a number literal may follow.
        const next = lookahead();
        if (next.kind !== "number") {
          fail(token, `expected a number after '${String(token.value)}'`);
        }
        take();
        take();
        completeValue(token.value === "-" ? -Number(next.value) : Number(next.value));
        return true;
      }
      if (frame.state === "field" || frame.state === "value") {
        frame.pendingSign = token.value === "-" ? -1 : 1;
        take();
        return true;
      }
    }
    return false;
  };

  /** Value start where a signed number is resolved via the frame's pending sign. */
  const finishSignedValue = (token: Token): boolean => {
    const frame = stack[stack.length - 1];
    if (frame === undefined || frame.pendingSign === undefined) return false;
    if (token.kind !== "number") {
      fail(token, `expected a number after sign, found ${describe(token)}`);
    }
    const sign = frame.pendingSign;
    frame.pendingSign = undefined;
    take();
    completeValue(sign * Number(token.value));
    return true;
  };

  while (true) {
    const token = current();

    if (token.kind === "eof") {
      if (stack.length > 0) {
        fail(token, "unterminated table constructor (missing `}`)");
      }
      if (expecting !== "name") {
        fail(token, "unexpected end of file in the middle of an assignment");
      }
      return file;
    }

    const frame = stack[stack.length - 1];

    if (frame === undefined) {
      // ---- Top level ----
      if (expecting === "name") {
        if (isPunct(token, ";")) {
          take();
          continue;
        }
        if (token.kind !== "name") {
          fail(token, `expected a variable name, found ${describe(token)}`);
        }
        const name = String(token.value);
        if (name === "local") {
          fail(token, "`local` declarations are not allowed in SavedVariables; use a global assignment");
        }
        if (name === "function") {
          fail(token, "function definitions are not allowed in SavedVariables");
        }
        if (isReservedWord(name)) {
          fail(token, `reserved word '${name}' cannot be used as a variable name`);
        }
        if (isPunct(lookahead(), "(")) {
          fail(token, `function call '${name}(...)' is not allowed in SavedVariables`);
        }
        pendingName = name;
        expecting = "equals";
        take();
        continue;
      }
      if (expecting === "equals") {
        if (!isPunct(token, "=")) {
          fail(token, `expected '=' after '${pendingName ?? "?"}', found ${describe(token)}`);
        }
        expecting = "value";
        take();
        continue;
      }
      // expecting === "value"
      if (!startValue(token)) {
        fail(token, `expected a value, found ${describe(token)}`);
      }
      continue;
    }

    // ---- Inside a table constructor ----
    if (frame.state === "separator") {
      if (isPunct(token, ",") || isPunct(token, ";")) {
        frame.state = "field";
        take();
        continue;
      }
      if (isPunct(token, "}")) {
        take();
        const finished = stack.pop() as TableFrame;
        completeValue(finished.table);
        continue;
      }
      fail(token, `expected ',' or '}' in table constructor, found ${describe(token)}`);
    }

    if (frame.state === "field") {
      if (isPunct(token, "}")) {
        take();
        const finished = stack.pop() as TableFrame;
        completeValue(finished.table);
        continue;
      }
      if (frame.pendingSign !== undefined) {
        if (!finishSignedValue(token)) {
          fail(token, `expected a number after sign, found ${describe(token)}`);
        }
        continue;
      }
      if (isPunct(token, "[")) {
        frame.state = "key";
        take();
        continue;
      }
      if (token.kind === "name" && !isReservedWord(String(token.value))) {
        if (isPunct(lookahead(), "=")) {
          frame.pendingKey = String(token.value);
          frame.state = "value";
          take(); // key name
          take(); // `=`
          continue;
        }
        if (isPunct(lookahead(), "(")) {
          fail(token, `function call '${String(token.value)}(...)' is not allowed in SavedVariables`);
        }
        fail(token, `expected '=' after key '${String(token.value)}' in table constructor`);
      }
      if (startValue(token)) {
        continue;
      }
      fail(token, `expected a table field or '}', found ${describe(token)}`);
    }

    if (frame.state === "value") {
      if (frame.pendingSign !== undefined) {
        if (!finishSignedValue(token)) {
          fail(token, `expected a number after sign, found ${describe(token)}`);
        }
        continue;
      }
      if (!startValue(token)) {
        fail(token, `expected a value for key ${JSON.stringify(frame.pendingKey)}, found ${describe(token)}`);
      }
      continue;
    }

    if (frame.state === "key") {
      if (token.kind === "string") {
        frame.pendingKey = String(token.value);
        frame.state = "keyClose";
        take();
        continue;
      }
      if (token.kind === "number") {
        frame.pendingKey = Number(token.value);
        frame.state = "keyClose";
        take();
        continue;
      }
      if (isPunct(token, "-") || isPunct(token, "+")) {
        const next = lookahead();
        if (next.kind !== "number") {
          fail(token, `expected a number after '${String(token.value)}' in table key`);
        }
        frame.pendingKey = token.value === "-" ? -Number(next.value) : Number(next.value);
        frame.state = "keyClose";
        take();
        take();
        continue;
      }
      fail(token, `expected a string or number key in '[...]', found ${describe(token)}`);
    }

    if (frame.state === "keyClose") {
      if (!isPunct(token, "]")) {
        fail(token, `expected ']' after table key, found ${describe(token)}`);
      }
      frame.state = "keyEquals";
      take();
      continue;
    }

    // frame.state === "keyEquals"
    if (!isPunct(token, "=")) {
      fail(token, `expected '=' after table key, found ${describe(token)}`);
    }
    frame.state = "value";
    take();
  }
}
