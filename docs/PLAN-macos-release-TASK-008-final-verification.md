# TASK-008 — Final verification of the whole turn

## Objective
Prove the turn end-to-end from a clean state, honestly recording
what could not be exercised on this Windows machine.

## Work
1. `pnpm install --frozen-lockfile` (if `node_modules` is stale),
   `pnpm run check`, `pnpm test`, `pnpm run lint`,
   `prek run --all-files`, `cargo test --manifest-path ext/Cargo.toml`
   (offline-safe), and `nsh test` + `nsh test
   plugins/wow/settings.test.tsx` if `nsh` is on PATH (record the
   result honestly; do not claim a macOS package build ran).
2. `git status --short` — clean except intended committed work;
   `git check-ignore` confirms the two `.idea/*.xml` files ignored.
3. Grep sweep for stale claims (TASK-007 list) across
   `AGENTS.md`, `docs/architecture.md`, `README.md`,
   `.github/workflows/release.yml`.
4. Confirm no `v*` tag was pushed and no release triggered; confirm
   no secrets/keys added; confirm `nsh.json` icon file exists and
   is 1024×1024.

## Definition of Done
- All gates green (or a specific, honest failure recorded with the
  exact command + output — not papered over). Final report lists
  each gate, the macOS-CI-only verification still owed (real
  `nsh package --target macos` on a Mac), and the deferred
  signing/notarisation/Mac App Store items. Commit any fix-ups.
