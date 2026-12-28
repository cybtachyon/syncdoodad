import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

type NshManifest = {
  name?: unknown;
  store?: {
    locales?: Record<string, { name?: unknown }>;
  };
  linux?: {
    flatpak?: {
      finishArgs?: unknown;
    };
  };
};

// Finish-arg forms accepted by `flatpak build-finish`: value forms require
// a non-empty `=value`, bare forms take no value.
const FINISH_ARG_VALUE_PREFIXES = new Set([
  "--allow",
  "--device",
  "--deny",
  "--env",
  "--filesystem",
  "--own-name",
  "--share",
  "--socket",
  "--talk-name",
  "--unset-env",
]);
const FINISH_ARG_BARE_FORMS = new Set(["--session-bus", "--system-bus"]);

function isKnownFinishArg(arg: string): boolean {
  for (const prefix of FINISH_ARG_VALUE_PREFIXES) {
    if (arg.startsWith(`${prefix}=`)) {
      return arg.length > prefix.length + 1;
    }
  }
  return FINISH_ARG_BARE_FORMS.has(arg);
}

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

describe("nsh.json flatpak finishArgs", () => {
  const finishArgs = manifest.linux?.flatpak?.finishArgs;

  it("includes --share=network and no bare --network", () => {
    assert.ok(
      Array.isArray(finishArgs),
      "linux.flatpak.finishArgs must be an array",
    );
    assert.ok(
      finishArgs.includes("--share=network"),
      "finishArgs must include --share=network (NSH copies finishArgs verbatim into the Flatpak manifest)",
    );
    assert.ok(
      !finishArgs.includes("--network"),
      "finishArgs must not include bare --network, which flatpak build-finish rejects",
    );
  });

  it("uses only known Flatpak finish-arg forms", () => {
    assert.ok(
      Array.isArray(finishArgs),
      "linux.flatpak.finishArgs must be an array",
    );
    for (const arg of finishArgs) {
      assert.equal(typeof arg, "string", "each finishArg must be a string");
      assert.ok(
        isKnownFinishArg(arg),
        `finishArg is not a known Flatpak finish-arg form: ${JSON.stringify(arg)}`,
      );
    }
  });
});
