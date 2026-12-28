import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";

import { createZip, zipEntryNames } from "../scripts/build-release.js";
import {
  computeCombinatorialVersion,
  findIscc,
  INNO_SETUP_DOWNLOAD_URL,
  INNO_SETUP_RELEASE_TAG,
  INNO_SETUP_SHA256,
  INNO_SETUP_VERSION,
  packageWindows,
  parsePackageWindowsArgs,
  parseReleaseVersion,
  validateIssArch,
  validateZipEntries,
  type CommandRunner,
  type PackageWindowsDeps,
  type PackageWindowsOptions,
} from "../scripts/package-windows.js";
import { sha256Hex } from "../scripts/syncthing-fetch.js";

import { APP_NAME } from "./pipeline-fixture-identity.js";

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Fixture repo root: dist/release.json (major.minor.patch) + nsh.json name. */
async function fixtureRoot(version = "0.1.0"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "syncdoodad-package-windows-"));
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "release.json"), JSON.stringify({ version }, null, 2), "utf8");
  await writeFile(join(root, "nsh.json"), JSON.stringify({ name: APP_NAME }, null, 2), "utf8");
  return root;
}

function goodZipEntries(appName: string = APP_NAME): Array<{ name: string; data: Buffer }> {
  return [
    { name: `${appName}.exe`, data: Buffer.from("fake exe") },
    { name: "nsh/bundle.nshc", data: Buffer.from("fake bundle") },
    { name: "nsh/app.json", data: Buffer.from("{}") },
  ];
}

function issText(archToken: string): string {
  return (
    `[Setup]\nAppName=${APP_NAME}\nPrivilegesRequired=lowest\n` +
    `ArchitecturesAllowed=${archToken}\nArchitecturesInstallIn64BitMode=${archToken}\n`
  );
}

interface RecordedCall {
  command: string;
  args: readonly string[];
  cwd: string | undefined;
}

interface FakeNshOptions {
  /** Whether `nsh package` itself emits `<Name>-setup.exe`. */
  withSetup?: boolean;
  zipEntries?: Array<{ name: string; data: Buffer }>;
  issText?: string;
}

/**
 * Fake `nsh`/`ISCC.exe` runner: `nsh package` synchronously writes
 * `<Name>.zip`, `<Name>.iss` and optionally `<Name>-setup.exe` into the
 * `-o` dir; any other command is treated as ISCC.exe and writes
 * `<Name>-setup.exe` next to its `.iss` argument. Never shells out to a
 * real binary. Sync writes mirror `spawnSync` so the script's immediate
 * existence checks see the artifacts.
 */
