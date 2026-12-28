# TASK-001 — Rename `nsh.json` identity to `SyncDoodad`

## Context

Run 52200778622: NSH 0.10.1 emitted `Sync Doodad/SyncDoodad` (directory
keeps the space, executable does not), but all packagers derive the
executable name from `nsh.json` `"name"` (`Sync Doodad`) via
`readAppIdentity` / `readAppName` (`scripts/versioning.ts`), so Linux
validation and the Arch builder rejected the real output. Maintainer
chose (confirmed twice) to rename the identity rather than special-case
Linux sanitization.

## Task

In `nsh.json` only:

- Top-level `"name"`: `"Sync Doodad"` -> `"SyncDoodad"`.
- `store.locales["en-US"].name`: `"Sync Doodad"` -> `"SyncDoodad"`.

Do NOT change: `window.title`, the store `description`, `id`, `version`,
or any human-facing text in `app/App.tsx`, `src/`, or docs prose — those
are display text, not bundle/executable names. Do not add any
whitespace-stripping helper and do not change `scripts/*.ts` packaging
logic: the validators already derive names from `nsh.json`, so they
pick up the rename automatically.

## Definition of Done

- `nsh.json` has no whitespace in top-level `name` or store locale
  `name`; both are exactly `SyncDoodad`.
- `git diff` touches `nsh.json` only (plus this task's index check).
- `pnpm run check` passes (no code changed, but confirm nothing parses
  the name at build time).
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
