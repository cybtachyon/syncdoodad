import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  cloneLuaValue,
  isLuaTable,
  luaFileEquals,
  luaTableGet,
  luaTableSet,
  luaValueEquals,
  LuaFileTooLargeError,
  LuaParseError,
  makeLuaTable,
  MAX_LUA_FILE_BYTES,
  parseLua,
  serializeLua,
  type LuaTable,
  type LuaValue,
} from "../src/lua/index.js";

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/lua/${name}`, import.meta.url), "utf8");
}

function firstValue(source: string): LuaValue {
  const file = parseLua(source);
  assert.equal(file.variables.length, 1);
  return (file.variables[0] as { value: LuaValue }).value;
}

function assertRoundTrips(source: string): void {
  const parsed = parseLua(source);
  const reserialized = serializeLua(parsed);
  const reparsed = parseLua(reserialized);
  assert.ok(luaFileEquals(parsed, reparsed), "parse -> serialize -> parse must be deep-equal");
  assert.equal(serializeLua(reparsed), reserialized, "serialization must be idempotent");
}

describe("parseLua / serializeLua fixtures", () => {
  it("round-trips the Auctionator fixture", () => {
    assertRoundTrips(fixture("auctionator.lua"));
  });

  it("round-trips the ElvDB fixture", () => {
    assertRoundTrips(fixture("elvui.lua"));
  });

  it("preserves insertion order and nested structure from fixtures", () => {
    const file = parseLua(fixture("elvui.lua"));
    assert.equal(file.variables[0]?.name, "ElvDB");
    const root = file.variables[0]?.value as LuaTable;
    assert.deepEqual(
      root.entries.map(([key]) => key),
      ["version", "global", "profiles", "namespaces"],
    );
    const profiles = luaTableGet(root, "profiles") as LuaTable;
    assert.deepEqual(
      profiles.entries.map(([key]) => key),
      ["Default", "Alternate"],
    );
    const defaultProfile = luaTableGet(profiles, "Default") as LuaTable;
    const minimap = luaTableGet(luaTableGet(defaultProfile, "movers") as LuaTable, "Minimap") as LuaTable;
    assert.equal(luaTableGet(minimap, "x"), 12);
    assert.equal(luaTableGet(minimap, "y"), -40);
  });

  it("drops nil entries from the Auctionator fixture on parse", () => {
    const file = parseLua(fixture("auctionator.lua"));
    const root = file.variables.find((entry) => entry.name === "AuctionatorDB")?.value as LuaTable;
    const config = luaTableGet(root, "config") as LuaTable;
    assert.equal(luaTableGet(config, "staleEntry"), undefined);
  });
});

describe("parseLua values", () => {
  it("parses numbers: int, float, exponent, hex, negative", () => {
    const value = firstValue("X = { 42, 1.5, 1e3, -12.25, 0x1F, .5, 5. }") as LuaTable;
    assert.deepEqual(
      value.entries.map(([, v]) => v),
      [42, 1.5, 1000, -12.25, 31, 0.5, 5],
    );
  });

  it("decodes string escapes including decimal \\ddd", () => {
    const value = firstValue(String.raw`X = "a\nb\tc\\d\"e\'f\065g"`) as string;
    assert.equal(value, 'a\nb\tc\\d"e\'fAg');
  });

  it("parses single-quoted strings and long strings", () => {
    assert.equal(firstValue(String.raw`X = 'it\'s'`), "it's");
    assert.equal(firstValue("X = [[line1\nline2]]"), "line1\nline2");
  });

  it("skips line and block comments anywhere whitespace may appear", () => {
    const value = firstValue("-- lead\nX = { --[[ block\ncomment ]] 1, -- tail\n2 } -- end") as LuaTable;
    assert.deepEqual(
      value.entries.map(([, v]) => v),
      [1, 2],
    );
  });

  it("supports bare keys, bracket keys, positional entries, trailing commas and semicolons", () => {
    const value = firstValue('X = { plain = 1; ["spaced key"] = 2, [10] = 3, "pos", }') as LuaTable;
    assert.deepEqual(value.entries, [
      ["plain", 1],
      ["spaced key", 2],
      [10, 3],
      [1, "pos"],
    ]);
  });

  it("keeps first position and last value for duplicate keys", () => {
    const value = firstValue("X = { a = 1, b = 2, a = 3 }") as LuaTable;
    assert.deepEqual(value.entries, [
      ["a", 3],
      ["b", 2],
    ]);
  });

  it("advances positional indices past nil values", () => {
    const value = firstValue("X = { 1, nil, 3 }") as LuaTable;
    assert.deepEqual(value.entries, [
      [1, 1],
      [3, 3],
    ]);
  });

  it("parses multiple top-level assignments and top-level nil", () => {
    const file = parseLua('A = 1\nB = nil\nC = "x"\n');
    assert.deepEqual(
      file.variables.map((assignment) => [assignment.name, assignment.value]),
      [
        ["A", 1],
        ["B", null],
        ["C", "x"],
      ],
    );
  });

  it("parses empty tables and reserved words as string keys", () => {
    const value = firstValue('X = { empty = {}, ["and"] = true }') as LuaTable;
    assert.deepEqual(luaTableGet(value, "empty"), { entries: [] });
    assert.equal(luaTableGet(value, "and"), true);
  });

  it("parses an empty file to no variables", () => {
    assert.deepEqual(parseLua("  -- only a comment\n").variables, []);
    assert.equal(serializeLua({ variables: [] }), "");
  });
});

describe("parseLua errors carry line numbers", () => {
  const cases: [string, string, number][] = [
    ["unterminated table", "X = {\n  a = 1,\n", 3],
    ["missing equals", "X 1", 1],
    ["local declaration", "local X = 1", 1],
    ["function call at top level", "Foo(1)", 1],
    ["function definition", "function Foo() end", 1],
    ["function call in table", "X = { Foo() }", 1],
    ["operator expression", "X = 1 + 2", 1],
    ["return statement", "return {}", 1],
    ["unterminated string", 'X = "abc', 1],
    ["invalid escape", String.raw`X = "a\qb"`, 1],
    ["malformed hex", "X = 0x", 1],
    ["non-literal key", "X = { [foo] = 1 }", 1],
    ["missing closing brace", "X = { a = 1", 1],
    ["value expected", "X = { a = }", 1],
  ];

  for (const [label, source, line] of cases) {
    it(`rejects ${label} at line ${line}`, () => {
      assert.throws(
        () => parseLua(source),
        (error: unknown) => {
          assert.ok(error instanceof LuaParseError, `expected LuaParseError, got ${String(error)}`);
          assert.equal(error.code, "ERR_LUA_PARSE");
          assert.equal(error.line, line);
          assert.match(error.message, new RegExp(`line ${line}`));
          return true;
        },
      );
    });
  }
});

describe("size budget and depth", () => {
  it("rejects files over 64 MiB before parsing", () => {
    const tooBig = `--${" ".repeat(MAX_LUA_FILE_BYTES)}`;
    assert.throws(
      () => parseLua(tooBig),
      (error: unknown) => {
        assert.ok(error instanceof LuaFileTooLargeError);
        assert.equal(error.code, "ERR_LUA_TOO_LARGE");
        assert.equal(error.limit, MAX_LUA_FILE_BYTES);
        return true;
      },
    );
  });

  it("accepts a file exactly at the 64 MiB budget", () => {
    const atLimit = " ".repeat(MAX_LUA_FILE_BYTES);
    assert.deepEqual(parseLua(atLimit).variables, []);
  });

  it("parses tables nested 3000 deep without a stack overflow", () => {
    const depth = 3000;
    const source = `X = ${"{".repeat(depth)}1${"}".repeat(depth)}\n`;
    const root = firstValue(source);
    let current: LuaValue = root;
    let walked = 0;
    while (isLuaTable(current)) {
      walked += 1;
      current = (current as LuaTable).entries[0]?.[1] as LuaValue;
    }
    assert.equal(walked, depth);
    assert.equal(current, 1);
    assertRoundTrips(source);
  });
});

describe("serializeLua", () => {
  it("writes hex as decimal and escapes control characters", () => {
    const out = serializeLua(parseLua('X = { 0x1F, "a\\001b" }'));
    assert.match(out, /31,/);
    assert.match(out, /"a\\001b"/);
  });

  it("writes numeric keys explicitly after a positional gap", () => {
    const out = serializeLua(parseLua("X = { 1, nil, 3 }"));
    assert.match(out, /\[3\] = 3,/);
  });

  it("ends with exactly one trailing newline", () => {
    const out = serializeLua(parseLua("X = 1"));
    assert.equal(out, "X = 1\n");
  });

  it("rejects non-finite numbers", () => {
    assert.throws(
      () => serializeLua({ variables: [{ name: "X", value: Number.POSITIVE_INFINITY }] }),
      /non-finite/,
    );
  });

  it("preserves key order through luaTableSet and cloneLuaValue", () => {
    const table = makeLuaTable();
    luaTableSet(table, "b", 1);
    luaTableSet(table, "a", 2);
    luaTableSet(table, "b", 3);
    assert.deepEqual(table.entries, [
      ["b", 3],
      ["a", 2],
    ]);
    luaTableSet(table, "a", null);
    assert.deepEqual(table.entries, [["b", 3]]);

    const clone = cloneLuaValue(makeLuaTable([["nested", makeLuaTable([["x", 1]])]])) as LuaTable;
    luaTableSet(luaTableGet(clone, "nested") as LuaTable, "x", 99);
    assert.equal(luaValueEquals(clone, makeLuaTable([["nested", makeLuaTable([["x", 99]])]])), true);
    assert.equal(luaValueEquals(clone, makeLuaTable([["nested", makeLuaTable([["x", 1]])]])), false);
  });
});