/** What `nsh package` writes into its `-o` dir, per `FakeNshOptions`. */
function fakeNshWrite(outDir: string, options: FakeNshOptions): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${APP_NAME}.zip`), createZip(options.zipEntries ?? goodZipEntries()));
  writeFileSync(join(outDir, `${APP_NAME}.iss`), options.issText ?? issText("x64compatible"), "utf8");
  if (options.withSetup === true) {
    writeFileSync(join(outDir, `${APP_NAME}-setup.exe`), "fake installer (nsh)", "utf8");
  }
}

/** What ISCC.exe writes: `<Name>-setup.exe` next to its `.iss` argument. */
function fakeIsccWrite(issPath: string): void {
  const setupName = `${basename(issPath).replace(/\.iss$/i, "")}-setup.exe`;
  writeFileSync(join(dirname(issPath), setupName), "fake installer (iscc)", "utf8");
}

function fakeRunner(options: FakeNshOptions = {}): { run: CommandRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const run: CommandRunner = (command, args, runOptions = {}) => {
    calls.push({ command, args, cwd: runOptions.cwd });
    if (command === "nsh") {
      const outDir = args[args.indexOf("-o") + 1];
      assert.ok(outDir !== undefined && outDir !== "", "fake nsh: missing -o output dir");
      fakeNshWrite(outDir, options);
    } else if (command.toLowerCase().endsWith("iscc.exe")) {
      fakeIsccWrite(args[0] as string);
    } else {
      throw new Error(`fake runner: unexpected command ${JSON.stringify(command)}`);
    }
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

/** Default `packageWindows` options for a fixture root, with overrides. */
function packageOptions(root: string, extra: Partial<PackageWindowsOptions> = {}): PackageWindowsOptions {
  return { rootDir: root, arch: "x64", outDir: "release", nshOut: ".nsh/out", ...extra };
}

/** Deps that make packageWindows hermetic: win32, fake run/git, no real env. */
function fakeDeps(
  runner: ReturnType<typeof fakeRunner>,
  gitCount = "19",
  extra: Partial<PackageWindowsDeps> = {},
): PackageWindowsDeps {
  return {
    run: runner.run,
    gitRun: gitRunnerReturning(gitCount),
    platform: "win32",
    env: {},
    ...extra,
  };
}

describe("parsePackageWindowsArgs", () => {
  it("uses defaults for arch, out-dir and nsh-out", () => {
    const parsed = parsePackageWindowsArgs([]);
    assert.equal(parsed.outDir, "release");
    assert.equal(parsed.nshOut, ".nsh/out");
    assert.equal(parsed.keepNshOut, false);
    assert.equal(parsed.entry, undefined);
    assert.equal(parsed.iscc, undefined);
    // Default arch follows the host (x64/arm64 on every supported CI host).
    if (process.arch === "x64" || process.arch === "arm64") {
      assert.equal(parsed.arch, process.arch);
    } else {
      assert.ok(parsed.arch === "x64" || parsed.arch === "arm64");
    }
  });

  it("parses --arch/--out-dir/--nsh-out/--iscc/--entry/--keep-nsh-out", () => {
    const parsed = parsePackageWindowsArgs([
      "--arch",
      "arm64",
      "--out-dir",
      "dist-release",
      "--nsh-out",
      "tmp/nsh",
      "--iscc",
      "C:\\fake\\ISCC.exe",
      "--entry",
      "app/App.tsx",
      "--keep-nsh-out",
    ]);
    assert.deepEqual(parsed, {
      arch: "arm64",
      outDir: "dist-release",
      nshOut: "tmp/nsh",
      entry: "app/App.tsx",
      iscc: "C:\\fake\\ISCC.exe",
      keepNshOut: true,
    });
  });

  it("parses --flag=value forms", () => {
    const parsed = parsePackageWindowsArgs(["--arch=x64", "--out-dir=release", "--nsh-out=.nsh/out"]);
    assert.equal(parsed.arch, "x64");
    assert.equal(parsed.outDir, "release");
    assert.equal(parsed.nshOut, ".nsh/out");
  });

  it("rejects a bad arch", () => {
    assert.throws(() => parsePackageWindowsArgs(["--arch", "riscv64"]), /invalid --arch/);
    assert.throws(() => parsePackageWindowsArgs(["--arch", "arm"]), /invalid --arch/);
  });

  it("rejects unknown flags, including --version/--build", () => {
    assert.throws(() => parsePackageWindowsArgs(["--version", "0.1.19"]), /unknown argument/);
    assert.throws(() => parsePackageWindowsArgs(["--build", "10019"]), /unknown argument/);
    assert.throws(() => parsePackageWindowsArgs(["--frobnicate"]), /unknown argument/);
    assert.throws(() => parsePackageWindowsArgs(["--version=0.1.19"]), /unknown argument/);
  });

  it("rejects missing values", () => {
    assert.throws(() => parsePackageWindowsArgs(["--arch"]), /--arch requires a value/);
    assert.throws(() => parsePackageWindowsArgs(["--out-dir"]), /--out-dir requires a value/);
    assert.throws(() => parsePackageWindowsArgs(["--nsh-out"]), /--nsh-out requires a value/);
    assert.throws(() => parsePackageWindowsArgs(["--iscc"]), /--iscc requires a value/);
    assert.throws(() => parsePackageWindowsArgs(["--arch", "x64", "--out-dir"]), /--out-dir requires a value/);
  });
});

describe("findIscc", () => {
  it("prefers the ISCC env var when the path exists", () => {
    const found = findIscc({
      env: { ISCC: "C:\\custom\\ISCC.exe" },
      which: () => "C:\\path\\ISCC.exe",
      exists: (path) => path === "C:\\custom\\ISCC.exe",
    });
    assert.equal(found, "C:\\custom\\ISCC.exe");
  });

  it("falls through to PATH when the ISCC env var does not exist", () => {
    const found = findIscc({
      env: { ISCC: "C:\\missing\\ISCC.exe" },
      which: (name) => (name === "ISCC.exe" ? "C:\\path\\ISCC.exe" : undefined),
      exists: () => false,
    });
    assert.equal(found, "C:\\path\\ISCC.exe");
  });

  it("probes PATH next when ISCC is unset", () => {
    const found = findIscc({
      env: {},
      which: (name) => (name === "ISCC.exe" ? "D:\\tools\\ISCC.exe" : undefined),
      exists: () => false,
    });
    assert.equal(found, "D:\\tools\\ISCC.exe");
  });

  it("falls back to the Inno Setup 6 default under %LOCALAPPDATA%", () => {
    const localAppData = "C:\\Users\\Test\\AppData\\Local";
    const expected = join(localAppData, "Programs", "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: { LOCALAPPDATA: localAppData },
      which: () => undefined,
      exists: (path) => path === expected,
    });
    assert.equal(found, expected);
  });

  it("honours an explicit localAppData override", () => {
    const localAppData = "C:\\elsewhere\\Local";
    const expected = join(localAppData, "Programs", "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: {},
      localAppData,
      which: () => undefined,
      exists: (path) => path === expected,
    });
    assert.equal(found, expected);
  });

  it("falls back to Program Files (x86) when %LOCALAPPDATA% misses", () => {
    const programFilesX86 = "C:\\Program Files (x86)";
    const expected = join(programFilesX86, "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: {
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        "ProgramFiles(x86)": programFilesX86,
        ProgramFiles: "C:\\Program Files",
      },
      which: () => undefined,
      exists: (path) => path === expected,
    });
    assert.equal(found, expected);
  });

  it("falls back to Program Files when %LOCALAPPDATA% and Program Files (x86) miss", () => {
    const programFiles = "C:\\Program Files";
    const expected = join(programFiles, "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: {
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        ProgramFiles: programFiles,
      },
      which: () => undefined,
      exists: (path) => path === expected,
    });
    assert.equal(found, expected);
  });

  it("prefers %LOCALAPPDATA% over the Program Files locations", () => {
    const localAppData = "C:\\Users\\Test\\AppData\\Local";
    const expected = join(localAppData, "Programs", "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: {
        LOCALAPPDATA: localAppData,
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        ProgramFiles: "C:\\Program Files",
      },
      which: () => undefined,
      exists: () => true,
    });
    assert.equal(found, expected);
  });

  it("prefers Program Files (x86) over Program Files", () => {
    const programFilesX86 = "C:\\Program Files (x86)";
    const expected = join(programFilesX86, "Inno Setup 6", "ISCC.exe");
    const programFilesCandidate = join("C:\\Program Files", "Inno Setup 6", "ISCC.exe");
    const found = findIscc({
      env: {
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        "ProgramFiles(x86)": programFilesX86,
        ProgramFiles: "C:\\Program Files",
      },
      which: () => undefined,
      exists: (path) => path === expected || path === programFilesCandidate,
    });
    assert.equal(found, expected);
  });

  it("honours explicit programFilesX86 / programFiles overrides", () => {
    const expectedX86 = join("D:\\PF86", "Inno Setup 6", "ISCC.exe");
    assert.equal(
      findIscc({
        env: {},
        programFilesX86: "D:\\PF86",
        which: () => undefined,
        exists: (path) => path === expectedX86,
      }),
      expectedX86,
    );
    const expected = join("D:\\PF", "Inno Setup 6", "ISCC.exe");
    assert.equal(
      findIscc({
        env: {},
        programFiles: "D:\\PF",
        which: () => undefined,
        exists: (path) => path === expected,
      }),
      expected,
    );
  });

  it("returns undefined when ISCC is absent everywhere", () => {
    const found = findIscc({
      env: {
        LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        ProgramFiles: "C:\\Program Files",
      },
      which: () => undefined,
      exists: () => false,
    });
    assert.equal(found, undefined);
    assert.equal(findIscc({ env: {}, which: () => undefined, exists: () => false }), undefined);
  });

  it("ignores an empty ISCC env var", () => {
    const found = findIscc({
      env: { ISCC: "" },
      which: () => "C:\\path\\ISCC.exe",
      exists: () => false,
    });
    assert.equal(found, "C:\\path\\ISCC.exe");
  });
});

describe("Inno Setup pin stays in sync with release.yml", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");

  it("workflow job env carries the same version and SHA-256 as the TS constants", () => {
    const version = /^\s+INNO_SETUP_VERSION: "([^"]+)"$/m.exec(workflow)?.[1];
    const sha256 = /^\s+INNO_SETUP_SHA256: "([^"]+)"$/m.exec(workflow)?.[1];
    assert.equal(version, INNO_SETUP_VERSION);
    assert.equal(sha256, INNO_SETUP_SHA256);
    // The SHA-256 appears exactly once in the workflow (the env pin);
    // the install step must read it from env, not inline a second copy.
    assert.equal(workflow.split(INNO_SETUP_SHA256).length - 1, 1);
    assert.match(workflow, /\$env:INNO_SETUP_SHA256/);
  });

  it("release tag and download URL are derived from the pinned version", () => {
    assert.equal(INNO_SETUP_RELEASE_TAG, `is-${INNO_SETUP_VERSION.replaceAll(".", "_")}`);
    assert.equal(
      INNO_SETUP_DOWNLOAD_URL,
      `https://github.com/jrsoftware/issrc/releases/download/${INNO_SETUP_RELEASE_TAG}/` +
        `innosetup-${INNO_SETUP_VERSION}.exe`,
    );
  });

  it("workflow Verify ISCC.exe probes the same locations, in findIscc order", () => {
    const order = [
      '"$env:LOCALAPPDATA\\Programs\\Inno Setup 6\\ISCC.exe"',
      '"${env:ProgramFiles(x86)}\\Inno Setup 6\\ISCC.exe"',
      '"$env:ProgramFiles\\Inno Setup 6\\ISCC.exe"',
    ].map((candidate) => workflow.indexOf(candidate));
    assert.ok(order.every((index) => index >= 0), `missing ISCC candidate in workflow: ${order}`);
    const [first, second, third] = order;
    assert.ok(first !== undefined && second !== undefined && third !== undefined);
    assert.ok(first < second && second < third, `ISCC candidates out of order: ${order}`);
  });
});

