# TASK-003 — Update test fixtures to the renamed identity

## Context

Pipeline tests define `const APP_NAME = "Sync Doodad"` and write fixture
`nsh.json` files / fake `nsh` outputs from it. They are internally
consistent, so they pass either way — but they no longer reflect the
real identity, and hard-coded spaced expectations (e.g. macOS
`Contents/MacOS/Sync Doodad`, Windows `Sync Doodad.exe`) would assert a
name NSH will never emit again. Depends on TASK-001.

## Task

In `test/pipeline-package-linux.test.ts`, `test/pipeline-arch.test.ts`,
`test/pipeline-package-windows.test.ts`, and
`test/pipeline-package-macos.test.ts`:

- `APP_NAME`: `"Sync Doodad"` -> `"SyncDoodad"`.
- Every hard-coded spaced executable/bundle path built from that
  identity (`.exe`, `.app/Contents/MacOS/…`, nested `<Name>/…` entries,
  error-message regexes) -> the `SyncDoodad` form.
- Leave desktop-file *contents* fixtures (`Name=Sync Doodad` inside a
  generated `.desktop` body) and other human-display strings alone —
  they are not file names and no assertion checks them against
  `nsh.json`.

No production code changes. If a test hard-codes a spaced name in a
place not covered by `APP_NAME`, fix it and note it.

Also fix `AGENTS.md` (found by TASK-002): lines describing the macOS
artifact as a `Sync Doodad.app` zip are file names, not prose — update
them to `SyncDoodad.app`. Leave the `AGENTS.md` heading/prose
`Sync Doodad` mentions alone, and leave `CHANGELOG.md` historical
entries alone.

## Definition of Done

- `grep -rn 'Sync Doodad' test/pipeline-*.test.ts` shows only
  deliberately-kept display-text occurrences (list them).
- `pnpm test` passes for all four files.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
