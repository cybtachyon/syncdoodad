import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import {
  cleanStaleMacosArtifacts,
  DEFAULT_NSH_OUT,
  DEFAULT_OUT_DIR,
  defaultPackageMacosArch,
  expectedAppEntries,
  isPackageMacosArch,
  macosArtifactFileName,
  macosArtifactPath,
  nshJsonHasIcon,
  packageMacos,
  parseInfoPlist,
  parsePackageMacosArgs,
  validateAppEntries,
  validateInfoPlist,
  type CommandRunner,
  type PackageMacosDeps,
  type PackageMacosOptions,
} from "../scripts/package-macos.js";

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

/**
 * Fixture repo root: dist/release.json (major.minor.patch) + nsh.json
 * name/id. By default nsh.json names an icon (`assets/icon.png`), so the
 * fake `nsh` emits AppIcon.icns and the packager requires it; pass
 * `icon: null` for no icon field, or `icon: ""` for an empty one.
 */
async function fixtureRoot(
  version = "0.1.0",
  opts: { icon?: string | null } = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "syncdoodad-package-macos-"));
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "release.json"), JSON.stringify({ version }, null, 2), "utf8");
  const nshJson: Record<string, unknown> = { name: APP_NAME, id: APP_ID };
  const icon = opts.icon === undefined ? "assets/icon.png" : opts.icon;
  if (icon !== null) nshJson["icon"] = icon;
  await writeFile(join(root, "nsh.json"), JSON.stringify(nshJson, null, 2), "utf8");
  return root;
}

interface RecordedCall {
  command: string;
  args: readonly string[];
  cwd: string | undefined;
}

interface FakeNshOptions {
  /** Omit `Contents/MacOS/<Name>` from the `.app`. */
  omitExecutable?: boolean;
  /** Omit `Contents/Info.plist` from the `.app`. */
  omitInfoPlist?: boolean;
  /** Omit `Contents/Resources/nsh/bundle.nshc` from the `.app`. */
  omitBundle?: boolean;
  /** Omit `Contents/Resources/nsh/app.json` from the `.app`. */
  omitAppJson?: boolean;
  /** Omit `Contents/Resources/AppIcon.icns` even when nsh.json has an icon. */
  omitIcns?: boolean;
  /** Override the CFBundleIdentifier written into Info.plist. */
  plistId?: string;
  /** Override the CFBundleShortVersionString written into Info.plist. */
  plistVersion?: string;
  /** Override the CFBundleVersion written into Info.plist. */
  plistBuild?: string;
  /** Fail `nsh package` with a non-zero exit instead of writing a `.app`. */
  failNsh?: boolean;
}

function infoPlist(options: { appId?: string; version?: string; build?: string }): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n' +
    `<key>CFBundleIdentifier</key><string>${options.appId ?? APP_ID}</string>\n` +
    `<key>CFBundleShortVersionString</key><string>${options.version ?? "0.1.19"}</string>\n` +
    `<key>CFBundleVersion</key><integer>${options.build ?? "10019"}</integer>\n` +
    "</dict>\n</plist>\n"
  );
}

/** Whether the fixture nsh.json in `cwd` names an icon (as `nsh` would see). */
function fixtureHasIcon(cwd: string | undefined): boolean {
  if (cwd === undefined) return false;
  try {
    const parsed = JSON.parse(readFileSync(join(cwd, "nsh.json"), "utf8")) as Record<string, unknown>;
    return typeof parsed["icon"] === "string" && parsed["icon"] !== "";
  } catch {
    return false;
  }
}

