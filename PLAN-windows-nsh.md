# Plan: Windows NSH native release (exe zip + Inno Setup 6 installer)

## Objective

Update the GitHub release workflow and the pipeline that drives the Rust
`nsh` CLI so release jobs build the Native Shell app with
`nsh package --target windows`, producing both:

1. A `.zip` containing the compiled native `<Name>.exe` beside its
   `nsh/` bundle (`bundle.nshc`, `app.json`), and
2. An Inno Setup **6** installer (`<Name>-setup.exe`, auto-compiled by
   `nsh package` when Inno Setup 6 is installed), per-user, no admin
   rights.

**Headless releases are dropped entirely** (user decision): no more
`compile.ts` → `build-release.ts` JS-bundle archives in the release
workflow. Linux/macOS binary packaging is deferred to a later turn.
The release matrix for this turn is Windows only: `windows-latest`
(x64) and `windows-11-arm` (arm64), both attempted, failing loudly on
arch mismatch. Signing stays deferred (exe/installer are unsigned, as
the docs state). No `.nshpkg`, no `ext/` `nsh` binding enablement, no
change to sync semantics.

Verified against the pinned NSH 0.10.1 docs
(https://nsh.dev/versions/v0.10.1/docs/windows/ and
https://nsh.dev/versions/v0.10.1/docs/packaging/) and a local probe:
`nsh package --target windows -o <dir>` from the repo root (entry from
`nsh.json`) wrote `<dir>/Sync Doodad/`, `<dir>/Sync Doodad.zip`,
`<dir>/Sync Doodad.iss`, and warned the installer was skipped because
Inno Setup 6 was absent. `nsh` 0.10.1 only auto-compiles the installer
when Inno Setup 6 is found (winget id `JRSoftware.InnoSetup`, 6.7.3 at
probe time) — the user confirmed Inno Setup 6 over the originally
requested 7 (twice), so the installer is built by Inno Setup 6. The
TSX app is packaged with the prebuilt runner — no Rust toolchain is
needed for the TSX package itself; `nsh` is the Rust CLI being driven.

**Combinatorial versioning** (user decision): major and minor come
from `dist/release.json` (via `generate.ts` ← `package.json`); the
patch component is derived automatically as `git rev-list --count
HEAD` (commit count, 19 at plan time). The effective `--app-version`
is `major.minor.<commitCount>` and `--build` is
`((major * 100) + minor) * 10000 + patch` (patch must be < 10000,
else fail). `package-windows.ts` must implement this with an
injectable git runner and unit-test the formula. The README must gain
clear release-process instructions (prepare, bump major/minor, tag,
push) so future developers can power the workflow.

## Verification guidelines

- `pnpm install --frozen-lockfile`, `pnpm run check`, `pnpm test`,
  `pnpm run lint`, `prek run --all-files` must pass before each commit.
- `cargo test` in `ext/` must stay green (no Rust crate changes expected;
  re-run to prove it).
- New pipeline code follows the existing `scripts/*.ts` pattern:
  exported pure helpers + injectable runner/deps, `node:test` coverage
  with fixtures, no `any`, no network in tests.
- A Windows packaging run must leave `release/SHA256SUMS` verifying
  (`sha256sum -c` / PowerShell equivalent) over every Windows artifact.
- Do not claim a real GUI launch, real WoW/Syncthing run, or a real
  Inno Setup compile unless it was actually executed on this machine;
  record probe results honestly in the task file / final report.
- Do not tag a release (`v*`) as part of this work.

## Decisions (questionnaire, recorded 2026-12-27)

1. **Rust CLI driver:** TypeScript script `scripts/package-windows.ts`
   shells out to the Rust `nsh` CLI (not a new Rust binary in `ext/`).
2. **Headless releases:** Drop entirely. Windows ships NSH native
   artifacts only; Linux/macOS binary packaging is a later turn.
   `scripts/build-release.ts` / `compile.ts` stay in the repo but are
   no longer used by the release workflow.
3. **Inno Setup:** Inno Setup **6**, pinned `JRSoftware.InnoSetup`
   6.7.3 via winget, so `nsh package` auto-compiles `-setup.exe`.
   Keep an `ISCC.exe` fallback in the script for robustness.
4. **Windows ARM64:** Attempt native packaging on `windows-11-arm`
   too; validate the generated `.iss` `ArchitecturesAllowed` against
   `--arch` and fail loudly on mismatch.
5. **Version/build:** Combinatorial — major/minor from
   `dist/release.json`, patch = `git rev-list --count HEAD`; effective
   version `major.minor.<count>`, build `((major*100)+minor)*10000+count`.
   README gains release-process instructions.

## Task dependencies

- TASK-001 → TASK-002 → TASK-003 (refactor of Phase 1)
- TASK-003 → TASK-004 (workflow uses the finished script)
- TASK-004 → TASK-005 (docs describe what the workflow actually does)
- TASK-005 → TASK-006 (end-to-end verification of the shipped flow)
- TASK-006 → TASK-007 (refactor of Phases 2–3)

## Tasks

### Phase 1 — Windows packaging script

- [x] [TASK-001-package-windows-script](./docs/PLAN-windows-nsh-TASK-001-package-windows-script.md)
- [x] [TASK-002-package-windows-tests](./docs/PLAN-windows-nsh-TASK-002-package-windows-tests.md)
- [x] [TASK-003-refactor-phase1](./docs/PLAN-windows-nsh-TASK-003-refactor-phase1.md)

### Phase 2 — Workflow and docs

- [x] [TASK-004-release-workflow](./docs/PLAN-windows-nsh-TASK-004-release-workflow.md)
- [x] [TASK-005-docs-update](./docs/PLAN-windows-nsh-TASK-005-docs-update.md)

### Phase 3 — End-to-end verification

- [x] [TASK-006-e2e-windows-verify](./docs/PLAN-windows-nsh-TASK-006-e2e-windows-verify.md)
- [x] [TASK-007-refactor-phases-2-3](./docs/PLAN-windows-nsh-TASK-007-refactor-phases-2-3.md)
