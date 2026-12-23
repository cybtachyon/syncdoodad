import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  findReleaseNotes,
  generateRelease,
  parseChangelogSection,
  parseGenerateArgs,
  type GitRunner,
} from "../scripts/generate.js";

const CHANGELOG = [
  "# Changelog",
  "",
  "## [Unreleased]",
  "",
  "### Added",
  "",
  "- Unreleased work.",
  "",
  "## [0.1.0] - 2026-01-02",
  "",
  "### Added",
  "",
  "- First release.",
  "",
  "## [0.0.1]",
  "",
  "- Older release.",
  "",
].join("\n");

describe("parseChangelogSection", () => {
  it("extracts a bracketed version section with a date suffix", () => {
    const body = parseChangelogSection(CHANGELOG, "0.1.0");
    assert.ok(body !== null);
    assert.match(body, /First release\./);
    assert.doesNotMatch(body, /Unreleased work/);
    assert.doesNotMatch(body, /Older release/);
  });

  it("extracts a bare heading and the Unreleased section", () => {
    assert.match(parseChangelogSection(CHANGELOG, "0.0.1") as string, /Older release\./);
    assert.match(parseChangelogSection(CHANGELOG, "Unreleased") as string, /Unreleased work\./);
  });

  it("returns null for a missing section", () => {
    assert.equal(parseChangelogSection(CHANGELOG, "9.9.9"), null);
  });
});

describe("findReleaseNotes", () => {
  it("prefers the version section over Unreleased", () => {
    assert.match(findReleaseNotes(CHANGELOG, "0.1.0") as string, /First release\./);
  });

  it("falls back to Unreleased when the version has no section", () => {
    assert.match(findReleaseNotes(CHANGELOG, "9.9.9") as string, /Unreleased work\./);
  });

  it("returns null when neither section exists", () => {
    assert.equal(findReleaseNotes("# Changelog\n\n## [0.0.1]\n\n- x\n", "9.9.9"), null);
  });
});

describe("parseGenerateArgs", () => {
  it("parses overrides and flags", () => {
    const args = parseGenerateArgs(["--version", "0.2.0", "--tag=v0.2.0", "--allow-no-notes"]);
    assert.equal(args.version, "0.2.0");
    assert.equal(args.tag, "v0.2.0");
    assert.equal(args.allowNoNotes, true);
  });

  it("rejects unknown arguments", () => {
    assert.throws(() => parseGenerateArgs(["--nope"]), /unknown argument/);
  });
});

async function fixtureRoot(changelog: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "syncdoodad-generate-"));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "syncdoodad", version: "0.1.0" }), "utf8");
  await writeFile(join(root, "CHANGELOG.md"), changelog, "utf8");
  return root;
}

const gitWithTag: GitRunner = (args) =>
  args[0] === "describe" ? "v0.1.0-2-gdeadbee" : "deadbee1234567890";

describe("generateRelease", () => {
  it("writes release.json from git describe and notes from the version section", async () => {
    const root = await fixtureRoot(CHANGELOG);
    const result = await generateRelease({ rootDir: root, gitRun: gitWithTag, builtAt: "2026-01-02T00:00:00.000Z" });
    assert.equal(result.releaseInfo.version, "0.1.0");
    assert.equal(result.releaseInfo.tag, "v0.1.0-2-gdeadbee");
    assert.equal(result.releaseInfo.commit, "deadbee1234567890");
    assert.equal(result.releaseInfo.license, "MPL-2.0");
    assert.equal(result.notesFrom, "version");
    const onDisk = JSON.parse(await readFile(result.releaseJsonPath, "utf8")) as { tag: string };
    assert.equal(onDisk.tag, "v0.1.0-2-gdeadbee");
    assert.match(await readFile(result.notesPath, "utf8"), /First release\./);
  });

  it("falls back to Unreleased notes and to v<version> when git fails", async () => {
    const root = await fixtureRoot("## [Unreleased]\n\n- Only unreleased notes.\n");
    const failing: GitRunner = () => {
      throw new Error("no git");
    };
    const result = await generateRelease({ rootDir: root, gitRun: failing });
    assert.equal(result.releaseInfo.tag, "v0.1.0");
    assert.equal(result.releaseInfo.commit, "unknown");
    assert.equal(result.notesFrom, "unreleased");
    assert.match(await readFile(result.notesPath, "utf8"), /Only unreleased notes\./);
  });

  it("fails without a matching CHANGELOG section unless --allow-no-notes", async () => {
    const root = await fixtureRoot("## [0.0.1]\n\n- Old.\n");
    await assert.rejects(() => generateRelease({ rootDir: root, gitRun: gitWithTag }), /no section for version 0\.1\.0/);
    const result = await generateRelease({ rootDir: root, gitRun: gitWithTag, allowNoNotes: true });
    assert.equal(result.notesFrom, "fallback");
    assert.equal(await readFile(result.notesPath, "utf8"), "See CHANGELOG.md\n");
  });
});
