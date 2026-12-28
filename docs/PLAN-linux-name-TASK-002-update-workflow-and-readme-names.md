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
- `nsh.json` `store.linux.archiveUrl` (pre-existing issue found by
  TASK-001, independent of the rename): it currently points at
  `Sync%20Doodad.tar.gz`, but `scripts/package-linux.ts` publishes the
  canonical `syncdoodad-<version>-linux-<arch>.tar.gz`. The store
  template substitutes `{version}` only — it cannot express the arch.
  Fix it to the canonical pattern using the version placeholder and
  the x86_64 arch, i.e.
  `https://github.com/cybtachyon/syncdoodad/releases/download/v{version}/syncdoodad-{version}-linux-x86_64.tar.gz`,
  and record in the commit message that the store archive link is
  x86_64-only (the store format has no arch placeholder). Do not change
  the other two `nsh.json` name fields from TASK-001.

## Definition of Done

- No remaining `Sync Doodad` occurrence in `release.yml` or `README.md`
  denotes a file, executable, bundle, or install path (verify with
  grep; list any prose occurrences deliberately kept).
- `store.linux.archiveUrl` no longer references `Sync Doodad.tar.gz`
  and matches the canonical published tarball name for x86_64.
- `scripts/**` untouched by this task.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
