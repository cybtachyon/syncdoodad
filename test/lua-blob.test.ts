import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { InvalidArgumentError } from "../src/core/errors.js";
import {
  extractKeys,
  luaValueEquals,
  parseLua,
  patchKeys,
  type LuaTable,
  type LuaValue,
  type StagingBlob,
} from "../src/lua/index.js";

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/lua/${name}`, import.meta.url), "utf8");
}

const fixedOptions = { exportedAt: "2026-12-22T00:00:00.000Z", machineId: "test-machine-1" };

function blobFrom(source: string, vars: string[]): StagingBlob {
  return extractKeys(source, vars, fixedOptions);
}

function tableValue(file: ReturnType<typeof parseLua>, name: string): LuaTable {
  const assignment = file.variables.find((entry) => entry.name === name);
  assert.ok(assignment, `expected variable ${name}`);
  assert.ok(typeof assignment.value === "object" && assignment.value !== null && "entries" in assignment.value);
  return assignment.value as LuaTable;
}

function getIn(table: LuaTable, ...keys: (string | number)[]): LuaValue | undefined {
  let current: LuaValue = table;
  for (const key of keys) {
    if (typeof current !== "object" || current === null || !("entries" in current)) return undefined;
    current = (current as LuaTable).entries.find(([entryKey]) => entryKey === key)?.[1] as LuaValue;
  }
  return current;
}

describe("extractKeys", () => {
  it("stages only the requested variables present in the source", () => {
    const blob = blobFrom(fixture("auctionator.lua"), ["AuctionatorDB", "MissingVar", "AuctionatorOptions"]);
    assert.equal(blob.format, "syncdoodad/lua-blob@1");
    assert.equal(blob.exportedAt, fixedOptions.exportedAt);
    assert.equal(blob.machineId, fixedOptions.machineId);
    assert.deepEqual(Object.keys(blob.variables), ["AuctionatorDB", "AuctionatorOptions"]);
    assert.deepEqual(blob.missing, ["MissingVar"]);
  });

  it("reports every missing variable without erroring and de-duplicates requests", () => {
    const blob = blobFrom("A = 1\n", ["Nope", "Nope", "AlsoNope"]);
    assert.deepEqual(blob.missing, ["Nope", "AlsoNope"]);
    assert.deepEqual(blob.variables, {});
  });

  it("defaults machineId to the machine context (SYNC_DOODAD_MACHINE_ID wins verbatim)", () => {
    const previous = process.env.SYNC_DOODAD_MACHINE_ID;
    process.env.SYNC_DOODAD_MACHINE_ID = "env-machine-99";
    try {
      const blob = extractKeys("A = 1\n", ["A"], { exportedAt: "2026-01-01T00:00:00.000Z" });
      assert.equal(blob.machineId, "env-machine-99");
    } finally {
      if (previous === undefined) delete process.env.SYNC_DOODAD_MACHINE_ID;
      else process.env.SYNC_DOODAD_MACHINE_ID = previous;
    }
  });

  it("stamps an ISO-8601 exportedAt by default", () => {
    const blob = extractKeys("A = 1\n", ["A"]);
    assert.match(blob.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe("patchKeys", () => {
  it("deep-merges tables: blob wins shared scalars, blob-only keys added, target-only preserved", () => {
    const target = 'A = { keep = 1, shared = "local", nested = { x = 1, y = 2 } }\n';
    const incoming = blobFrom('A = { shared = "incoming", added = 3, nested = { y = 20, z = 30 } }\n', ["A"]);
    const result = patchKeys(target, incoming);
    assert.equal(result.changed, true);
    assert.deepEqual(result.preservedPaths, []);
    const merged = tableValue(parseLua(result.source), "A");
    assert.equal(getIn(merged, "keep"), 1);
    assert.equal(getIn(merged, "shared"), "incoming");
    assert.equal(getIn(merged, "added"), 3);
    assert.equal(getIn(merged, "nested", "x"), 1);
    assert.equal(getIn(merged, "nested", "y"), 20);
    assert.equal(getIn(merged, "nested", "z"), 30);
  });

  it("appends blob-only top-level variables and replaces on type change", () => {
    const target = "A = { x = 1 }\n";
    const incoming = blobFrom('A = "now a string"\nB = { fresh = true }\n', ["A", "B"]);
    const merged = parseLua(patchKeys(target, incoming).source);
    assert.equal(merged.variables.find((entry) => entry.name === "A")?.value, "now a string");
    assert.deepEqual(
      merged.variables.map((entry) => entry.name),
      ["A", "B"],
    );
  });

  it("keeps local movers under ElvDB.profiles.*.movers and records concrete paths", () => {
    const target = fixture("elvui.lua");
    const incomingSource = target
      .replace('["x"] = 12', '["x"] = 999')
      .replace('["y"] = -40', '["y"] = 999')
      .replace('["scale"] = 1.1', '["scale"] = 2.5');
    const incoming = blobFrom(incomingSource, ["ElvDB"]);
    const result = patchKeys(target, incoming, ["ElvDB.profiles.*.movers"]);
    assert.equal(result.changed, true);
    assert.deepEqual(result.preservedPaths, [
      "ElvDB.profiles.Default.movers",
      "ElvDB.profiles.Alternate.movers",
    ]);
    const merged = tableValue(parseLua(result.source), "ElvDB");
    assert.equal(getIn(merged, "profiles", "Default", "movers", "Minimap", "x"), 12);
    assert.equal(getIn(merged, "profiles", "Alternate", "movers", "Minimap", "y"), 64);
    // Non-ignored blob values still merge.
    assert.equal(getIn(merged, "profiles", "Default", "bags", "scale"), 2.5);
  });

  it("does not let * cross segments: ElvDB.*.movers must not match nested profiles", () => {
    const target = fixture("elvui.lua");
    const incomingSource = target.replace('["x"] = 12', '["x"] = 999');
    const incoming = blobFrom(incomingSource, ["ElvDB"]);
    const result = patchKeys(target, incoming, ["ElvDB.*.movers"]);
    assert.deepEqual(result.preservedPaths, []);
    const merged = tableValue(parseLua(result.source), "ElvDB");
    assert.equal(getIn(merged, "profiles", "Default", "movers", "Minimap", "x"), 999);
  });

  it("preserves a whole subtree when the pattern matches its root", () => {
    const target = "A = { b = { x = 1 }, c = 1 }\n";
    const incoming = blobFrom("A = { b = { x = 2 }, c = 2 }\n", ["A"]);
    const result = patchKeys(target, incoming, ["A.b"]);
    assert.deepEqual(result.preservedPaths, ["A.b"]);
    const merged = tableValue(parseLua(result.source), "A");
    assert.equal(getIn(merged, "b", "x"), 1);
    assert.equal(getIn(merged, "c"), 2);
  });

  it("matches numeric key segments in ignore paths", () => {
    const target = "A = { [1] = { movers = { x = 1 } }, [2] = { movers = { x = 2 } } }\n";
    const incoming = blobFrom("A = { [1] = { movers = { x = 9 } }, [2] = { movers = { x = 8 } } }\n", ["A"]);
    const result = patchKeys(target, incoming, ["A.1.movers"]);
    assert.deepEqual(result.preservedPaths, ["A.1.movers"]);
    const merged = tableValue(parseLua(result.source), "A");
    assert.equal(getIn(merged, 1, "movers", "x"), 1);
    assert.equal(getIn(merged, 2, "movers", "x"), 8);
  });

  it("never imports blob-only values at ignored paths", () => {
    const target = "ElvDB = { profiles = { Default = {} } }\n";
    const incoming = blobFrom(
      'ElvDB = { profiles = { Default = { movers = { Minimap = { x = 5 } } }, Other = { movers = { x = 1 } } } }\n',
      ["ElvDB"],
    );
    const result = patchKeys(target, incoming, ["ElvDB.profiles.*.movers"]);
    const merged = tableValue(parseLua(result.source), "ElvDB");
    assert.equal(getIn(merged, "profiles", "Default", "movers"), undefined);
    // The whole new profile is not an ignored path, so it is added.
    assert.equal(getIn(merged, "profiles", "Other", "movers", "x"), 1);
    assert.deepEqual(result.preservedPaths, []);
  });

  it("returns the original source verbatim when nothing changes", () => {
    const target = "-- keep this comment\nA = { x = 1 }\n";
    const incoming = blobFrom("A = { x = 1 }\n", ["A"]);
    const result = patchKeys(target, incoming);
    assert.equal(result.changed, false);
    assert.equal(result.source, target);
  });

  it("still reports preservedPaths when an ignored path is the only difference", () => {
    const target = "A = { b = { x = 1 } }\n";
    const incoming = blobFrom("A = { b = { x = 2 } }\n", ["A"]);
    const result = patchKeys(target, incoming, ["A.b"]);
    assert.equal(result.changed, false);
    assert.deepEqual(result.preservedPaths, ["A.b"]);
    assert.equal(result.source, target);
  });

  it("does not mutate the incoming blob", () => {
    const incoming = blobFrom("A = { x = 2, fresh = { y = 1 } }\n", ["A"]);
    const before = JSON.stringify(incoming);
    patchKeys("A = { x = 1 }\n", incoming);
    assert.equal(JSON.stringify(incoming), before);
  });

  it("rejects wrong blob formats and malformed ignore paths", () => {
    const good = blobFrom("A = 1\n", ["A"]);
    assert.throws(
      () => patchKeys("A = 1\n", { ...good, format: "other@9" as StagingBlob["format"] }),
      InvalidArgumentError,
    );
    assert.throws(() => patchKeys("A = 1\n", good, ["A..b"]), InvalidArgumentError);
    assert.throws(() => patchKeys("A = 1\n", good, [""]), InvalidArgumentError);
  });

  it("merged values deep-equal a hand-written expectation", () => {
    const target = fixture("auctionator.lua");
    const incoming = blobFrom(
      'AuctionatorDB = { ["config"] = { ["showPrices"] = false, ["newOption"] = "on" } }\n',
      ["AuctionatorDB"],
    );
    const result = patchKeys(target, incoming);
    const merged = tableValue(parseLua(result.source), "AuctionatorDB");
    const config = getIn(merged, "config") as LuaTable;
    assert.equal(luaValueEquals(config.entries[0]?.[1] as LuaValue, false), true);
    assert.equal(getIn(merged, "config", "showPrices"), false);
    assert.equal(getIn(merged, "config", "newOption"), "on");
    assert.equal(getIn(merged, "config", "scanDelay"), 2);
  });
});
