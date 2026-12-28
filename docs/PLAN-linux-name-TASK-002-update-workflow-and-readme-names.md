# TASK-002 — Update workflow smoke check and README install file names

## Context

With `nsh.json` renamed (TASK-001), NSH emits `SyncDoodad.exe`,
`SyncDoodad.app` (and `Contents/MacOS/SyncDoodad`), and the Linux
`SyncDoodad/SyncDoodad` tree. Hard-coded spaced file names in the
workflow smoke check and README install instructions would then be
wrong even though the packagers (which derive names) are correct.
Depends on TASK-001.

## Task

- `.github/workflows/release.yml` macOS smoke check: replace
  `Sync Doodad.app` -> `SyncDoodad.app` and
  `Contents/MacOS/Sync Doodad` -> `Contents/MacOS/SyncDoodad` (both the
  required-file loop and the `file` invocation). Grep the whole
  workflow for any other spaced executable/bundle file name and fix it
  the same way (prose mentions of the app name are fine).
- `README.md`: update only file/path names in install instructions —
  e.g. `Sync Doodad.exe` -> `SyncDoodad.exe`, `Sync Doodad.app` ->
  `SyncDoodad.app`, and the Linux tarball layout
  `~/.local/opt/"Sync Doodad"/"Sync Doodad"` ->
  `~/.local/opt/SyncDoodad/SyncDoodad` (drop the now-unneeded quoting).
  Leave prose / headings / descriptive `Sync Doodad` mentions alone.

## Definition of Done

- No remaining `Sync Doodad` occurrence in `release.yml` or `README.md`
  denotes a file, executable, bundle, or install path (verify with
  grep; list any prose occurrences deliberately kept).
- `nsh.json` and `scripts/**` untouched by this task.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