/** What the fake `nsh package --target macos` writes into its `-o` dir. */
function fakeNshWrite(outDir: string, args: readonly string[], options: FakeNshOptions, cwd: string | undefined): void {
  const appDir = join(outDir, `${APP_NAME}.app`);
  mkdirSync(join(appDir, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(appDir, "Contents", "Resources", "nsh"), { recursive: true });
  if (options.omitInfoPlist !== true) {
    writeFileSync(
      join(appDir, "Contents", "Info.plist"),
      infoPlist({
        appId: options.plistId,
        version: options.plistVersion ?? argValue(args, "--app-version"),
        build: options.plistBuild ?? argValue(args, "--build"),
      }),
      "utf8",
    );
  }
  if (options.omitExecutable !== true) {
    writeFileSync(join(appDir, "Contents", "MacOS", APP_NAME), "fake macOS binary", "utf8");
  }
  if (options.omitBundle !== true) {
    writeFileSync(join(appDir, "Contents", "Resources", "nsh", "bundle.nshc"), "fake bundle", "utf8");
  }
  if (options.omitAppJson !== true) {
    writeFileSync(join(appDir, "Contents", "Resources", "nsh", "app.json"), "{}", "utf8");
  }
  if (fixtureHasIcon(cwd) && options.omitIcns !== true) {
    writeFileSync(join(appDir, "Contents", "Resources", "AppIcon.icns"), "fake icns", "utf8");
  }
}

function fakeRunner(options: FakeNshOptions = {}): { run: CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const run: CommandRunner = (command, args, runOptions = {}) => {
    calls.push({ command, args, cwd: runOptions.cwd });
    if (command === "nsh") {
      if (options.failNsh === true) return { status: 1, stdout: "", stderr: "fake nsh failure" };
      const outDir = argValue(args, "-o");
      assert.ok(outDir !== undefined && outDir !== "", "fake nsh: missing -o output dir");
      fakeNshWrite(outDir, args, options, runOptions.cwd);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === "ditto") {
      const zipPath = args[args.length - 1];
      assert.ok(zipPath !== undefined && zipPath !== "", "fake ditto: missing destination zip");
      writeFileSync(zipPath, `fake ditto zip for ${APP_NAME}.app`, "utf8");
      return { status: 0, stdout: "", stderr: "" };
    }
    throw new Error(`fake runner: unexpected command ${JSON.stringify(command)}`);
  };
  return { run, calls };
}

function gitRunnerReturning(count: string, seen: Array<readonly string[]> = []): (args: readonly string[]) => string {
  return (args) => {
    seen.push(args);
    return count;
  };
}

/** Default `packageMacos` options for a fixture root, with overrides. */
function packageOptions(root: string, extra: Partial<PackageMacosOptions> = {}): PackageMacosOptions {
  return { rootDir: root, arch: "arm64", outDir: "release", nshOut: ".nsh/out", ...extra };
}

/** Deps that make packageMacos hermetic: darwin, fake run/git, no real env. */
function fakeDeps(runner: ReturnType<typeof fakeRunner>, gitCount = "19"): PackageMacosDeps {
  return { run: runner.run, gitRun: gitRunnerReturning(gitCount), platform: "darwin" };
}

describe("parsePackageMacosArgs", () => {
  it("uses defaults, with the host arch as the default arch", () => {
    const parsed = parsePackageMacosArgs([]);
    assert.equal(parsed.outDir, DEFAULT_OUT_DIR);
    assert.equal(parsed.nshOut, DEFAULT_NSH_OUT);
    assert.equal(parsed.keepNshOut, false);
    assert.equal(parsed.entry, undefined);
    assert.equal(parsed.sign, undefined);
    if (process.arch === "arm64") assert.equal(parsed.arch, "arm64");
    else if (process.arch === "x64") assert.equal(parsed.arch, "x86_64");
    else assert.ok(isPackageMacosArch(parsed.arch));
  });

  it("parses --arch arm64/x86_64/universal, --out-dir, --nsh-out, --entry, --sign and --keep-nsh-out", () => {
    for (const arch of ["arm64", "x86_64", "universal"] as const) {
      assert.equal(parsePackageMacosArgs(["--arch", arch]).arch, arch);
    }
    const parsed = parsePackageMacosArgs([
      "--arch",
      "universal",
      "--out-dir",
      "dist-release",
      "--nsh-out",
      "tmp/nsh",
      "--entry",
      "app/App.tsx",
      "--sign",
      "-",
      "--keep-nsh-out",
    ]);
    assert.deepEqual(parsed, {
      arch: "universal",
      outDir: "dist-release",
      nshOut: "tmp/nsh",
      entry: "app/App.tsx",
      sign: "-",
      keepNshOut: true,
    });
  });

  it("parses --flag=value forms, including --sign", () => {
    const parsed = parsePackageMacosArgs([
      "--arch=x86_64",
      "--out-dir=release",
      "--nsh-out=.nsh/out",
      "--entry=app/App.tsx",
      "--sign=-",
    ]);
    assert.deepEqual(parsed, {
      arch: "x86_64",
      outDir: "release",
      nshOut: ".nsh/out",
      entry: "app/App.tsx",
      sign: "-",
      keepNshOut: false,
    });
    assert.equal(
      parsePackageMacosArgs(["--sign=Developer ID Application: Example (ABC123)"]).sign,
      "Developer ID Application: Example (ABC123)",
    );
  });

  it("rejects a bad arch", () => {
    assert.throws(() => parsePackageMacosArgs(["--arch", "x64"]), /invalid --arch/);
    assert.throws(() => parsePackageMacosArgs(["--arch", "arm"]), /invalid --arch/);
    assert.throws(() => parsePackageMacosArgs(["--arch", "amd64"]), /invalid --arch/);
    assert.throws(() => parsePackageMacosArgs(["--arch=aarch64"]), /invalid --arch/);
  });

  it("rejects unknown flags, including --version/--build", () => {
    assert.throws(() => parsePackageMacosArgs(["--version", "0.1.19"]), /unknown argument/);
    assert.throws(() => parsePackageMacosArgs(["--build", "10019"]), /unknown argument/);
    assert.throws(() => parsePackageMacosArgs(["--frobnicate"]), /unknown argument/);
    assert.throws(() => parsePackageMacosArgs(["--version=0.1.19"]), /unknown argument/);
    assert.throws(() => parsePackageMacosArgs(["app/App.tsx"]), /unknown argument/);
  });

  it("rejects missing values", () => {
    assert.throws(() => parsePackageMacosArgs(["--arch"]), /--arch requires a value/);
    assert.throws(() => parsePackageMacosArgs(["--out-dir"]), /--out-dir requires a value/);
    assert.throws(() => parsePackageMacosArgs(["--nsh-out"]), /--nsh-out requires a value/);
    assert.throws(() => parsePackageMacosArgs(["--entry"]), /--entry requires a value/);
    assert.throws(() => parsePackageMacosArgs(["--sign"]), /--sign requires a value/);
    assert.throws(() => parsePackageMacosArgs(["--arch", "arm64", "--out-dir"]), /--out-dir requires a value/);
  });

  it("throws usage for --help/-h", () => {
    assert.throws(() => parsePackageMacosArgs(["--help"]), /usage: package-macos/);
    assert.throws(() => parsePackageMacosArgs(["-h"]), /usage: package-macos/);
  });
});

describe("macOS naming / arch helpers", () => {
  it("reports the default out/nsh-out dirs", () => {
    assert.equal(DEFAULT_OUT_DIR, "release");
    assert.equal(DEFAULT_NSH_OUT, ".nsh/out");
  });

  it("recognises only arm64/x86_64/universal", () => {
    assert.equal(isPackageMacosArch("arm64"), true);
    assert.equal(isPackageMacosArch("x86_64"), true);
    assert.equal(isPackageMacosArch("universal"), true);
    assert.equal(isPackageMacosArch("x64"), false);
    assert.equal(isPackageMacosArch("aarch64"), false);
    assert.equal(isPackageMacosArch(""), false);
  });

  it("defaults to the host arch, never universal", () => {
    if (process.arch === "arm64") assert.equal(defaultPackageMacosArch(), "arm64");
    else if (process.arch === "x64") assert.equal(defaultPackageMacosArch(), "x86_64");
    else assert.ok(isPackageMacosArch(defaultPackageMacosArch()));
  });

  it("builds canonical zip file names and paths per arch", () => {
    for (const arch of ["arm64", "x86_64", "universal"] as const) {
      assert.equal(macosArtifactFileName("0.1.19", arch), `syncdoodad-0.1.19-macos-${arch}.zip`);
      assert.equal(
        macosArtifactPath("release", "0.1.19", arch),
        join("release", `syncdoodad-0.1.19-macos-${arch}.zip`),
      );
    }
  });
});

describe("expectedAppEntries / validateAppEntries", () => {
  it("requires AppIcon.icns only when nsh.json names an icon", () => {
    const base = [
      `${APP_NAME}.app/Contents/Info.plist`,
      `${APP_NAME}.app/Contents/MacOS/${APP_NAME}`,
      `${APP_NAME}.app/Contents/Resources/nsh/bundle.nshc`,
      `${APP_NAME}.app/Contents/Resources/nsh/app.json`,
    ];
    assert.deepEqual(expectedAppEntries(APP_NAME, false), base);
    assert.deepEqual(expectedAppEntries(APP_NAME, true), [...base, `${APP_NAME}.app/Contents/Resources/AppIcon.icns`]);
  });

  it("accepts a complete .app entry list", () => {
    validateAppEntries(expectedAppEntries(APP_NAME, true), APP_NAME, true);
    validateAppEntries(expectedAppEntries(APP_NAME, false), APP_NAME, false);
  });

  it("rejects missing entries, naming each one", () => {
    assert.throws(
      () => validateAppEntries([`${APP_NAME}.app/Contents/Info.plist`], APP_NAME, true),
      /missing required entries.*Contents\/MacOS\/Sync Doodad.*bundle\.nshc.*AppIcon\.icns/s,
    );
    assert.throws(() => validateAppEntries([], APP_NAME, false), /missing required entries.*Info\.plist/);
  });

  it("requires AppIcon.icns only in the hasIcon case", () => {
    const entries = expectedAppEntries(APP_NAME, false);
    validateAppEntries(entries, APP_NAME, false);
    assert.throws(() => validateAppEntries(entries, APP_NAME, true), /missing required entries.*AppIcon\.icns/);
  });
});

describe("parseInfoPlist / validateInfoPlist", () => {
  it("parses string and integer key/value pairs, ignoring other value types", () => {
    assert.deepEqual(
      parseInfoPlist(
        '<key>CFBundleIdentifier</key><string>com.example.app</string>\n' +
          "<key>CFBundleVersion</key><integer>42</integer>\n" +
          "<key>CFBundleName</key><string>Example</string>\n" +
          "<key>Ignored</key><array><string>x</string></array>\n" +
          "<key>AlsoIgnored</key><dict></dict>\n",
      ),
      { CFBundleIdentifier: "com.example.app", CFBundleVersion: "42", CFBundleName: "Example" },
    );
  });

  it("accepts an Info.plist matching the expected identity, version and build", () => {
    validateInfoPlist(infoPlist({ appId: APP_ID, version: "0.1.19", build: "10019" }), {
      appId: APP_ID,
      version: "0.1.19",
      build: 10019,
    });
  });

  it("rejects a wrong CFBundleIdentifier, version or build", () => {
    const expected = { appId: APP_ID, version: "0.1.19", build: 10019 };
    assert.throws(() => validateInfoPlist(infoPlist({ appId: "com.example.wrong" }), expected), /CFBundleIdentifier/);
    assert.throws(() => validateInfoPlist(infoPlist({ version: "0.1.18" }), expected), /CFBundleShortVersionString/);
    assert.throws(() => validateInfoPlist(infoPlist({ build: "10018" }), expected), /CFBundleVersion/);
  });

  it("rejects a missing key", () => {
    assert.throws(
      () =>
        validateInfoPlist(
          `<key>CFBundleIdentifier</key><string>${APP_ID}</string>\n<key>CFBundleShortVersionString</key><string>0.1.19</string>\n`,
          { appId: APP_ID, version: "0.1.19", build: 10019 },
        ),
      /Info\.plist has no CFBundleVersion/,
    );
  });
});

describe("nshJsonHasIcon", () => {
  it("is true when nsh.json names an icon", async () => {
    assert.equal(await nshJsonHasIcon(await fixtureRoot()), true);
  });

  it("is false when nsh.json has no icon field", async () => {
    assert.equal(await nshJsonHasIcon(await fixtureRoot("0.1.0", { icon: null })), false);
  });

  it("is false for an empty icon string", async () => {
    assert.equal(await nshJsonHasIcon(await fixtureRoot("0.1.0", { icon: "" })), false);
  });
});

describe("packageMacos (fake nsh / ditto)", () => {
  it("derives --app-version 0.1.19 --build 10019 from dist/release.json 0.1.0 + git count 19, one nsh invocation", async () => {
    const root = await fixtureRoot("0.1.0");
    const runner = fakeRunner();
    const gitArgs: Array<readonly string[]> = [];
    const result = await packageMacos(packageOptions(root), {
      run: runner.run,
      gitRun: gitRunnerReturning("19", gitArgs),
      platform: "darwin",
    });

    assert.deepEqual(gitArgs, [["rev-list", "--count", "HEAD"]]);
    assert.equal(result.version, "0.1.19");
    assert.equal(result.build, 10019);
    assert.equal(result.major, 0);
    assert.equal(result.minor, 1);
    assert.equal(result.patch, 19);
    assert.equal(result.appName, APP_NAME);
    assert.equal(result.appId, APP_ID);
    assert.equal(result.arch, "arm64");
    assert.equal(result.hasIcon, true);
    assert.equal(result.nshOutDir, resolve(root, ".nsh/out"));
    assert.equal(result.zipPath, join(resolve(root, "release"), "syncdoodad-0.1.19-macos-arm64.zip"));
    assert.equal(result.sha256sumsPath, join(resolve(root, "release"), "SHA256SUMS"));

    const nshCalls = runner.calls.filter((call) => call.command === "nsh");
    assert.equal(nshCalls.length, 1);
    assert.equal(nshCalls[0]?.cwd, resolve(root));
    assert.deepEqual(nshCalls[0]?.args, [
      "package",
      "--target",
      "macos",
      "-o",
      resolve(root, ".nsh/out"),
      "--arch",
      "arm64",
      "--app-version",
      "0.1.19",
      "--build",
      "10019",
    ]);
  });

  it("happy path: canonical zip per arch, SHA256SUMS hashes match, ditto runs from nsh-out, nsh-out cleaned", async () => {
    for (const arch of ["arm64", "x86_64", "universal"] as const) {
      const root = await fixtureRoot();
      const runner = fakeRunner();
      const result = await packageMacos(packageOptions(root, { arch }), fakeDeps(runner));

      const expectedZip = join(resolve(root, "release"), `syncdoodad-0.1.19-macos-${arch}.zip`);
      assert.equal(result.arch, arch);
      assert.equal(result.zipPath, expectedZip);
      assert.equal(await readFile(expectedZip, "utf8"), `fake ditto zip for ${APP_NAME}.app`);

      const nshCall = runner.calls.find((call) => call.command === "nsh");
      assert.equal(argValue(nshCall?.args ?? [], "--target"), "macos");
      assert.equal(argValue(nshCall?.args ?? [], "--arch"), arch);
      // Unsigned by default: --sign is never forwarded.
      assert.equal(argValue(nshCall?.args ?? [], "--sign"), undefined);
      assert.equal(nshCall?.args.includes("--sign"), false);

      const dittoCall = runner.calls.find((call) => call.command === "ditto");
      assert.equal(dittoCall?.cwd, resolve(root, ".nsh/out"));
      assert.deepEqual(dittoCall?.args, ["-c", "-k", "--keepParent", `${APP_NAME}.app`, expectedZip]);

      const sums = await readFile(result.sha256sumsPath, "utf8");
      const entries = sums.trim().split("\n").map((line) => line.split(/\s+/));
      assert.deepEqual(
        entries.map(([, name]) => name),
        [`syncdoodad-0.1.19-macos-${arch}.zip`],
      );
      for (const [hash, name] of entries) {
        assert.equal(hash, sha256Hex(await readFile(join(resolve(root, "release"), name as string))));
      }

      assert.equal(await pathExists(result.nshOutDir), false);
    }
  });

  it("--keep-nsh-out preserves the .app tree", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    const result = await packageMacos(packageOptions(root, { keepNshOut: true }), fakeDeps(runner));
    assert.equal(await pathExists(result.nshOutDir), true);
    assert.equal(await pathExists(join(result.nshOutDir, `${APP_NAME}.app`, "Contents", "MacOS", APP_NAME)), true);
    assert.equal(
      await pathExists(join(result.nshOutDir, `${APP_NAME}.app`, "Contents", "Resources", "AppIcon.icns")),
      true,
    );
  });

  it("forwards --sign (including -) only when given", async () => {
    for (const sign of ["-", "Developer ID Application: Example (ABC123)"] as const) {
      const root = await fixtureRoot();
      const runner = fakeRunner();
      await packageMacos(packageOptions(root, { sign }), fakeDeps(runner));
      const nshCall = runner.calls.find((call) => call.command === "nsh");
      assert.equal(argValue(nshCall?.args ?? [], "--sign"), sign);
      // --sign comes after --build and before any trailing entry.
      assert.equal(nshCall?.args.indexOf("--sign"), (nshCall?.args.indexOf("--build") ?? -1) + 2);
    }
  });

  it("forwards --entry as a trailing positional, not --entry <value>", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner();
    await packageMacos(packageOptions(root, { entry: "app/App.tsx", sign: "-" }), fakeDeps(runner));
    const nshCall = runner.calls.find((call) => call.command === "nsh");
    assert.equal(nshCall?.args.includes("--entry"), false);
    assert.equal(nshCall?.args[nshCall.args.length - 1], "app/App.tsx");
    assert.equal(argValue(nshCall.args, "--sign"), "-");
  });

  it("passes without an AppIcon.icns requirement when nsh.json has no icon", async () => {
    const root = await fixtureRoot("0.1.0", { icon: null });
    const runner = fakeRunner();
    const result = await packageMacos(packageOptions(root, { keepNshOut: true }), fakeDeps(runner));
    assert.equal(result.hasIcon, false);
    assert.equal(await pathExists(result.zipPath), true);
    assert.equal(await pathExists(join(result.nshOutDir, `${APP_NAME}.app`, "Contents", "Resources", "AppIcon.icns")), false);
  });

  it("propagates an nsh failure and publishes nothing", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ failNsh: true });
    await assert.rejects(packageMacos(packageOptions(root), fakeDeps(runner)), /nsh package .* exited 1/);
    assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-macos-arm64.zip")), false);
    assert.equal(await pathExists(join(root, "release", "SHA256SUMS")), false);
  });

  const validationFailures: Array<{
    label: string;
    fake: FakeNshOptions;
    pattern: RegExp;
    withIcon?: boolean;
  }> = [
    {
      label: "missing Contents/MacOS/<Name>",
      fake: { omitExecutable: true },
      pattern: /missing required entries.*Contents\/MacOS\/Sync Doodad/,
    },
    {
      label: "missing Info.plist",
      fake: { omitInfoPlist: true },
      pattern: /missing required entries.*Contents\/Info\.plist/,
    },
    {
      label: "missing bundle.nshc",
      fake: { omitBundle: true },
      pattern: /missing required entries.*nsh\/bundle\.nshc/,
    },
    {
      label: "missing app.json",
      fake: { omitAppJson: true },
      pattern: /missing required entries.*nsh\/app\.json/,
    },
    {
      label: "missing AppIcon.icns when nsh.json has an icon",
      fake: { omitIcns: true },
      pattern: /missing required entries.*AppIcon\.icns/,
    },
    {
      label: "wrong CFBundleIdentifier",
      fake: { plistId: "com.example.wrong" },
      pattern: /CFBundleIdentifier/,
    },
    {
      label: "wrong CFBundleShortVersionString",
      fake: { plistVersion: "0.1.18" },
      pattern: /CFBundleShortVersionString/,
    },
    {
      label: "wrong CFBundleVersion",
      fake: { plistBuild: "10018" },
      pattern: /CFBundleVersion/,
    },
  ];

  for (const { label, fake, pattern, withIcon = true } of validationFailures) {
    it(`validation failure: ${label} throws and publishes nothing`, async () => {
      const root = await fixtureRoot("0.1.0", { icon: withIcon ? "assets/icon.png" : null });
      const runner = fakeRunner(fake);
      await assert.rejects(packageMacos(packageOptions(root), fakeDeps(runner)), pattern);
      // Nothing published: no zip, no SHA256SUMS, and ditto never ran.
      assert.equal(await pathExists(join(root, "release", "syncdoodad-0.1.19-macos-arm64.zip")), false);
      assert.equal(await pathExists(join(root, "release", "SHA256SUMS")), false);
      assert.equal(runner.calls.filter((call) => call.command === "ditto").length, 0);
    });
  }

  it("rejects a non-darwin host platform before any command runs", async () => {
    for (const platform of ["win32", "linux"] as const) {
      const root = await fixtureRoot();
      const runner = fakeRunner();
      await assert.rejects(
        packageMacos(packageOptions(root), { run: runner.run, gitRun: gitRunnerReturning("19"), platform }),
        /macOS-only/,
      );
      assert.equal(runner.calls.length, 0);
    }
  });

  it("removes stale same-arch zips but keeps other-arch zips", async () => {
    const root = await fixtureRoot();
    const releaseDir = join(root, "release");
    mkdirSync(releaseDir, { recursive: true });
    writeFileSync(join(releaseDir, "syncdoodad-0.1.0-macos-arm64.zip"), "stale", "utf8");
    writeFileSync(join(releaseDir, "syncdoodad-0.1.0-macos-x86_64.zip"), "other arch", "utf8");
    writeFileSync(join(releaseDir, "syncdoodad-0.1.0-macos-universal.zip"), "other arch", "utf8");
    writeFileSync(join(releaseDir, "unrelated.txt"), "keep", "utf8");
    writeFileSync(join(releaseDir, "SHA256SUMS"), `${"a".repeat(64)}  syncdoodad-0.1.0-macos-arm64.zip\n`, "utf8");

    const result = await packageMacos(packageOptions(root), fakeDeps(fakeRunner()));

    assert.equal(await pathExists(join(releaseDir, "syncdoodad-0.1.0-macos-arm64.zip")), false);
    assert.equal(await pathExists(join(releaseDir, "syncdoodad-0.1.0-macos-x86_64.zip")), true);
    assert.equal(await pathExists(join(releaseDir, "syncdoodad-0.1.0-macos-universal.zip")), true);
    assert.equal(await pathExists(join(releaseDir, "unrelated.txt")), true);
    const sums = await readFile(result.sha256sumsPath, "utf8");
    assert.equal(sums.includes("0.1.0"), false);
    assert.deepEqual(
      sums
        .trim()
        .split("\n")
        .map((line) => line.split(/\s+/)[1]),
      ["syncdoodad-0.1.19-macos-arm64.zip"],
    );
  });
});

describe("cleanStaleMacosArtifacts", () => {
  it("removes same-arch zips and leaves other arches alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "syncdoodad-clean-stale-macos-"));
    const names = [
      "syncdoodad-0.1.0-macos-arm64.zip",
      "syncdoodad-0.1.19-macos-arm64.zip",
      "syncdoodad-0.1.0-macos-x86_64.zip",
      "syncdoodad-0.1.0-macos-universal.zip",
      "syncdoodad-0.1.0-windows-x64.zip",
      "keep-me.txt",
    ];
    for (const name of names) await writeFile(join(dir, name), "x", "utf8");
    await cleanStaleMacosArtifacts(dir, "arm64");
    assert.deepEqual((await readdir(dir)).sort(), [
      "keep-me.txt",
      "syncdoodad-0.1.0-macos-universal.zip",
      "syncdoodad-0.1.0-macos-x86_64.zip",
      "syncdoodad-0.1.0-windows-x64.zip",
    ]);
  });

  it("does not throw for a missing out dir", async () => {
    await cleanStaleMacosArtifacts(join(tmpdir(), "syncdoodad-no-such-dir-macos-xyz"), "arm64");
  });
});
