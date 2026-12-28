import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  archPackageFileName,
  buildArchPackage,
  createPkgTarZst,
  listPkgTarZst,
  parsePkgInfo,
  pkgInfoText,
  type BuildArchPackageOptions,
} from "../scripts/arch-package.js";

import { APP_ID, APP_NAME } from "./pipeline-fixture-identity.js";

async function writeFileAt(root: string, relativePath: string, contents: string | Buffer): Promise<void> {
  const path = join(root, ...relativePath.split("/"));
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, contents);
}

interface BaseFixtureOptions {
  /** Write the app tree directly under `nshDir` instead of under `nshDir/<Name>/`. */
  flat?: boolean;
  /** Where the desktop/icon/metainfo files live: inside the app tree, beside it, or nowhere. */
  share?: "nested" | "beside" | "desktop-only" | "none";
  omitBundle?: boolean;
  omitExecutable?: boolean;
  omitAppJson?: boolean;
}

/** Fixture base `nsh package --target linux` output dir. */
async function baseFixture(options: BaseFixtureOptions = {}): Promise<string> {
  const nshDir = await mkdtemp(join(tmpdir(), "syncdoodad-arch-base-"));
  const appRoot = options.flat === true ? nshDir : join(nshDir, APP_NAME);
  if (options.omitExecutable !== true) await writeFileAt(appRoot, APP_NAME, "fake linux binary");
  if (options.omitBundle !== true) await writeFileAt(appRoot, "nsh/bundle.nshc", "fake bundle");
  if (options.omitAppJson !== true) await writeFileAt(appRoot, "nsh/app.json", "{}");
  const share = options.share ?? "nested";
  const shareRoot = share === "beside" ? nshDir : appRoot;
  // `Name=Sync Doodad` is the desktop-file display name (human-facing),
  // deliberately spaced: only file/bundle identity names must be
  // whitespace-free (see test/nsh-identity.test.ts).
  if (share === "nested" || share === "beside") {
    await writeFileAt(shareRoot, `${APP_ID}.desktop`, "[Desktop Entry]\nName=Sync Doodad\n");
    await writeFileAt(shareRoot, `${APP_ID}.png`, Buffer.from("fake icon"));
    await writeFileAt(shareRoot, `${APP_ID}.metainfo.xml`, "<component />");
  } else if (options.share === "desktop-only") {
    await writeFileAt(appRoot, `${APP_ID}.desktop`, "[Desktop Entry]\nName=Sync Doodad\n");
  }
  return nshDir;
}

async function buildFrom(nshDir: string, extra: Partial<BuildArchPackageOptions> = {}) {
  const outDir = await mkdtemp(join(tmpdir(), "syncdoodad-arch-out-"));
  const outPath = join(outDir, archPackageFileName("0.1.19", "x86_64"));
  const result = await buildArchPackage({
    nshDir,
    appName: APP_NAME,
    id: APP_ID,
    version: "0.1.19",
    arch: "x86_64",
    outPath,
    ...extra,
  });
  const entries = listPkgTarZst(await readFile(outPath));
  return { result, entries, outPath };
}

describe("archPackageFileName", () => {
  it("uses the native pacman form syncdoodad-<version>-1-<arch>.pkg.tar.zst", () => {
    assert.equal(archPackageFileName("0.1.19", "x86_64"), "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst");
    assert.equal(archPackageFileName("0.1.19", "aarch64"), "syncdoodad-0.1.19-1-aarch64.pkg.tar.zst");
  });

  it("rejects an empty version and a bad arch", () => {
    assert.throws(() => archPackageFileName("", "x86_64"), /version must be non-empty/);
    assert.throws(() => archPackageFileName("0.1.19", "amd64" as never), /invalid arch/);
  });
});