describe("computeCombinatorialVersion", () => {
  it("derives 0.1.19 / build 10019 from 0.1 + commit count 19", () => {
    assert.deepEqual(computeCombinatorialVersion(0, 1, 19), { version: "0.1.19", build: 10019 });
  });

  it("derives 1.2.5 / build 1020005 from 1.2 + commit count 5", () => {
    assert.deepEqual(computeCombinatorialVersion(1, 2, 5), { version: "1.2.5", build: 1020005 });
  });

  it("rejects patch >= 10000", () => {
    assert.throws(() => computeCombinatorialVersion(0, 1, 10000), /patch.*>= 10000/);
    assert.throws(() => computeCombinatorialVersion(0, 1, 12345), /patch.*>= 10000/);
  });

  it("rejects negative and non-integer inputs", () => {
    assert.throws(() => computeCombinatorialVersion(-1, 1, 1), /major must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0, -1, 1), /minor must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0, 1, -1), /patch must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0, 1, 1.5), /patch must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0.5, 1, 1), /major must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0, 1.5, 1), /minor must be a non-negative integer/);
    assert.throws(() => computeCombinatorialVersion(0, 1, Number.NaN), /patch must be a non-negative integer/);
  });

  it("accepts patch 9999 (the largest value that fits)", () => {
    assert.deepEqual(computeCombinatorialVersion(0, 1, 9999), { version: "0.1.9999", build: 19999 });
  });
});

