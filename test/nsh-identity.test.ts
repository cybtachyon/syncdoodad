import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

type NshManifest = {
  name?: unknown;
  store?: {
    locales?: Record<string, { name?: unknown }>;
  };
};

const manifest = JSON.parse(
  readFileSync(new URL("../nsh.json", import.meta.url), "utf8"),
) as NshManifest;

function assertNoWhitespace(value: unknown, label: string): void {
  assert.equal(typeof value, "string", `${label} must be a string`);
  assert.ok(
    !/\s/.test(value as string),
    `${label} must contain no whitespace (NSH strips whitespace from the executable name): ${JSON.stringify(value)}`,
  );
}

describe("nsh.json identity", () => {
  it("top-level name is SyncDoodad with no whitespace", () => {
    assert.equal(manifest.name, "SyncDoodad");
    assertNoWhitespace(manifest.name, "name");
  });

  it("store locale names contain no whitespace", () => {
    for (const [locale, entry] of Object.entries(manifest.store?.locales ?? {})) {
      if (entry.name !== undefined) {
        assertNoWhitespace(entry.name, `store.locales["${locale}"].name`);
      }
    }
  });
});
