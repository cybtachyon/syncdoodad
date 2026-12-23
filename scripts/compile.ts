/**
 * Compile the worker for release:
 * 1. `tsc -p tsconfig.build.json` (exit code propagated).
 * 2. Bundle the CLI entry (`scripts/cli.ts`, which imports `src/cli.ts`
 *    and therefore the whole `plugins/wow` worker) into a single
 *    `dist/syncdoodad.mjs` with **esbuild** (dev dependency). esbuild
 *    is the right tool here: the bundle is Node-only (the headless
 *    worker), so QuickJS compatibility is not required; esbuild gives
 *    one self-contained file with Node built-ins left external.
 *    Plain `tsc` emit + a launcher would ship dozens of files and a
 *    path-sensitive entry, which is worse for a zip/tar.gz release.
 * 3. Assert the bundle actually runs: `node dist/syncdoodad.mjs --help`
 *    must exit 0 and print the CLI help.
 * 4. Emit the WoW plugin manifest as JSON from the manifest module:
 *    `plugins/wow/manifest.json` (source-tree artifact, gitignored) and
 *    its mirror under the build output tree.
 *
 * Run standalone: `pnpm run tsx -- scripts/compile.ts [--out-dir DIR]`
 */
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as esbuild from "esbuild";

import { WOW_MANIFEST } from "../plugins/wow/manifest.js";

export function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function parseCompileArgs(argv: readonly string[]): { outDir: string } {
  let outDir = "dist";
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index] as string;
    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const inline = equals === -1 ? undefined : token.slice(equals + 1);
    if (name === "--out-dir") {
      if (inline !== undefined) {
        outDir = inline;
      } else {
        const next = argv[index + 1];
        if (next === undefined) throw new Error("--out-dir requires a value");
        outDir = next;
        index++;
      }
    } else if (name === "--help" || name === "-h") {
      throw new Error("usage: compile [--out-dir DIR]");
    } else {
      throw new Error(`unknown argument: ${token}`);
    }
  }
  return { outDir };
}

/** Run `tsc -p tsconfig.build.json`; returns tsc's exit code. */
export function runTsc(rootDir: string): number {
  const tscBin = join(rootDir, "node_modules", "typescript", "bin", "tsc");
  const result = spawnSync(process.execPath, [tscBin, "-p", "tsconfig.build.json"], {
    cwd: rootDir,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.error !== undefined) {
    throw new Error(`failed to run tsc: ${result.error.message}`);
  }
  return result.status ?? 1;
}

/** Bundle `scripts/cli.ts` (→ `src/cli.ts` + `plugins/wow`) into one ESM file. */
export async function bundleWorker(rootDir: string, outDir: string): Promise<string> {
  const outfile = join(resolve(rootDir, outDir), "syncdoodad.mjs");
  await mkdir(dirname(outfile), { recursive: true });
  await esbuild.build({
    entryPoints: [join(rootDir, "scripts", "cli.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    logLevel: "info",
  });
  return outfile;
}

/** Smoke-assert the bundle runs: `node <bundle> --help` exits 0 with help text. */
export function assertBundleRuns(bundlePath: string): void {
  const result = spawnSync(process.execPath, [bundlePath, "--help"], { encoding: "utf8" });
  if (result.error !== undefined) {
    throw new Error(`failed to run bundle ${bundlePath}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `bundle smoke test failed: node ${bundlePath} --help exited ${result.status ?? "unknown"}: ${result.stderr.trim()}`,
    );
  }
  if (!result.stdout.includes("syncdoodad") || !result.stdout.includes("Usage:")) {
    throw new Error(`bundle smoke test failed: --help output did not look like syncdoodad help:\n${result.stdout}`);
  }
}

/** Emit `plugins/wow/manifest.json` (and the build-tree mirror) from WOW_MANIFEST. */
export async function emitManifest(rootDir: string, outDir: string): Promise<string[]> {
  const text = `${JSON.stringify(WOW_MANIFEST, null, 2)}\n`;
  const targets = [
    join(rootDir, "plugins", "wow", "manifest.json"),
    join(resolve(rootDir, outDir), "plugins", "wow", "manifest.json"),
  ];
  const written: string[] = [];
  for (const target of targets) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text, "utf8");
    written.push(target);
  }
  return written;
}

export interface CompileResult {
  bundlePath: string;
  manifestPaths: string[];
}

/** Full compile: tsc, bundle, smoke-assert, manifest. Throws on any failure. */
export async function compileAll(rootDir: string, outDir = "dist"): Promise<CompileResult> {
  const tscStatus = runTsc(rootDir);
  if (tscStatus !== 0) {
    throw new Error(`tsc -p tsconfig.build.json failed with exit code ${tscStatus}`);
  }
  const bundlePath = await bundleWorker(rootDir, outDir);
  assertBundleRuns(bundlePath);
  const manifestPaths = await emitManifest(rootDir, outDir);
  return { bundlePath, manifestPaths };
}

async function main(): Promise<number> {
  try {
    const { outDir } = parseCompileArgs(process.argv.slice(2));
    const result = await compileAll(repoRoot(), outDir);
    process.stdout.write(
      `bundle: ${result.bundlePath}\nmanifest: ${result.manifestPaths.join(", ")}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
