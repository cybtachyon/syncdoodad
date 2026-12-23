import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { VERSION } from "../src/index.js";

describe("scaffold smoke", () => {
  it("exports the expected version string", () => {
    assert.equal(VERSION, "0.1.0");
  });

  it("VERSION matches package.json", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    assert.equal(VERSION, pkg.version);
  });
});
