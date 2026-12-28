# TASK-004 — Audit all packagers against NSH's executable-name rule

## Context

NSH 0.10.1 derives the desktop executable name by keeping only ASCII
alphanumerics (`executable_name` in `crates/nsh-cli/src/package.rs`)
while bundle/directory names keep the display name. The local
identity rename (`Sync Doodad` → `SyncDoodad`, unpushed) makes all
names coincide, but this task proves no packager, workflow smoke
check, test fixture, or doc still hard-codes a spaced executable or
bundle path that NSH will never emit. Depends on TASK-001..TASK-003.

## Task

- Grep `scripts/`, `.github/workflows/`, `test/`, `README.md`, and
  `AGENTS.md` for `Sync Doodad` occurrences that denote a file,
  executable, bundle, zip, or install path (not prose/headings/UI
  text/desktop-file `Name=` contents). Fix any found, in the same
  style as the previous rename; expected result: none remain.
- Confirm `package-linux.ts` (`SyncDoodad/SyncDoodad`), `arch-package.ts`
  (executable + `usr/bin/SyncDoodad`), `package-windows.ts`
  (`SyncDoodad.zip` / `.iss` / `-setup.exe`, `SyncDoodad.exe`),
  `package-macos.ts` (`SyncDoodad.app/Contents/MacOS/SyncDoodad`), and
  the Linux/macOS workflow smoke checks all derive from
  `readAppIdentity` / `readAppName` with the renamed identity.
- Record the grep result in the commit message.
- Fix stale winget references found by TASK-001/TASK-002: the
  `ISCC_INSTALL_HINT` in `scripts/package-windows.ts` and the manual
  Inno install line in `README.md` (~line 263) still say
  `winget install --exact --id JRSoftware.InnoSetup --version 6.7.3`.
  Replace both with the direct-download instruction used by CI:
  download `innosetup-6.7.3.exe` from the jrsoftware GitHub release
  (`is-6_7_3` tag) and run it with `/SILENT /VERYSILENT /CURRENTUSER`,
  verifying the SHA-256
  `9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732`.
  Keep the hint text short and actionable (it appears in the
  `resolveIsccPath` error).

## Definition of Done

- No spaced file/executable/bundle path remains in the audited set
  (prose occurrences listed and deliberately kept).
- `pnpm run check` and `pnpm test` pass.
- Task checked `[x]` in `PLAN-release-builds.md` index and committed.
