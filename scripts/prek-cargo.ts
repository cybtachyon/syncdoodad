/* eslint-disable no-console -- CLI hook: console is its output channel */
/**
 * Prek local hook: `cargo fmt --check` + `cargo clippy -- -D warnings`
 * for the Rust `ext/` crate.
 *
 * Invoked from .pre-commit-config.yaml via
 * `node_modules/.bin/tsx scripts/prek-cargo.ts` when `ext/**` is staged.
 * Kept as a TypeScript script (not a shell snippet) so it works the same
 * on Windows, Linux, and macOS, and so `npm run check` / `npm run lint`
 * cover it.
 *
 * Behaviour:
 * - No `ext/Cargo.toml` yet (TASK-005 has not landed): warn, exit 0.
 * - No cargo on PATH: warn, exit 0 locally; fail when CI is set or
 *   `PREK_CARGO_REQUIRED=1`, so CI cannot silently skip the Rust checks.
 * - Otherwise run fmt then clippy with `CARGO_NET_OFFLINE=true` (the
 *   ext/ crate is std-only) and propagate the first failure.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CARGO_MISSING_REQUIRED =
  process.env.CARGO_MISSING_OK !== "1" &&
  (process.env.CI === "true" || process.env.PREK_CARGO_REQUIRED === "1");

function findRepoRoot(): string {
  // Hooks run from the repo root, but fall back to the location of this
  // script (scripts/ -> repo root) so direct invocation also works.
  if (existsSync(join(process.cwd(), "ext", "Cargo.toml"))) {
    return process.cwd();
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  return resolve(scriptDir, "..");
}

function run(args: string[], env: NodeJS.ProcessEnv): number {
  const result = spawnSync("cargo", args, {
    encoding: "utf8",
    env,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`prek-cargo: failed to run cargo: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function main(): number {
  const root = findRepoRoot();
  const manifestPath = join(root, "ext", "Cargo.toml");

  if (!existsSync(manifestPath)) {
    console.warn(
      "prek-cargo: ext/Cargo.toml not present yet (TASK-005); skipping Rust checks.",
    );
    return 0;
  }

  const probe = spawnSync("cargo", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    const message =
      "prek-cargo: cargo not found on PATH; skipping fmt/clippy.";
    if (CARGO_MISSING_REQUIRED) {
      console.error(`${message} (required: CI or PREK_CARGO_REQUIRED=1)`);
      return 1;
    }
    console.warn(message);
    return 0;
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CARGO_NET_OFFLINE: "true",
  };

  const fmt = run(["fmt", "--manifest-path", manifestPath, "--check"], env);
  if (fmt !== 0) return fmt;

  return run(
    ["clippy", "--manifest-path", manifestPath, "--", "-D", "warnings"],
    env,
  );
}

process.exit(main());