describe("parseReleaseVersion / zip + .iss validation", () => {
  it("splits major.minor from a major.minor.patch version", () => {
    assert.deepEqual(parseReleaseVersion("0.1.0"), { major: 0, minor: 1 });
    assert.deepEqual(parseReleaseVersion("1.2.5"), { major: 1, minor: 2 });
    assert.throws(() => parseReleaseVersion("0.1"), /not of the form major\.minor\.patch/);
    assert.throws(() => parseReleaseVersion("v0.1.0"), /not of the form major\.minor\.patch/);
  });

  it("validateZipEntries requires exe, bundle.nshc and app.json", () => {
    validateZipEntries([`${APP_NAME}.exe`, "nsh/bundle.nshc", "nsh/app.json"], APP_NAME);
    assert.throws(
      () => validateZipEntries([`${APP_NAME}.exe`, "nsh/app.json"], APP_NAME),
      /missing required entries.*nsh\/bundle\.nshc/,
    );
  });

  it("validateZipEntries accepts the <Name>/ top-level folder real nsh package writes", () => {
    validateZipEntries(
      [
        `${APP_NAME}/`,
        `${APP_NAME}/${APP_NAME}.exe`,
        `${APP_NAME}/nsh/`,
        `${APP_NAME}/nsh/app.json`,
        `${APP_NAME}/nsh/bundle.nshc`,
        `${APP_NAME}/nsh/capabilities.json`,
      ],
      APP_NAME,
    );
    assert.throws(
      () => validateZipEntries([`${APP_NAME}/${APP_NAME}.exe`, `${APP_NAME}/nsh/app.json`], APP_NAME),
      /missing required entries.*nsh\/bundle\.nshc/,
    );
  });

  it("validateIssArch accepts the matching token and rejects the other", () => {
    validateIssArch(issText("x64compatible"), "x64");
    validateIssArch(issText("arm64"), "arm64");
    assert.throws(() => validateIssArch(issText("x64compatible"), "arm64"), /does not allow arm64/);
    assert.throws(() => validateIssArch(issText("arm64"), "x64"), /does not allow x64/);
    assert.throws(() => validateIssArch("[Setup]\n", "x64"), /no ArchitecturesAllowed/);
  });

  it("validateIssArch requires ArchitecturesInstallIn64BitMode to match --arch", () => {
    const onlyAllowed = (token: string): string =>
      `[Setup]\nArchitecturesAllowed=${token}\n`;
    assert.throws(
      () => validateIssArch(onlyAllowed("arm64"), "arm64"),
      /no ArchitecturesInstallIn64BitMode/,
    );
    assert.throws(
      () => validateIssArch(onlyAllowed("x64compatible"), "x64"),
      /no ArchitecturesInstallIn64BitMode/,
    );
    const mismatched = (allowed: string, installIn64: string): string =>
      `[Setup]\nArchitecturesAllowed=${allowed}\nArchitecturesInstallIn64BitMode=${installIn64}\n`;
    assert.throws(
      () => validateIssArch(mismatched("arm64", "x64compatible"), "arm64"),
      /ArchitecturesInstallIn64BitMode=.*does not include arm64/,
    );
    assert.throws(
      () => validateIssArch(mismatched("x64compatible", "arm64"), "x64"),
      /ArchitecturesInstallIn64BitMode=.*does not include x64compatible/,
    );
    // Both-lines .iss passes for each arch, including a multi-token list.
    validateIssArch(mismatched("x64compatible arm64", "x64compatible arm64"), "x64");
    validateIssArch(mismatched("x64compatible arm64", "x64compatible arm64"), "arm64");
  });
});

