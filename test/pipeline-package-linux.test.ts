import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { describe, it } from "node:test";

import { listPkgTarZst, parsePkgInfo } from "../scripts/arch-package.js";
import {
  canonicalArtifactFileName,
  cleanStaleLinuxArtifacts,
  debArchFor,
  DEFAULT_PACKAGE_LINUX_FORMATS,
  findSingleArtifactByExtension,
  formatExtension,
  isPackageLinuxArch,
  isPackageLinuxFormat,
  packageLinux,
  parsePackageLinuxArgs,
  parsePackageLinuxFormats,
  rpmArchFor,
  validateBaseOutputEntries,
  type CommandRunner,
  type PackageLinuxDeps,
  type PackageLinuxFormat,
  type PackageLinuxOptions,
} from "../scripts/package-linux.js";
import { sha256Hex } from "../scripts/syncthing-fetch.js";

const APP_NAME = "Sync Doodad";
const APP_ID = "com.cybtachyon.syncdoodad";

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function argValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/** Fixture repo root: dist/release.json (major.minor.patch) + nsh.json name/id. */
async function fixtureRoot(version = "0.1.0"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "syncdoodad-package-linux-"));
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "release.json"), JSON.stringify({ version }, null, 2), "utf8");
  await writeFile(join(root, "nsh.json"), JSON.stringify({ name: APP_NAME, id: APP_ID }, null, 2), "utf8");
  return root;
}

interface RecordedCall {
  command: string;
  args: readonly string[];
  cwd: string | undefined;
}

interface FakeNshOptions {
  /** deb arch token the fake NSH writes (x86_64 -> amd64, aarch64 -> arm64). */
  debArch?: "amd64" | "arm64";
  /** rpm arch token the fake NSH writes. */
  rpmArch?: "x86_64" | "aarch64";
  /** Omit `nsh/bundle.nshc` from the base (tar.gz) output. */
  omitBundle?: boolean;
  /** Omit the `<Name>.tar.gz` archive from the base output. */
  omitTarGz?: boolean;
  /** Write only `flatpak/<id>.yml`, no `.flatpak` bundle. */
  flatpakManifestOnly?: boolean;
  /** How many `.deb` files the fake NSH writes for `--format deb`. */
  debCount?: 0 | 1 | 2;
}

/** What the fake `nsh package` writes into its `-o` dir, per `--format`. */
function fakeNshWrite(outDir: string, args: readonly string[], options: FakeNshOptions): void {
  mkdirSync(outDir, { recursive: true });
  const format = argValue(args, "--format");
  const version = argValue(args, "--app-version") ?? "0.1.19";
  switch (format) {
    case undefined: {
      const appDir = join(outDir, APP_NAME);
      mkdirSync(join(appDir, "nsh"), { recursive: true });
      writeFileSync(join(appDir, APP_NAME), "fake linux binary", "utf8");
      if (options.omitBundle !== true) {
        writeFileSync(join(appDir, "nsh", "bundle.nshc"), "fake bundle", "utf8");
      }
      writeFileSync(join(appDir, "nsh", "app.json"), "{}", "utf8");
      writeFileSync(join(appDir, `${APP_ID}.desktop`), "[Desktop Entry]\n", "utf8");
      writeFileSync(join(appDir, `${APP_ID}.png`), "fake icon", "utf8");
      writeFileSync(join(appDir, `${APP_ID}.metainfo.xml`), "<component />", "utf8");
      if (options.omitTarGz !== true) {
        writeFileSync(join(outDir, `${APP_NAME}.tar.gz`), "fake tar.gz", "utf8");
      }
      break;
    }
    case "appimage":
      writeFileSync(join(outDir, `${APP_NAME}.AppImage`), "fake AppImage", "utf8");
      break;
    case "flatpak": {
      mkdirSync(join(outDir, "flatpak"), { recursive: true });
      writeFileSync(join(outDir, "flatpak", `${APP_ID}.yml`), "id: fake\n", "utf8");
      if (options.flatpakManifestOnly !== true) {
        writeFileSync(join(outDir, `${APP_NAME}.flatpak`), "fake flatpak bundle", "utf8");
      }
      break;
    }
    case "deb": {
      const debArch = options.debArch ?? "amd64";
      const count = options.debCount ?? 1;
      if (count >= 1) writeFileSync(join(outDir, `syncdoodad_${version}_${debArch}.deb`), "fake deb", "utf8");
      if (count === 2) writeFileSync(join(outDir, `syncdoodad_0.0.1_${debArch}.deb`), "second deb", "utf8");
      if (count === 0) writeFileSync(join(outDir, "notes.txt"), "no deb here", "utf8");
      break;
    }
    case "rpm":
      writeFileSync(join(outDir, `syncdoodad-${version}-1.${options.rpmArch ?? "x86_64"}.rpm`), "fake rpm", "utf8");
      break;
    default:
      throw new Error(`fake nsh: unexpected --format ${JSON.stringify(format)}`);
  }
}

