# Fix Linux NSH package executable name (`Sync Doodad` vs `SyncDoodad`)

## Objective

Fix the failed `v0.1.1` release (run 52200778622) Linux build. NSH
0.10.1 writes the Linux base-output directory as `Sync Doodad/` (display
name from `nsh.json`) but strips whitespace from the executable name,
producing `Sync Doodad/SyncDoodad`. `scripts/package-linux.ts`
`validateBaseOutputEntries` requires `Sync Doodad/Sync Doodad`, so every
Linux job fails before any format is published. The same assumption
exists in `scripts/arch-package.ts` (required executable, `0755` mode,
`usr/bin/<Name>` symlink), which derives the name from `nsh.json` via
`readAppIdentity` — as do the Windows and macOS packagers.

**Chosen resolution (confirmed by maintainer, twice): rename
`nsh.json` `"name"` to `SyncDoodad`** instead of adding a
whitespace-stripping helper. Every packager already derives executable
and bundle names from that one field, so the rename unifies Linux,
Windows, and macOS on the exact name NSH emits. Human-facing text that
is not a file/bundle name (window title, in-app headings, prose in
docs) keeps the spaced `Sync Doodad` display form; only the identity
fields NSH turns into bundle/executable/store names change. No
production script code needs to change — the work is the rename plus
every hard-coded spaced file-name expectation (workflow smoke check,
test fixtures, README install paths) and a regression guard.

## Verification guidelines

- `pnpm install --frozen-lockfile`
- `pnpm run check` (tsc --noEmit)
- `pnpm test` (node:test via tsx)
- `pnpm run lint` (eslint .)
- `prek run --all-files` must exit 0 before committing
- No real `nsh package` run is possible on this Windows dev machine;
  proven by fixture tests using the renamed identity. Do not claim a
  real Linux/Windows/macOS build happened.
- Each task: check the task file `[x]` when its Definition of Done is met,
  then commit.

## Open questions (answered)

1. Sanitization rule: whitespace-strip helper — **superseded** by the
   rename decision in Q4.
2. Arch `/usr/bin` entry: match the installed file — **automatic** under
   the rename (both become `SyncDoodad` via `readAppIdentity`).
3. Re-release: **new tag after the fix**, matching the new
   `git rev-list --count HEAD` (e.g. `v0.1.62`); do not tag/push during
   the fix — maintainer decision.
4. Scope: **rename `nsh.json` name to `SyncDoodad`** (confirmed twice).
   Identity fields only; human-facing display text keeps `Sync Doodad`.

## Tasks

### Phase 1 — Rename the identity

- [ ] [TASK-001-rename-nsh-json-name](./docs/PLAN-linux-name-TASK-001-rename-nsh-json-name.md)
- [ ] [TASK-002-update-workflow-and-readme-names](./docs/PLAN-linux-name-TASK-002-update-workflow-and-readme-names.md)

### Phase 2 — Tests and regression guard

- [ ] [TASK-003-update-test-identity](./docs/PLAN-linux-name-TASK-003-update-test-identity.md)
- [ ] [TASK-004-regression-guard-no-whitespace-name](./docs/PLAN-linux-name-TASK-004-regression-guard-no-whitespace-name.md)

### Phase 3 — Review and verification

- [ ] [TASK-005-refactor-review](./docs/PLAN-linux-name-TASK-005-refactor-review.md)
- [ ] [TASK-006-verify-and-audit](./docs/PLAN-linux-name-TASK-006-verify-and-audit.md)

## Task dependencies

- TASK-002 and TASK-003 depend on TASK-001.
- TASK-004 depends on TASK-001.
- TASK-005 depends on TASK-001..TASK-004.
- TASK-006 depends on TASK-005.