describe("packageWindows (fake nsh / ISCC)", () => {
  it("happy path A: uses the installer `nsh package` produced and writes SHA256SUMS", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: true });
    const result = await packageWindows(
      packageOptions(root),
      fakeDeps(runner),
    );

    assert.equal(result.version, "0.1.19");
    assert.equal(result.build, 10019);
    assert.equal(result.patch, 19);
    assert.equal(result.installerSource, "nsh");
    assert.deepEqual(
      [...result.entryNames].sort(),
      ["SyncDoodad.exe", "nsh/app.json", "nsh/bundle.nshc"].sort(),
    );

    const zipPath = join(root, "release", "syncdoodad-0.1.19-windows-x64.zip");
    const setupPath = join(root, "release", "syncdoodad-0.1.19-windows-x64-setup.exe");
    assert.equal(result.zipPath, zipPath);
    assert.equal(result.setupPath, setupPath);
    assert.equal(await readFile(setupPath, "utf8"), "fake installer (nsh)");
    assert.deepEqual(
      zipEntryNames(await readFile(zipPath)).sort(),
      ["SyncDoodad.exe", "nsh/app.json", "nsh/bundle.nshc"].sort(),
    );

    const sums = await readFile(result.sha256sumsPath, "utf8");
    const entries = sums.trim().split("\n").map((line) => line.split(/\s+/));
    assert.deepEqual(
      entries.map(([, name]) => name).sort(),
      ["syncdoodad-0.1.19-windows-x64-setup.exe", "syncdoodad-0.1.19-windows-x64.zip"].sort(),
    );
    for (const [hash, name] of entries) {
      assert.equal(hash, sha256Hex(await readFile(join(root, "release", name as string))));
    }

    // Only `nsh` ran; the nsh-out staging dir is cleaned up by default.
    assert.equal(runner.calls.length, 1);
    assert.equal(runner.calls[0]?.command, "nsh");
    assert.equal(await pathExists(result.nshOutDir), false);
  });

  it("happy path B: compiles the installer with the fake ISCC.exe from PATH", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: false });
    const result = await packageWindows(
      packageOptions(root),
      fakeDeps(runner, "19", {
        which: (name) => (name === "ISCC.exe" ? "C:\\fake\\ISCC.exe" : undefined),
        exists: () => false,
      }),
    );

    assert.equal(result.installerSource, "iscc");
    assert.equal(runner.calls.length, 2);
    const isccCall = runner.calls[1];
    assert.equal(isccCall?.command, "C:\\fake\\ISCC.exe");
    assert.deepEqual(isccCall?.args, [join(resolve(root, ".nsh/out"), `${APP_NAME}.iss`)]);
    assert.equal(isccCall?.cwd, resolve(root, ".nsh/out"));

    const setupPath = join(root, "release", "syncdoodad-0.1.19-windows-x64-setup.exe");
    assert.equal(await readFile(setupPath, "utf8"), "fake installer (iscc)");
    const sums = await readFile(result.sha256sumsPath, "utf8");
    assert.match(sums, /syncdoodad-0\.1\.19-windows-x64\.zip/);
    assert.match(sums, /syncdoodad-0\.1\.19-windows-x64-setup\.exe/);
  });

  it("happy path B (explicit --iscc): uses the given ISCC.exe path", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: false });
    const result = await packageWindows(
      packageOptions(root, { iscc: "C:\\explicit\\ISCC.exe" }),
      fakeDeps(runner, "19", { exists: (path) => path === "C:\\explicit\\ISCC.exe" }),
    );

    assert.equal(result.installerSource, "iscc");
    assert.equal(runner.calls[1]?.command, "C:\\explicit\\ISCC.exe");
    assert.equal(
      await readFile(join(root, "release", "syncdoodad-0.1.19-windows-x64-setup.exe"), "utf8"),
      "fake installer (iscc)",
    );
  });

  it("end-to-end: derives --app-version 0.1.19 --build 10019 from dist/release.json 0.1 and git count 19", async () => {
    const root = await fixtureRoot("0.1.0");
    const runner = fakeRunner({ withSetup: true });
    const gitArgs: Array<readonly string[]> = [];
    const result = await packageWindows(
      packageOptions(root),
      {
        run: runner.run,
        gitRun: gitRunnerReturning("19", gitArgs),
        platform: "win32",
        env: {},
      },
    );

    assert.deepEqual(gitArgs, [["rev-list", "--count", "HEAD"]]);
    const nshCall = runner.calls[0];
    assert.equal(nshCall?.command, "nsh");
    assert.deepEqual(nshCall?.args.slice(0, 4), ["package", "--target", "windows", "-o"]);
    assert.equal(nshCall?.args[(nshCall?.args.indexOf("--app-version") ?? -1) + 1], "0.1.19");
    assert.equal(nshCall?.args[(nshCall?.args.indexOf("--build") ?? -1) + 1], "10019");
    assert.equal(nshCall?.cwd, resolve(root));
    assert.equal(result.version, "0.1.19");
    assert.equal(result.build, 10019);
  });

  it("fails naming the direct Inno Setup 6.7.3 download when no ISCC.exe exists anywhere", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: false });
    await assert.rejects(
      packageWindows(
        packageOptions(root),
        fakeDeps(runner, "19", { which: () => undefined, exists: () => false }),
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /ISCC\.exe not found/);
        assert.match(error.message, /%LOCALAPPDATA%\\Programs\\Inno Setup 6/);
        assert.match(error.message, /%ProgramFiles\(x86\)%\\Inno Setup 6/);
        assert.match(error.message, /%ProgramFiles%\\Inno Setup 6/);
        assert.match(
          error.message,
          /https:\/\/github\.com\/jrsoftware\/issrc\/releases\/download\/is-6_7_3\/innosetup-6\.7\.3\.exe/,
        );
        assert.match(
          error.message,
          /9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732/,
        );
        assert.match(error.message, /\/SILENT \/VERYSILENT \/CURRENTUSER/);
        assert.doesNotMatch(error.message, /winget/i);
        return true;
      },
    );
  });

  it("rejects a zip missing nsh/bundle.nshc", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({
      withSetup: true,
      zipEntries: [
        { name: "SyncDoodad.exe", data: Buffer.from("fake exe") },
        { name: "nsh/app.json", data: Buffer.from("{}") },
      ],
    });
    await assert.rejects(
      packageWindows(
        packageOptions(root),
        fakeDeps(runner),
      ),
      /missing required entries.*nsh\/bundle\.nshc/,
    );
  });

  it("rejects an x64 .iss for --arch arm64", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: true, issText: issText("x64compatible") });
    await assert.rejects(
      packageWindows(
        packageOptions(root, { arch: "arm64" }),
        fakeDeps(runner),
      ),
      /does not allow arm64/,
    );
  });

  it("rejects an arm64 .iss for --arch x64", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: true, issText: issText("arm64") });
    await assert.rejects(
      packageWindows(
        packageOptions(root),
        fakeDeps(runner),
      ),
      /does not allow x64/,
    );
  });

  it("accepts a matching arm64 .iss for --arch arm64", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: true, issText: issText("arm64") });
    const result = await packageWindows(
      packageOptions(root, { arch: "arm64" }),
      fakeDeps(runner),
    );
    assert.equal(result.arch, "arm64");
    assert.equal(result.setupPath, join(root, "release", "syncdoodad-0.1.19-windows-arm64-setup.exe"));
  });

  it("rejects a non-win32 host platform", async () => {
    const root = await fixtureRoot();
    const runner = fakeRunner({ withSetup: true });
    await assert.rejects(
      packageWindows(
        { rootDir: root, arch: "x64" },
        { run: runner.run, gitRun: gitRunnerReturning("19"), platform: "linux", env: {} },
      ),
      /Windows-only/,
    );
  });

  it("removes stale same-arch artifacts so SHA256SUMS does not retain a previous version", async () => {
    const root = await fixtureRoot();
    const releaseDir = join(root, "release");
    mkdirSync(releaseDir, { recursive: true });
    // A previous 0.1.0 x64 run left its zip and a SHA256SUMS entry behind.
    writeFileSync(join(releaseDir, "syncdoodad-0.1.0-windows-x64.zip"), "stale", "utf8");
    writeFileSync(
      join(releaseDir, "SHA256SUMS"),
      `${"a".repeat(64)}  syncdoodad-0.1.0-windows-x64.zip\n`,
      "utf8",
    );
    // A different arch's artifact must be left alone.
    writeFileSync(join(releaseDir, "syncdoodad-0.1.0-windows-arm64.zip"), "other arch", "utf8");

    const runner = fakeRunner({ withSetup: true });
    const result = await packageWindows(packageOptions(root), fakeDeps(runner));

    assert.equal(await pathExists(join(releaseDir, "syncdoodad-0.1.0-windows-x64.zip")), false);
    assert.equal(await pathExists(join(releaseDir, "syncdoodad-0.1.0-windows-arm64.zip")), true);
    const sums = await readFile(result.sha256sumsPath, "utf8");
    assert.equal(sums.includes("0.1.0"), false);
    assert.deepEqual(
      sums
        .trim()
        .split("\n")
        .map((line) => line.split(/\s+/)[1])
        .sort(),
      ["syncdoodad-0.1.19-windows-x64-setup.exe", "syncdoodad-0.1.19-windows-x64.zip"].sort(),
    );
  });
});
