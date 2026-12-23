# TASK-005 — Rust `ext/` modules (nshm:saves, nshm:lua, nshm:machine)

## Objective
Host-side Rust implementation of the three capability-sandboxed `nshm`
modules from `docs/architecture.md`, mirroring the TASK-004 contract,
tested with `cargo test`. Per NSH docs, `ext/` Rust ships with the host app
build and cannot go in a `.nshpkg` — so this crate must build/test
standalone (std-only, no `nsh-*` dependency) with a thin binding layer
feature-gated behind `nsh` for the host build.

## Work
- `ext/Cargo.toml`: package `syncdoodad-native`, edition 2021, std-only
  dependencies (none). Feature `nsh` (default off) reserved for the
  `#[native_module("syncdoodad/native")]` binding; if the binding code
  cannot be verified against a real `nsh` CLI in this environment, keep it
  as a clearly-marked, feature-gated stub file that is NOT compiled by
  default and document the exact `nsh add`/macro wiring needed — do not
  fake a working binding. Commit `Cargo.lock`.
- `ext/src/lua.rs`: parser/serializer + `extract_keys`/`patch_keys` with the
  same ignore-path semantics as TS; unit tests load the SAME golden
  fixtures from `test/fixtures/lua/` via `include_str!` relative paths
  (verify path depth works from `ext/`; fall back to duplicated fixture
  files under `ext/tests/fixtures/` with a note if `include_str!` crosses
  the crate boundary awkwardly — prefer shared, verify it).
- `ext/src/saves.rs`: path jail (lexical `..` rejection + canonicalize
  symlink check when the path exists), atomic write (temp in same dir +
  rename). Tests for escape, symlink escape, atomicity (no temp leftovers).
- `ext/src/machine.rs`: fingerprint hash (std-only SHA-256 implementation —
  write a small correct one or use FNV-1a? NO: machineId must match the TS
  definition in spirit; implement SHA-256 correctly with tests against
  known vectors, e.g. `sha256("abc")`), env overrides mirroring TS.
- `ext/src/lib.rs`: re-exports, doc comments stating capability model
  (plugins request logical roots; Rust canonicalizes and rejects escapes).
- `ext/README.md`: how the host binds these into `nshm:saves` /
  `nshm:lua` / `nshm:machine`, QuickJS budgets (call-time/memory), and that
  the TS worker uses the reference implementation until the host ships.

## Definition of Done
`cargo test` passes (run locally with the installed Rust 1.100; in CI on
all three OSes). Lua golden tests agree with TS on at least the shared
fixtures. `cargo fmt --check` and `cargo clippy -- -D warnings` pass.
Committed.
