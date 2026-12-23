# TASK-002 — prek linting, AGENTS.md, license

## Objective
Per-commit linting/static analysis via prek, and replace every `@todo` in
`AGENTS.md` with accurate, non-obvious project knowledge.

## Work
- `.pre-commit-config.yaml` (prek-compatible, same format as pre-commit):
  - standard hooks: `trailing-whitespace`, `end-of-file-fixer`,
    `check-yaml`, `check-toml`, `check-json`, `mixed-line-endings`
    (pre-commit-hooks v5.x, pinned by rev).
  - local hooks (entry runs after `pnpm install`): `eslint --fix` on staged
    `*.ts`/`*.tsx` (via `node_modules/.bin/eslint`), `tsc --noEmit` on any
    commit touching `*.ts`, `cargo fmt --check` + `cargo clippy
    -- -D warnings` when `ext/**` is staged (skip gracefully if cargo
    absent, but fail if `CARGO_MISSING_OK` unset? — keep simple: require
    cargo in CI; locally, hook uses `if command -v cargo` guard only for
    fmt/clippy and prints a warning).
  - `prek install` documented; add `.pre-commit-config.yaml` check that
    `prek run --all-files` passes.
  - Ensure hooks are idempotent and do not require network.
- `AGENTS.md` fully rewritten (no `@todo` remains): what Sync Doodad is,
  staging-only rule, Class A/B rules, dual runtime (headless TS worker vs
  NSH host + QuickJS), ext/ Rust is host-only (not in .nshpkg), capabilities
  sandbox, Syncthing sidecar contract, debounce/mutex/snapshot rules,
  deferred scope (cloud plugins, Dark Souls), how to run tests/lint/pipeline
  (`npm run tsx -- scripts/...`), CI/release flow, gotchas (no WoW on dev
  machine, fixture trees, Windows line endings, NSH 0.10.1 quirks).
- `LICENSE`: Mozilla Public License 2.0 full text (architecture requires
  SyncThing-compatible MPL-2.0). Add `license` field consistency.
- `CHANGELOG.md` skeleton with `## [Unreleased]`.

## Definition of Done
`prek run --all-files` exits 0 (install prek if needed; if installation is
impossible, `python -m pip install prek` fallback and document it).
`grep -r '@todo' AGENTS.md` empty. LICENSE present. Committed.