describe("pkgInfoText", () => {
  it("renders defaults: pkgname syncdoodad, pkgrel 1, gtk4 + webkitgtk-6.0, MPL-2.0", () => {
    const text = pkgInfoText({ pkgver: "0.1.19", arch: "x86_64" });
    assert.match(text, /^pkgname = syncdoodad$/m);
    assert.match(text, /^pkgver = 0\.1\.19$/m);
    assert.match(text, /^pkgrel = 1$/m);
    assert.match(text, /^arch = x86_64$/m);
    assert.match(text, /^license = MPL-2\.0$/m);
    assert.match(text, /^depend = gtk4$/m);
    assert.match(text, /^depend = webkitgtk-6\.0$/m);
    assert.match(text, /^builddate = 0$/m);
    assert.match(text, /^installdate = 0$/m);
    assert.match(text, /^size = 0$/m);
  });

  it("honours aliases and overrides, and round-trips through parsePkgInfo", () => {
    const parsed = parsePkgInfo(
      pkgInfoText({
        version: "1.2.3",
        arch: "aarch64",
        pkgrel: 2,
        description: "custom description",
        depends: ["gtk4"],
        size: 42,
        builddate: 7,
      }),
    );
    assert.equal(parsed.pkgver, "1.2.3");
    assert.equal(parsed.pkgrel, "2");
    assert.equal(parsed.pkgdesc, "custom description");
    assert.deepEqual(parsed.depends, ["gtk4"]);
    assert.equal(parsed.size, 42);
    assert.equal(parsed.builddate, 7);
    assert.equal(parsed.arch, "aarch64");
  });

  it("rejects a missing version or arch", () => {
    assert.throws(() => pkgInfoText({ arch: "x86_64" }), /pkgver \(version\) is required/);
    assert.throws(() => pkgInfoText({ pkgver: "0.1.19" }), /arch is required/);
    assert.throws(() => pkgInfoText({ pkgver: "", arch: "x86_64" }), /pkgver \(version\) is required/);
  });
});

describe("createPkgTarZst / listPkgTarZst", () => {
  it("round-trips sorted entries with default modes and symlink targets", () => {
    const bytes = createPkgTarZst([
      { name: "usr/lib/app/bin", data: Buffer.from("x"), mode: 0o755 },
      { name: "usr/bin/app", linkName: "/usr/lib/app/bin" },
      { name: "usr/share/app/data.txt", data: Buffer.from("hello") },
    ]);
    const entries = listPkgTarZst(bytes);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ["usr/bin/app", "usr/lib/app/bin", "usr/share/app/data.txt"],
    );
    assert.equal(entries[0]?.typeflag, "2");
    assert.equal(entries[0]?.linkName, "/usr/lib/app/bin");
    assert.equal(entries[0]?.mode, 0o777);
    assert.equal(entries[1]?.mode, 0o755);
    assert.equal(entries[1]?.typeflag, "0");
    assert.equal(entries[2]?.mode, 0o644);
    assert.equal(entries[2]?.data.toString("utf8"), "hello");
  });
});

