# TASK-013 — GitHub Actions workflows

## Objective
CI on every push/PR, and a tag-triggered release that generates, compiles
and builds artifacts and publishes a GitHub Release.

## Work
- `.github/workflows/ci.yml`: triggers push + pull_request on `main`;
  matrix: `windows-latest`, `ubuntu-latest`, `macos-latest`. Steps:
  `actions/checkout@v4`, `pnpm/action-setup@v4` (pin version),
  `actions/setup-node@v4` (node from `mise.toml`), `rustup` via
  `dtolnay/rust-toolchain@stable`, `native-shell/setup-nsh@v1` with
  `version: "0.10.1"`, `pnpm install --frozen-lockfile`, `pnpm run check`,
  `pnpm test`, `cargo test` (in `ext/`), `nsh test` (guarded: if the
  action/CLI fails, fail CI — do not silently skip), `pnpm run lint`,
  `prek run --all-files` (install prek via pip/uv in a step).
- `.github/workflows/release.yml`: triggers `push` tags `v*` +
  `workflow_dispatch` (with `tag` input). Jobs:
  1. `verify` (ubuntu): checkout, install toolchains, `scripts/verify.ts
     --strict`.
  2. `build` matrix windows/ubuntu/macos × arch (x86_64; arm64 only on
     macos/ubuntu where runners exist — use `windows-latest`,
     `windows-11-arm` if available, else skip arm64 Windows with a
     comment): `scripts/generate.ts`, `scripts/compile.ts`,
     `scripts/build-release.ts` (with `BUNDLE_SYNTCHING` secret/flag
     defaulting off until a maintainer opts in — document), upload
     artifacts (`actions/upload-artifact@v4`).
  3. `publish`: needs build; downloads artifacts, verifies SHA256SUMS,
     creates the GitHub Release with `softprops/action-gh-release@v2`
     (pinned) using generated notes + all artifacts. `permissions:
     contents: write` only on this job.
- All `uses:` pinned to major tags (v4/v1/v2 as above) with a comment
  where a SHA pin is expected by policy. No secrets required for the
  default path; Ed25519 `.nshpkg` signing is a documented follow-up
  (needs a maintainer key secret).
- Local dry-run: run every workflow step's script locally in sequence
  (except the publish step) and record the result in the commit message.

## Definition of Done
Both workflow files parse (YAML lint via prek), steps reference real
scripts, local dry-run of generate→compile→build-release succeeds.
Pushing a `v*` tag is attempted only in TASK-015. Committed.
