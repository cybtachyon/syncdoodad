import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  getConfigValue,
  parseConfigWtf,
  serializeConfigWtf,
  setConfigValue,
} from "../src/lua/index.js";

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/lua/${name}`, import.meta.url), "utf8");
}

describe("parseConfigWtf / serializeConfigWtf", () => {
  it("round-trips the Config.wtf fixture exactly", () => {
    // Checkout-agnostic: Windows checkouts with core.autocrlf may
    // materialize the fixture with CRLF, while serializeConfigWtf
    // always emits LF. Normalize the fixture to LF first (CRLF
    // handling itself is covered by the next test); the assertion
    // stays strict after normalization.
    const source = fixture("Config.wtf").replace(/\r\n?/g, "\n");
    assert.equal(serializeConfigWtf(parseConfigWtf(source)), source);
  });

  it("preserves comments, blank lines, and order", () => {
    const source = "# a comment\n\nSET gxResolution \"1920x1080\"\nSET uiScale 1.25\n\nnot a set line\n";
    const file = parseConfigWtf(source);
    assert.equal(serializeConfigWtf(file), source);
    assert.deepEqual(
      file.lines.map((line) => line.kind),
      ["raw", "raw", "set", "set", "raw", "raw"],
    );
  });

  it("normalizes CRLF line endings to LF", () => {
    const file = parseConfigWtf('SET a 1\r\nSET b 2\r\n');
    assert.equal(serializeConfigWtf(file), "SET a 1\nSET b 2\n");
  });

  it("parses quoted strings, numbers, and booleans with types", () => {
    const file = parseConfigWtf(
      'SET gxResolution "1920x1080"\nSET uiScale 1.25\nSET videoQuality 10\nSET someFlag true\nSET otherFlag false\nSET accountName "Player One"\n',
    );
    assert.equal(getConfigValue(file, "gxResolution"), "1920x1080");
    assert.equal(getConfigValue(file, "uiScale"), 1.25);
    assert.equal(getConfigValue(file, "videoQuality"), 10);
    assert.equal(getConfigValue(file, "someFlag"), true);
    assert.equal(getConfigValue(file, "otherFlag"), false);
    assert.equal(getConfigValue(file, "accountName"), "Player One");
    assert.equal(getConfigValue(file, "absent"), undefined);
  });

  it("last SET wins for duplicate keys", () => {
    const file = parseConfigWtf("SET uiScale 1.0\nSET uiScale 1.5\n");
    assert.equal(getConfigValue(file, "uiScale"), 1.5);
  });

  it("parses an empty file to no lines", () => {
    assert.deepEqual(parseConfigWtf("").lines, []);
    assert.equal(serializeConfigWtf({ lines: [] }), "");
  });
});

describe("setConfigValue", () => {
  it("updates every occurrence of an existing key", () => {
    const file = parseConfigWtf('SET gxResolution "1280x720"\nSET gxResolution "1280x720"\nSET uiScale 1.0\n');
    setConfigValue(file, "gxResolution", "1920x1080");
    assert.equal(
      serializeConfigWtf(file),
      'SET gxResolution "1920x1080"\nSET gxResolution "1920x1080"\nSET uiScale 1.0\n',
    );
  });

  it("appends new keys at the end", () => {
    const file = parseConfigWtf("SET uiScale 1.0\n");
    setConfigValue(file, "camDistanceMax", 500);
    assert.equal(serializeConfigWtf(file), "SET uiScale 1.0\nSET camDistanceMax 500\n");
  });

  it("keeps string values that look like numbers or booleans quoted", () => {
    const file = parseConfigWtf("SET uiScale 1.0\n");
    setConfigValue(file, "gxWindowedMode", "false");
    setConfigValue(file, "gxRefreshRate", "00000000");
    assert.equal(
      serializeConfigWtf(file),
      'SET uiScale 1.0\nSET gxWindowedMode "false"\nSET gxRefreshRate "00000000"\n',
    );
  });

  it("round-trips set values through parse again", () => {
    const file = parseConfigWtf('SET gxResolution "1920x1080"\n');
    setConfigValue(file, "gxResolution", "2560x1440");
    const reparsed = parseConfigWtf(serializeConfigWtf(file));
    assert.equal(getConfigValue(reparsed, "gxResolution"), "2560x1440");
  });
});
