# Fix every distinct failure in release run 52200778622

## Objective

Release run 52200778622 (`workflow_dispatch`, head `001195c`) failed in
every build job, each for a different reason (verified via the GitHub
Actions API job/step table — logs are auth-gated, no `gh`/token here):

1. **Windows x64** — `Install Inno Setup 6 (pinned)` succeeded but
   `Verify ISCC.exe` failed. The winget manifest for
   `JRSoftware.InnoSetup` 6.7.3 ships only **x86** installers with a
   machine scope (`/ALLUSERS`, installs to
   `C:\Program Files (x86)\Inno Setup 6`) and a user scope
   (`/CURRENTUSER`); the runner picked machine scope, while the verify
   step (and `findIscc` in `scripts/package-windows.ts`) only looked at
   `%LOCALAPPDATA%\Programs\Inno Setup 6`.
2. **Windows ARM64** — `Install Inno Setup 6 (pinned)` itself failed:
   winget cannot install the x86-only package on the ARM64 runner.
   Inno Setup's compiler is x86 (runs under emulation on Windows 11
   ARM64) and the generated `.iss` already targets `arm64`, so the
   install method — not Inno Setup — is the blocker.
3. **macOS universal** — `Package macOS release` failed. Two causes,
   both proven from NSH 0.10.1 source (`crates/nsh-cli/src/package.rs`,
   `crates/nsh-cli/src/runtime.rs`): (a) `--arch universal` needs an
   x86_64 `nsh-macos-app` runner, but the installed distribution only
   ships the host-arch (arm64) runner and `runtime::locate` has no
   download path for the other arch — the workflow comment claiming
   "no Rust toolchain / extra Rust target needed" was an untested
   assumption; a fat (universal) runner passes both arch checks, so
   the fix is to `lipo` the arm64 and x86_64 distributions together.
   (b) NSH derives the executable name by keeping only ASCII
   alphanumerics (`Sync Doodad` → `SyncDoodad`) on **all** desktop
   targets while the `.app` directory keeps the display name — already
   resolved by the local, unpushed identity rename to `SyncDoodad`
   (commits `b265a69`..`1ad1895`).
4. **Linux x86_64 + aarch64** — `Package Linux release` failed on
   `base nsh package output is missing required entries: Sync
   Doodad/Sync Doodad` (same alphanumeric-executable rule). **Already
   fixed locally** by the identity rename; this plan only re-confirms
   it and folds it into the same re-release.

## Verification guidelines

- `pnpm install --frozen-lockfile`
- `pnpm run check` (tsc --noEmit)
- `pnpm test` (node:test via tsx)
- `pnpm run lint` (eslint .)
- `prek run --all-files` must exit 0 before committing
- Windows ISCC discovery is testable locally on this x64 Windows
  machine (unit probes + `findIscc` against the real install). The
  ARM64 and macOS steps can only be proven by CI; record that
  honestly. Do not claim a Windows ARM64 or macOS build happened.
- Each task: check the task file `[x]` when its Definition of Done is
  met, then commit.

## Open questions (answered)

1. Windows Inno install: **direct pinned download** (SHA-256-verified,
   silent `/CURRENTUSER`), bypassing winget.
2. macOS universal: **fat-lipo** of the arm64 and x86_64 NSH
   distributions in CI.
3. Push: **commit locally only**; present push + `v0.1.<count>` tag
   steps for the maintainer.
4. Windows ARM64 installer: **rely on x86 `ISCC.exe` emulation**, with
   the `.iss` carrying both
   `ArchitecturesAllowed=arm64` and
   `ArchitecturesInstallIn64BitMode=arm64`. Verified: NSH 0.10.1
   already emits both lines (its own tests assert them), so TASK-002
   extends our `validateIssArch` to require the second line too,
   locking the requirement in against NSH regressions.

## Tasks

### Phase 1 — Windows Inno Setup

- [x] [TASK-001-inno-direct-download](./docs/PLAN-release-builds-TASK-001-inno-direct-download.md)
- [x] [TASK-002-iscc-program-files-discovery](./docs/PLAN-release-builds-TASK-002-iscc-program-files-discovery.md)

### Phase 2 — macOS universal

- [x] [TASK-003-macos-universal-runner](./docs/PLAN-release-builds-TASK-003-macos-universal-runner.md)
- [x] [TASK-004-packager-executable-name-audit](./docs/PLAN-release-builds-TASK-004-packager-executable-name-audit.md)

### Phase 3 — Review and verification

- [ ] [TASK-005-refactor-review](./docs/PLAN-release-builds-TASK-005-refactor-review.md)
- [ ] [TASK-006-verify-and-release-steps](./docs/PLAN-release-builds-TASK-006-verify-and-release-steps.md)

## Task dependencies

- TASK-002 depends on TASK-001 (same install-location contract).
- TASK-003 is independent of Phase 1.
- TASK-004 depends on TASK-001..TASK-003.
- TASK-005 depends on TASK-001..TASK-004.
- TASK-006 depends on TASK-005.
