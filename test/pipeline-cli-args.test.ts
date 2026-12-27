import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { forEachFlag } from "../scripts/cli-args.js";

describe("forEachFlag", () => {
  it("yields --flag value and --flag=value forms in order", () => {
    const seen: Array<[string, string]> = [];
    forEachFlag(["--alpha", "1", "--beta=2", "--gamma", "3"], (flag) => {
      seen.push([flag.name, flag.takeValue()]);
    });
    assert.deepEqual(seen, [
      ["--alpha", "1"],
      ["--beta", "2"],
      ["--gamma", "3"],
    ]);
  });

  it("reports hasInlineValue and leaves boolean flags unconsumed", () => {
    const seen: Array<{ name: string; inline: boolean }> = [];
    forEachFlag(["--verbose", "--out=x", "--keep"], (flag) => {
      seen.push({ name: flag.name, inline: flag.hasInlineValue });
      assert.equal(flag.raw, flag.hasInlineValue ? `${flag.name}=x` : flag.name);
    });
    assert.deepEqual(seen, [
      { name: "--verbose", inline: false },
      { name: "--out", inline: true },
      { name: "--keep", inline: false },
    ]);
  });

  it("throws when a valued flag has no following token", () => {
    assert.throws(
      () => forEachFlag(["--out"], (flag) => flag.takeValue()),
      /--out requires a value/,
    );
  });

  it("does nothing for empty argv", () => {
    let calls = 0;
    forEachFlag([], () => calls++);
    assert.equal(calls, 0);
  });
});