describe("buildArchPackage", () => {
  it("round-trip: .PKGINFO first, executable 0755, /usr/bin symlink, share entries, bundle", async () => {
    const { result, entries } = await buildFrom(await baseFixture());

    assert.equal(result.fileName, "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst");
    assert.equal(result.pkgInfo.pkgver, "0.1.19");
    assert.equal(result.pkgInfo.pkgrel, "1");
    assert.deepEqual(result.pkgInfo.depends, ["gtk4", "webkitgtk-6.0"]);
    assert.equal(result.pkgInfo.license, "MPL-2.0");
    assert.deepEqual(result.entryNames, [...result.entryNames].sort());

    assert.equal(entries[0]?.name, ".PKGINFO");
    const parsed = parsePkgInfo(entries[0]?.data.toString("utf8") ?? "");
    assert.equal(parsed.pkgname, "syncdoodad");
    assert.equal(parsed.pkgver, "0.1.19");
    assert.equal(parsed.pkgrel, "1");
    assert.equal(parsed.arch, "x86_64");
    assert.equal(parsed.license, "MPL-2.0");
    assert.deepEqual(parsed.depends, ["gtk4", "webkitgtk-6.0"]);

    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    const executable = byName.get(`usr/lib/${APP_ID}/${APP_NAME}`);
    assert.ok(executable !== undefined, "executable under usr/lib/<id>");
    assert.equal(executable.mode, 0o755);
    assert.equal(executable.data.toString("utf8"), "fake linux binary");

    const link = byName.get(`usr/bin/${APP_NAME}`);
    assert.ok(link !== undefined, "/usr/bin/<Name> symlink");
    assert.equal(link.typeflag, "2");
    assert.equal(link.linkName, `/usr/lib/${APP_ID}/${APP_NAME}`);
    assert.equal(link.mode, 0o777);

    assert.equal(byName.get(`usr/lib/${APP_ID}/nsh/bundle.nshc`)?.data.toString("utf8"), "fake bundle");
    assert.ok(byName.has(`usr/lib/${APP_ID}/nsh/app.json`));
    assert.ok(byName.has(`usr/share/applications/${APP_ID}.desktop`));
    assert.ok(byName.has(`usr/share/icons/hicolor/256x256/apps/${APP_ID}.png`));
    assert.ok(byName.has(`usr/share/metainfo/${APP_ID}.metainfo.xml`));
    // Share files are not duplicated under usr/lib/<id>.
    assert.equal(byName.has(`usr/lib/${APP_ID}/${APP_ID}.desktop`), false);

    // Reported size is the regular-file bytes, excluding .PKGINFO itself.
    const summed = entries
      .filter((entry) => entry.name !== ".PKGINFO")
      .reduce((sum, entry) => sum + entry.data.length, 0);
    assert.equal(result.size, summed);
    assert.equal(parsed.size, summed);
  });

  it("collects share files sitting beside the nested <Name>/ tree", async () => {
    const { entries } = await buildFrom(await baseFixture({ share: "beside" }));
    const names = entries.map((entry) => entry.name);
    assert.ok(names.includes(`usr/share/applications/${APP_ID}.desktop`));
    assert.ok(names.includes(`usr/share/icons/hicolor/256x256/apps/${APP_ID}.png`));
    assert.ok(names.includes(`usr/share/metainfo/${APP_ID}.metainfo.xml`));
    assert.ok(names.includes(`usr/lib/${APP_ID}/${APP_NAME}`));
  });

  it("skips a missing metainfo/icon (desktop-only base still builds)", async () => {
    const { entries } = await buildFrom(await baseFixture({ share: "desktop-only" }));
    const names = entries.map((entry) => entry.name);
    assert.ok(names.includes(`usr/share/applications/${APP_ID}.desktop`));
    assert.equal(names.some((name) => name.includes("256x256")), false);
    assert.equal(names.some((name) => name.endsWith(".metainfo.xml")), false);
  });

  it("builds from a flat base layout (executable directly under -o)", async () => {
    const { entries } = await buildFrom(await baseFixture({ flat: true, share: "nested" }));
    const names = entries.map((entry) => entry.name);
    assert.ok(names.includes(`usr/lib/${APP_ID}/${APP_NAME}`));
    assert.ok(names.includes(`usr/lib/${APP_ID}/nsh/bundle.nshc`));
    assert.ok(names.includes(`usr/share/applications/${APP_ID}.desktop`));
  });

  it("rejects an incomplete base dir: missing executable, bundle, or app.json", async () => {
    await assert.rejects(buildFrom(await baseFixture({ omitExecutable: true })), /missing required entries/);
    await assert.rejects(buildFrom(await baseFixture({ omitBundle: true })), /missing required entries.*bundle\.nshc/);
    await assert.rejects(buildFrom(await baseFixture({ omitAppJson: true })), /missing required entries.*app\.json/);
  });
});
