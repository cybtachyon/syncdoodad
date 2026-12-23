/**
 * Preflight verification for CI and local development. Checks, in
 * order: Node >= 22, git, `tsc --noEmit`, the `node:test` suite,
 * `cargo test` (only when `ext/Cargo.toml` exists and cargo is on
 * PATH; a missing cargo is a warning locally), and
 * `prek run --all-files` (a missing prek is a warning locally).
 * `--strict` turns every warning into a failure; CI uses `--strict`.
 *
 * Run standalone: `pnpm run tsx -- scripts/verify.ts [--strict]`
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type CheckStatus = "pass" | "fail" | "warn" | "skip";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
}

export function parseNodeMajor(version: string): number | null {
  const match = /^v?(\d+)/.exec(version.trim());
  return match === null ? null : Number.parseInt(match[1] as string, 10);
}

export function nodeVersionOk(version: string): boolean {
  const major = parseNodeMajor(version);
  return major !== null && major >= 22;
}

export function parseVerifyArgs(argv: readonly string[]): { strict: boolean } {
  let strict = false;
  for (const token of argv) {
    if (token === "--strict") {
      strict = true;
    } else if (token === "--help" || token === "-h") {
      throw new Error("usage: verify [--strict]");
    } else {
      throw new Error(`unknown argument: ${token}`);
    }
  }
  return { strict };
}

function run(command: string, args: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv } = { cwd: process.cwd() }): SpawnSyncReturns<string> {
  return spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: "inherit",
    env: options.env ?? process.env,
  });
}

function probe(command: string, args: readonly string[]): boolean {
  const result = spawnSync(command, [...args], { encoding: "utf8" });
  return result.error === undefined && result.status === 0;
}

export interface RunVerifyOptions {
  rootDir: string;
  strict?: boolean;
  /** Defaults to `process.stdout.write` / `process.stderr.write`. */
  log?: (line: string) => void;
}

/** Run every preflight check; returns all results plus the overall verdict. */
export function runVerify(options: RunVerifyOptions): { results: CheckResult[]; ok: boolean } {
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const rootDir = resolve(options.rootDir);
  const results: CheckResult[] = [];
  const record = (result: CheckResult): void => {
    results.push(result);
    log(`[${result.status.toUpperCase()}] ${result.name}: ${result.detail}`);
  };

  record(
    nodeVersionOk(process.version)
      ? { name: "node >=22", status: "pass", detail: process.version }
      : { name: "node >=22", status: "fail", detail: `found ${process.version}` },
  );

  if (probe("git", ["--version"])) {
    record({ name: "git", status: "pass", detail: "on PATH" });
  } else {
    record({ name: "git", status: "fail", detail: "git not found on PATH" });
  }

  const tscBin = join(rootDir, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tscBin)) {
    record({ name: "tsc --noEmit", status: "fail", detail: "typescript not installed (run pnpm install)" });
  } else {
    const tsc = run(process.execPath, [tscBin, "--noEmit"], { cwd: rootDir });
    record(
      tsc.status === 0
        ? { name: "tsc --noEmit", status: "pass", detail: "type check clean" }
        : { name: "tsc --noEmit", status: "fail", detail: `exited ${tsc.status ?? "unknown"}` },
    );
  }

  const tsxBin = join(rootDir, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsxBin)) {
    record({ name: "test suite", status: "fail", detail: "tsx not installed (run pnpm install)" });
  } else {
    const tests = run(process.execPath, [tsxBin, "--test", "test/**/*.test.ts"], { cwd: rootDir });
    record(
      tests.status === 0
        ? { name: "test suite", status: "pass", detail: "node:test green" }
        : { name: "test suite", status: "fail", detail: `exited ${tests.status ?? "unknown"}` },
    );
  }

  const cargoManifest = join(rootDir, "ext", "Cargo.toml");
  if (!existsSync(cargoManifest)) {
    record({ name: "cargo test", status: "skip", detail: "ext/Cargo.toml not present" });
  } else if (!probe("cargo", ["--version"])) {
    record({ name: "cargo test", status: "warn", detail: "cargo not found on PATH (CI always has it)" });
  } else {
    const cargo = run("cargo", ["test", "--manifest-path", cargoManifest], {
      cwd: rootDir,
      env: { ...process.env, CARGO_NET_OFFLINE: "true" },
    });
    record(
      cargo.status === 0
        ? { name: "cargo test", status: "pass", detail: "ext/ crate green" }
        : { name: "cargo test", status: "fail", detail: `exited ${cargo.status ?? "unknown"}` },
    );
  }

  if (!probe("prek", ["--version"])) {
    record({ name: "prek run --all-files", status: "warn", detail: "prek not found on PATH" });
  } else {
    const prek = run("prek", ["run", "--all-files"], { cwd: rootDir });
    record(
      prek.status === 0
        ? { name: "prek run --all-files", status: "pass", detail: "all hooks clean" }
        : { name: "prek run --all-files", status: "fail", detail: `exited ${prek.status ?? "unknown"}` },
    );
  }

  const hasFail = results.some((result) => result.status === "fail");
  const hasWarn = results.some((result) => result.status === "warn");
  const ok = !hasFail && !(options.strict === true && hasWarn);
  return { results, ok };
}

function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

function main(): number {
  try {
    const { strict } = parseVerifyArgs(process.argv.slice(2));
    const { ok } = runVerify({ rootDir: repoRoot(), strict });
    if (ok) {
      process.stdout.write(strict ? "verify: all checks passed (strict)\n" : "verify: all checks passed\n");
      return 0;
    }
    process.stderr.write(strict ? "verify: FAILED (strict)\n" : "verify: FAILED\n");
    return 1;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