function fakeRunner(options: FakeNshOptions = {}): { run: CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const run: CommandRunner = (command, args, runOptions = {}) => {
    calls.push({ command, args, cwd: runOptions.cwd });
    if (command !== "nsh") throw new Error(`fake runner: unexpected command ${JSON.stringify(command)}`);
    const outDir = argValue(args, "-o");
    assert.ok(outDir !== undefined && outDir !== "", "fake nsh: missing -o output dir");
    fakeNshWrite(outDir, args, options);
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}

function gitRunnerReturning(count: string, seen: Array<readonly string[]> = []): (args: readonly string[]) => string {
  return (args) => {
    seen.push(args);
    return count;
  };
}

/** Default `packageLinux` options for a fixture root, with overrides. */
function packageOptions(root: string, extra: Partial<PackageLinuxOptions> = {}): PackageLinuxOptions {
  return { rootDir: root, arch: "x86_64", outDir: "release", nshOut: ".nsh/out", ...extra };
}

/** Deps that make packageLinux hermetic: linux, fake run/git, no real env. */
function fakeDeps(
  runner: ReturnType<typeof fakeRunner>,
  gitCount = "19",
  extra: Partial<PackageLinuxDeps> = {},
): PackageLinuxDeps {
  return {
    run: runner.run,
    gitRun: gitRunnerReturning(gitCount),
    platform: "linux",
    ...extra,
  };
}

describe("parsePackageLinuxArgs", () => {
  it("uses defaults, with arch in the default format set", () => {
    const parsed = parsePackageLinuxArgs([]);
    assert.equal(parsed.outDir, "release");
    assert.equal(parsed.nshOut, ".nsh/out");
    assert.equal(parsed.keepNshOut, false);
    assert.equal(parsed.entry, undefined);
    assert.deepEqual(parsed.formats, [...DEFAULT_PACKAGE_LINUX_FORMATS]);
    assert.ok(DEFAULT_PACKAGE_LINUX_FORMATS.includes("arch"));
    assert.deepEqual(DEFAULT_PACKAGE_LINUX_FORMATS, ["tar.gz", "appimage", "flatpak", "deb", "rpm", "arch"]);
    // Default arch follows the host (x64 -> x86_64, arm64 -> aarch64).
    if (process.arch === "x64") assert.equal(parsed.arch, "x86_64");
    else if (process.arch === "arm64") assert.equal(parsed.arch, "aarch64");
    else assert.ok(isPackageLinuxArch(parsed.arch));
  });

  it("parses --arch/--formats/--out-dir/--nsh-out/--entry/--keep-nsh-out", () => {
    const parsed = parsePackageLinuxArgs([
      "--arch",
      "aarch64",
      "--formats",
      "tar.gz,appimage",
      "--out-dir",
      "dist-release",
      "--nsh-out",
      "tmp/nsh",
      "--entry",
      "app/App.tsx",
      "--keep-nsh-out",
    ]);
    assert.deepEqual(parsed, {
      arch: "aarch64",
      formats: ["tar.gz", "appimage"],
      outDir: "dist-release",
      nshOut: "tmp/nsh",
      entry: "app/App.tsx",
      keepNshOut: true,
    });
  });

  it("parses --flag=value forms", () => {
    const parsed = parsePackageLinuxArgs(["--arch=x86_64", "--formats=deb,rpm", "--out-dir=release", "--nsh-out=.nsh/out"]);
    assert.equal(parsed.arch, "x86_64");
    assert.deepEqual(parsed.formats, ["deb", "rpm"]);
    assert.equal(parsed.outDir, "release");
    assert.equal(parsed.nshOut, ".nsh/out");
  });

  it("accumulates repeated --formats and de-duplicates", () => {
    const parsed = parsePackageLinuxArgs(["--formats", "tar.gz,deb", "--formats", "appimage,tar.gz"]);
    assert.deepEqual(parsed.formats, ["tar.gz", "deb", "appimage"]);
  });

  it("rejects a bad arch", () => {
    assert.throws(() => parsePackageLinuxArgs(["--arch", "x64"]), /invalid --arch/);
    assert.throws(() => parsePackageLinuxArgs(["--arch", "amd64"]), /invalid --arch/);
  });

  it("rejects a bad format", () => {
    assert.throws(() => parsePackageLinuxArgs(["--formats", "tar.gz,msi"]), /invalid --formats.*unknown format "msi"/);
    assert.throws(() => parsePackageLinuxFormats(""), /invalid --formats.*unknown format/);
    assert.throws(() => parsePackageLinuxFormats("tar.gz,,deb"), /invalid --formats.*unknown format/);
  });

  it("rejects unknown flags, including --version/--build", () => {
    assert.throws(() => parsePackageLinuxArgs(["--version", "0.1.19"]), /unknown argument/);
    assert.throws(() => parsePackageLinuxArgs(["--build", "10019"]), /unknown argument/);
    assert.throws(() => parsePackageLinuxArgs(["--frobnicate"]), /unknown argument/);
    assert.throws(() => parsePackageLinuxArgs(["--flatpak-manifest-ok"]), /unknown argument/);
  });

  it("rejects missing values", () => {
    assert.throws(() => parsePackageLinuxArgs(["--arch"]), /--arch requires a value/);
    assert.throws(() => parsePackageLinuxArgs(["--formats"]), /--formats requires a value/);
    assert.throws(() => parsePackageLinuxArgs(["--out-dir"]), /--out-dir requires a value/);
    assert.throws(() => parsePackageLinuxArgs(["--nsh-out"]), /--nsh-out requires a value/);
    assert.throws(() => parsePackageLinuxArgs(["--entry"]), /--entry requires a value/);
  });
});

describe("naming helpers", () => {
  it("maps arch tokens for deb and rpm", () => {
    assert.equal(debArchFor("x86_64"), "amd64");
    assert.equal(debArchFor("aarch64"), "arm64");
    assert.equal(rpmArchFor("x86_64"), "x86_64");
    assert.equal(rpmArchFor("aarch64"), "aarch64");
  });

  it("builds canonical file names: canonical except native deb/rpm/arch", () => {
    assert.equal(canonicalArtifactFileName("tar.gz", "0.1.19", "x86_64"), "syncdoodad-0.1.19-linux-x86_64.tar.gz");
    assert.equal(canonicalArtifactFileName("appimage", "0.1.19", "x86_64"), "syncdoodad-0.1.19-linux-x86_64.AppImage");
    assert.equal(canonicalArtifactFileName("flatpak", "0.1.19", "x86_64"), "syncdoodad-0.1.19-linux-x86_64.flatpak");
    assert.equal(canonicalArtifactFileName("deb", "0.1.19", "x86_64"), "syncdoodad_0.1.19_amd64.deb");
    assert.equal(canonicalArtifactFileName("rpm", "0.1.19", "x86_64"), "syncdoodad-0.1.19-1.x86_64.rpm");
    assert.equal(canonicalArtifactFileName("arch", "0.1.19", "x86_64"), "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst");
    assert.equal(canonicalArtifactFileName("deb", "0.1.19", "aarch64"), "syncdoodad_0.1.19_arm64.deb");
    assert.equal(canonicalArtifactFileName("rpm", "0.1.19", "aarch64"), "syncdoodad-0.1.19-1.aarch64.rpm");
    assert.equal(canonicalArtifactFileName("arch", "0.1.19", "aarch64"), "syncdoodad-0.1.19-1-aarch64.pkg.tar.zst");
  });

  it("reports discovery extensions and arch/format predicates", () => {
    assert.equal(formatExtension("tar.gz"), ".tar.gz");
    assert.equal(formatExtension("appimage"), ".AppImage");
    assert.equal(formatExtension("flatpak"), ".flatpak");
    assert.equal(formatExtension("deb"), ".deb");
    assert.equal(formatExtension("rpm"), ".rpm");
    assert.equal(formatExtension("arch"), ".pkg.tar.zst");
    assert.equal(isPackageLinuxArch("x86_64"), true);
    assert.equal(isPackageLinuxArch("aarch64"), true);
    assert.equal(isPackageLinuxArch("x64"), false);
    assert.equal(isPackageLinuxFormat("arch"), true);
    assert.equal(isPackageLinuxFormat("msi"), false);
  });

  it("findSingleArtifactByExtension picks one, case-insensitively, and rejects zero/two", () => {
    assert.equal(findSingleArtifactByExtension(["a.txt", "sub/Sync Doodad.DEB"], ".deb", "deb"), "sub/Sync Doodad.DEB");
    assert.throws(() => findSingleArtifactByExtension(["a.txt"], ".deb", "deb"), /expected exactly one \*\.deb file, found none/);
    assert.throws(
      () => findSingleArtifactByExtension(["a.deb", "b.deb"], ".deb", "deb"),
      /expected exactly one \*\.deb file, found 2/,
    );
  });

  it("validateBaseOutputEntries accepts nested and flat layouts, rejects a missing bundle", () => {
    validateBaseOutputEntries([`${APP_NAME}/${APP_NAME}`, `${APP_NAME}/nsh/bundle.nshc`, `${APP_NAME}/nsh/app.json`], APP_NAME);
    validateBaseOutputEntries([APP_NAME, "nsh/bundle.nshc", "nsh/app.json"], APP_NAME);
    assert.throws(
      () => validateBaseOutputEntries([`${APP_NAME}/${APP_NAME}`, `${APP_NAME}/nsh/app.json`], APP_NAME),
      /missing required entries.*nsh\/bundle\.nshc/,
    );
  });
});

describe("packageLinux (fake nsh)", () => {
  it("derives --app-version 0.1.19 --build 10019 from dist/release.json 0.1.0 + git count 19", async () => {
    const root = await fixtureRoot("0.1.0");
    const runner = fakeRunner();
    const gitArgs: Array<readonly string[]> = [];
    const result = await packageLinux(packageOptions(root), {
      run: runner.run,
      gitRun: gitRunnerReturning("19", gitArgs),
      platform: "linux",
    });

    assert.deepEqual(gitArgs, [["rev-list", "--count", "HEAD"]]);
    assert.equal(result.version, "0.1.19");
    assert.equal(result.build, 10019);
    assert.equal(result.major, 0);
    assert.equal(result.minor, 1);
    assert.equal(result.patch, 19);
    assert.equal(result.appName, APP_NAME);
    assert.equal(result.appId, APP_ID);
    assert.equal(result.arch, "x86_64");
    for (const call of runner.calls) {
      assert.equal(call.command, "nsh");
      assert.equal(call.cwd, resolve(root));
      assert.equal(argValue(call.args, "--target"), "linux");
      assert.equal(argValue(call.args, "--app-version"), "0.1.19");
      assert.equal(argValue(call.args, "--build"), "10019");
    }
  });

  it("happy path: all default formats, canonical renames, native deb/rpm, SHA256SUMS, nsh-out cleaned", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    const result = await packageLinux(packageOptions(root), fakeDeps(runner));

    // One nsh invocation per NSH format (arch is built locally); tar.gz has no --format.
    assert.equal(runner.calls.length, 5);
    assert.deepEqual(
      runner.calls.map((call) => argValue(call.args, "--format")),
      [undefined, "appimage", "flatpak", "deb", "rpm"],
    );
    assert.deepEqual(
      runner.calls.map((call) => basename(argValue(call.args, "-o") ?? "")),
      ["linux-tar.gz", "linux-appimage", "linux-flatpak", "linux-deb", "linux-rpm"],
    );
    assert.deepEqual(
      result.artifacts.map((artifact) => artifact.format),
      ["tar.gz", "appimage", "flatpak", "deb", "rpm", "arch"],
    );

    const releaseDir = join(root, "release");
    const expected: Record<PackageLinuxFormat, string> = {
      "tar.gz": join(releaseDir, "syncdoodad-0.1.19-linux-x86_64.tar.gz"),
      appimage: join(releaseDir, "syncdoodad-0.1.19-linux-x86_64.AppImage"),
      flatpak: join(releaseDir, "syncdoodad-0.1.19-linux-x86_64.flatpak"),
      deb: join(releaseDir, "syncdoodad_0.1.19_amd64.deb"),
      rpm: join(releaseDir, "syncdoodad-0.1.19-1.x86_64.rpm"),
      arch: join(releaseDir, "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst"),
    };
    assert.deepEqual(result.artifactsByFormat, expected);
    assert.equal(result.tarGzPath, expected["tar.gz"]);
    assert.equal(result.appImagePath, expected.appimage);
    assert.equal(result.flatpakPath, expected.flatpak);
    assert.equal(result.debPath, expected.deb);
    assert.equal(result.rpmPath, expected.rpm);
    assert.equal(result.archPath, expected.arch);
    assert.equal(await readFile(expected.deb, "utf8"), "fake deb");
    assert.equal(await readFile(expected.rpm, "utf8"), "fake rpm");

    // SHA256SUMS covers every published artifact, with matching hashes.
    const sums = await readFile(result.sha256sumsPath, "utf8");
    const entries = sums.trim().split("\n").map((line) => line.split(/\s+/));
    assert.deepEqual(
      entries.map(([, name]) => name).sort(),
      Object.values(expected)
        .map((path) => basename(path))
        .sort(),
    );
    for (const [hash, name] of entries) {
      assert.equal(hash, sha256Hex(await readFile(join(releaseDir, name as string))));
    }

    // The built Arch package is a real, readable pkg.tar.zst.
    const archEntries = listPkgTarZst(await readFile(expected.arch));
    assert.equal(archEntries[0]?.name, ".PKGINFO");
    assert.equal(parsePkgInfo(archEntries[0]?.data.toString("utf8") ?? "").pkgver, "0.1.19");

    assert.equal(await pathExists(result.nshOutDir), false);
  });

  it("--keep-nsh-out preserves the staging dir", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    const result = await packageLinux(packageOptions(root, { keepNshOut: true }), fakeDeps(runner));
    assert.equal(await pathExists(result.nshOutDir), true);
    assert.equal(await pathExists(join(result.nshOutDir, "linux-tar.gz", `${APP_NAME}.tar.gz`)), true);
  });

  it("arch-only: runs the base nsh package once and publishes only the .pkg.tar.zst", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    const result = await packageLinux(packageOptions(root, { formats: ["arch"] }), fakeDeps(runner));
    assert.equal(runner.calls.length, 1);
    assert.equal(argValue(runner.calls[0]?.args ?? [], "--format"), undefined);
    assert.deepEqual(result.artifacts, [
      { format: "arch", path: join(root, "release", "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst") },
    ]);
    assert.equal(result.tarGzPath, undefined);
    assert.equal(result.archPath, join(root, "release", "syncdoodad-0.1.19-1-x86_64.pkg.tar.zst"));
    assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-linux-x86_64.tar.gz")), false);
  });

  it("forwards --entry as a positional argument", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    await packageLinux(packageOptions(root, { formats: ["tar.gz"], entry: "app/App.tsx" }), fakeDeps(runner));
    assert.equal(runner.calls[0]?.args[runner.calls[0]?.args.length - 1], "app/App.tsx");
  });

  it("aarch64: native deb/rpm and Arch names use arm64/aarch64 tokens", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ debArch: "arm64", rpmArch: "aarch64" });
    const result = await packageLinux(
      packageOptions(root, { arch: "aarch64", formats: ["deb", "rpm", "arch"] }),
      fakeDeps(runner),
    );
    assert.equal(result.debPath, join(root, "release", "syncdoodad_0.1.19_arm64.deb"));
    assert.equal(result.rpmPath, join(root, "release", "syncdoodad-0.1.19-1.aarch64.rpm"));
    assert.equal(result.archPath, join(root, "release", "syncdoodad-0.1.19-1-aarch64.pkg.tar.zst"));
  });

  it("flatpak manifest only: fails naming flatpak-builder and publishes nothing", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ flatpakManifestOnly: true });
    await assert.rejects(packageLinux(packageOptions(root), fakeDeps(runner)), /flatpak-builder/);
    // No partial publish: earlier formats (tar.gz, appimage) are not published either.
    assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-linux-x86_64.tar.gz")), false);
    assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-linux-x86_64.AppImage")), false);
    assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-linux-x86_64.flatpak")), false);
  });

  it("rejects a non-linux host platform without running nsh", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    await assert.rejects(
      packageLinux(packageOptions(root), { run: runner.run, gitRun: gitRunnerReturning("19"), platform: "win32" }),
      /Linux-only/,
    );
    assert.equal(runner.calls.length, 0);
  });

  it("rejects a base output missing nsh/bundle.nshc", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ omitBundle: true });
    await assert.rejects(
      packageLinux(packageOptions(root, { formats: ["tar.gz"] }), fakeDeps(runner)),
      /missing required entries.*nsh\/bundle\.nshc/,
    );
  });

  it("rejects a base output missing its .tar.gz", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ omitTarGz: true });
    await assert.rejects(
      packageLinux(packageOptions(root, { formats: ["tar.gz"] }), fakeDeps(runner)),
      /expected exactly one \*\.tar\.gz file, found none/,
    );
  });

  it("rejects zero .deb files", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ debCount: 0 });
    await assert.rejects(
      packageLinux(packageOptions(root, { formats: ["deb"] }), fakeDeps(runner)),
      /expected exactly one \*\.deb file, found none/,
    );
  });

  it("rejects two .deb files", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ debCount: 2 });
    await assert.rejects(
      packageLinux(packageOptions(root, { formats: ["deb"] }), fakeDeps(runner)),
      /expected exactly one \*\.deb file, found 2/,
    );
  });

  it("removes stale same-arch artifacts (native and canonical) but keeps other arches", async () => {
    const root = await fixtureRoot();
    const releaseDir = join(root, "release");
    mkdirSync(releaseDir, { recursive: true });
    const staleSameArch = [
      "syncdoodad_0.1.0_amd64.deb",
      "syncdoodad-0.1.0-1.x86_64.rpm",
      "syncdoodad-0.1.0-1-x86_64.pkg.tar.zst",
      "syncdoodad-0.1.0-linux-x86_64.tar.gz",
      "syncdoodad-0.1.0-linux-x86_64.AppImage",
      "syncdoodad-0.1.0-linux-x86_64.flatpak",
    ];
    const keepOtherArch = [
      "syncdoodad_0.1.0_arm64.deb",
      "syncdoodad-0.1.0-1.aarch64.rpm",
      "syncdoodad-0.1.0-1-aarch64.pkg.tar.zst",
      "syncdoodad-0.1.0-linux-aarch64.tar.gz",
      "unrelated.txt",
    ];
    for (const name of [...staleSameArch, ...keepOtherArch]) {
      writeFileSync(join(releaseDir, name), "stale", "utf8");
    }
    writeFileSync(join(releaseDir, "SHA256SUMS"), `${"a".repeat(64)}  syncdoodad_0.1.0_amd64.deb\n`, "utf8");

    const result = await packageLinux(packageOptions(root), fakeDeps(fakeRunner()));

    for (const name of staleSameArch) assert.equal(await pathExists(join(releaseDir, name)), false, name);
    for (const name of keepOtherArch) assert.equal(await pathExists(join(releaseDir, name)), true, name);
    const sums = await readFile(result.sha256sumsPath, "utf8");
    assert.equal(sums.includes("0.1.0"), false);
  });
});

