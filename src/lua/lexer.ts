/**
 * Tokenizer for the Lua 5.1 subset used by SavedVariables files.
 *
 * The lexer is a single iterative pass: whitespace and both comment
 * forms (`--` line comments and `--[[ ]]` block comments) are skipped
 * here, string escapes are decoded, and every token carries its
 * 1-based line/column so the parser can report errors precisely.
 * The parser (not the lexer) decides what a token sequence means.
 */
import { LuaParseError } from "./errors.js";

export type TokenKind = "name" | "string" | "number" | "punct" | "eof";

export interface Token {
  kind: TokenKind;
  /** Decoded string for names/strings, numeric value for numbers, the character(s) for punctuation. */
  value: string | number;
  /** Source text of the token (for error messages). */
  text: string;
  line: number;
  column: number;
}

/** Lua 5.1 reserved words; none may be used as a bare identifier. */
export const RESERVED_WORDS = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

export function isReservedWord(name: string): boolean {
  return RESERVED_WORDS.has(name);
}

const SIMPLE_ESCAPES: Record<string, string> = {
  a: "\u0007",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  '"': '"',
  "'": "'",
};

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function isHexDigit(char: string | undefined): boolean {
  return (
    char !== undefined &&
    ((char >= "0" && char <= "9") || (char >= "a" && char <= "f") || (char >= "A" && char <= "F"))
  );
}

function isNameStart(char: string | undefined): boolean {
  return (
    char !== undefined &&
    ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "_")
  );
}

function isNameChar(char: string | undefined): boolean {
  return isNameStart(char) || isDigit(char);
}

/** Tokenize `source`. Throws {@link LuaParseError} on lexical errors. */
export function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let column = 1;

  const peek = (offset = 0): string | undefined => source[i + offset];
  const advance = (): string => {
    const char = source[i] as string;
    i += 1;
    if (char === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    return char;
  };
  const fail = (message: string, atLine = line, atColumn = column): never => {
    throw new LuaParseError(message, atLine, atColumn);
  };

  while (i < source.length) {
    const char = peek() as string;

    if (char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\v" || char === "\f") {
      advance();
      continue;
    }

    // Comments: `--` line comment or `--[[ ]]` block comment.
    if (char === "-" && peek(1) === "-") {
      if (peek(2) === "[" && peek(3) === "[") {
        const startLine = line;
        const startColumn = column;
        advance();
        advance();
        advance();
        advance();
        let closed = false;
        while (i < source.length) {
          if (peek() === "]" && peek(1) === "]") {
            advance();
            advance();
            closed = true;
            break;
          }
          advance();
        }
        if (!closed) {
          fail("unterminated block comment", startLine, startColumn);
        }
        continue;
      }
      while (i < source.length && peek() !== "\n") {
        advance();
      }
      continue;
    }

    const startLine = line;
    const startColumn = column;

    // Long strings: [[ ... ]] (first newline after [[ is skipped).
    if (char === "[" && peek(1) === "[") {
      advance();
      advance();
      if (peek() === "\r") {
        advance();
        if (peek() === "\n") advance();
      } else if (peek() === "\n") {
        advance();
      }
      let value = "";
      let closed = false;
      while (i < source.length) {
        if (peek() === "]" && peek(1) === "]") {
          advance();
          advance();
          closed = true;
          break;
        }
        value += advance();
      }
      if (!closed) {
        fail("unterminated long string", startLine, startColumn);
      }
      tokens.push({ kind: "string", value, text: value, line: startLine, column: startColumn });
      continue;
    }

    // Quoted strings with Lua 5.1 escapes.
    if (char === '"' || char === "'") {
      const quote = advance();
      let value = "";
      let closed = false;
      while (i < source.length) {
        const current = peek() as string;
        if (current === quote) {
          advance();
          closed = true;
          break;
        }
        if (current === "\n" || current === "\r") {
          fail("unterminated string literal", startLine, startColumn);
        }
        if (current === "\\") {
          advance();
          const escape = peek();
          if (escape === undefined) {
            fail("unterminated string literal", startLine, startColumn);
          }
          const escapeChar = escape as string;
          if (escapeChar === "\n" || escapeChar === "\r") {
            // Backslash-newline: line continuation, contributes nothing.
            advance();
            if (escapeChar === "\r" && peek() === "\n") advance();
            continue;
          }
          const simple = SIMPLE_ESCAPES[escapeChar];
          if (simple !== undefined) {
            value += simple;
            advance();
            continue;
          }
          if (isDigit(escape)) {
            let digits = "";
            while (digits.length < 3 && isDigit(peek())) {
              digits += advance();
            }
            const code = Number(digits);
            if (code > 255) {
              fail(`decimal escape \\${digits} is out of range (0-255)`);
            }
            value += String.fromCharCode(code);
            continue;
          }
          fail(`invalid escape sequence \\${escape}`);
        }
        value += advance();
      }
      if (!closed) {
        fail("unterminated string literal", startLine, startColumn);
      }
      tokens.push({ kind: "string", value, text: value, line: startLine, column: startColumn });
      continue;
    }

    // Numbers: hex integers, decimal integers/floats, exponents.
    if (isDigit(char) || (char === "." && isDigit(peek(1)))) {
      if (char === "0" && (peek(1) === "x" || peek(1) === "X")) {
        advance();
        advance();
        let digits = "";
        while (isHexDigit(peek())) {
          digits += advance();
        }
        if (digits === "") {
          fail("malformed hexadecimal number", startLine, startColumn);
        }
        const value = Number.parseInt(digits, 16);
        if (!Number.isFinite(value)) {
          fail("number is out of range", startLine, startColumn);
        }
        tokens.push({ kind: "number", value, text: `0x${digits}`, line: startLine, column: startColumn });
        continue;
      }
      let text = "";
      while (isDigit(peek())) text += advance();
      if (peek() === "." && peek(1) !== ".") {
        text += advance();
        while (isDigit(peek())) text += advance();
      }
      if (peek() === "e" || peek() === "E") {
        let sign = peek(1);
        if (sign === "+" || sign === "-") {
          sign = peek(2);
        }
        if (isDigit(sign)) {
          text += advance(); // e/E
          if (peek() === "+" || peek() === "-") text += advance();
          while (isDigit(peek())) text += advance();
        }
      }
      const value = Number(text);
      if (!Number.isFinite(value)) {
        fail(`number '${text}' is out of range`, startLine, startColumn);
      }
      tokens.push({ kind: "number", value, text, line: startLine, column: startColumn });
      continue;
    }

    if (isNameStart(char)) {
      let text = "";
      while (isNameChar(peek())) text += advance();
      tokens.push({ kind: "name", value: text, text, line: startLine, column: startColumn });
      continue;
    }

    // Single-character punctuation; the parser rejects what it does
    // not expect (e.g. `(`, `+` outside a numeric literal).
    advance();
    tokens.push({ kind: "punct", value: char, text: char, line: startLine, column: startColumn });
  }

  tokens.push({ kind: "eof", value: "", text: "<eof>", line, column });
  return tokens;
}
