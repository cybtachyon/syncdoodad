# TASK-003 — macOS: make the NSH runner universal before packaging

## Context

Run 52200778622: `build-macos` `Package macOS release` failed.
NSH 0.10.1 `macos_runners` (`crates/nsh-cli/src/package.rs`) needs an
`nsh-macos-app` for each `--arch universal` triple, but the installed
distribution ships only the host-arch runner and `runtime::locate`
(`crates/nsh-cli/src/runtime.rs`) has no download path for MacOs (its
component is `None`). A **fat** runner passes both arch checks and
`install_macos_runner` thins each slice, so lipo-ing the two
distributions together fixes it without Rust or a source build. The
x86_64 distribution is `nsh-macos-x86_64.tar.gz` at the same
`longbridge/nsh` `v${NSH_VERSION}` release as `nsh-macos-arm64`.

## Task

In `.github/workflows/release.yml` `build-macos` job, after `Set up
NSH`, add a step `Make NSH macOS runner universal` (bash):

- Locate the installed runner: `nsh_bin="$(command -v nsh)"`,
  `install_dir="$(cd "$(dirname "$nsh_bin")/.." && pwd)"`,
  `runner="$install_dir/runtime/macos/nsh-macos-app"`; fail if absent.
- If `lipo -archs "$runner"` already contains both `arm64` and
  `x86_64`, skip (idempotent on a cached install).
- Otherwise download `nsh-macos-x86_64.tar.gz` and its `.sha256` from
  `https://github.com/longbridge/nsh/releases/download/v${NSH_VERSION}/`
  (curl `--retry 3`, same pattern as the appimagetool step), verify
  the digest (`shasum -a 256 -c`), extract `runtime/macos/nsh-macos-app`
  from the archive to `$RUNNER_TEMP/`, assert `lipo -archs` is exactly
  `x86_64`, back up the arm64 runner, and
  `lipo -create <arm64> <x86_64> -output <runner>`.
- Assert the final `lipo -archs` contains both `arm64` and `x86_64`;
  restore the backup and fail if the merge fails.
- Fix the stale comment above the job claiming universal needs "no
  Rust toolchain / extra Rust target" to describe the lipo step, and
  add one line to `scripts/package-macos.ts` prerequisites noting the
  universal runner must be fat (CI lipo step) — no code change.

## Definition of Done

- Step downloads, verifies, and merges exactly as specified; final
  assertion requires both archs.
- No other `build-macos` step changed except the stale comment.
- `pnpm run check` passes (header-only script change).
- Task checked `[x]` in `PLAN-release-builds.md` index and committed.