describe("cleanStaleLinuxArtifacts", () => {
  it("removes same-arch artifacts in both naming families, leaves other arches alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "syncdoodad-clean-stale-"));
    const names = [
      "syncdoodad-0.1.0-linux-x86_64.tar.gz",
      "syncdoodad_0.1.0_amd64.deb",
      "syncdoodad-0.1.0-1.x86_64.rpm",
      "syncdoodad-0.1.0-1-x86_64.pkg.tar.zst",
      "syncdoodad-0.1.0-linux-aarch64.tar.gz",
      "syncdoodad_0.1.0_arm64.deb",
      "syncdoodad-0.1.0-1.aarch64.rpm",
      "syncdoodad-0.1.0-1-aarch64.pkg.tar.zst",
      "keep-me.txt",
    ];
    for (const name of names) await writeFile(join(dir, name), "x", "utf8");
    await cleanStaleLinuxArtifacts(dir, "x86_64");
    assert.deepEqual((await readdir(dir)).sort(), [
      "keep-me.txt",
      "syncdoodad-0.1.0-1-aarch64.pkg.tar.zst",
      "syncdoodad-0.1.0-1.aarch64.rpm",
      "syncdoodad-0.1.0-linux-aarch64.tar.gz",
      "syncdoodad_0.1.0_arm64.deb",
    ]);
  });

  it("does not throw for a missing out dir", async () => {
    await cleanStaleLinuxArtifacts(join(tmpdir(), "syncdoodad-no-such-dir-xyz"), "x86_64");
  });
});
