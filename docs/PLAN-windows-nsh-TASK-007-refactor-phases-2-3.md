# TASK-007 — Refactor: Phases 2–3 review

Review the files touched by the previous 4 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

Scope: `.github/workflows/release.yml`, `docs/architecture.md`,
`AGENTS.md` / `README.md` (if touched), and any fixes from TASK-006.
Specifically check: the Inno Setup 6 version is stated once (workflow)
and referenced, not duplicated, in docs; the Windows step is not
copy-pasted across matrix entries instead of using `matrix.*`;
publish-job artifact handling does not special-case `.exe` in three
places. Do not refactor unrelated files.

## Definition of Done

- [x] Each risk above is explicitly considered in the commit message or
      task notes (found-and-fixed or checked-and-clean).
- [x] `pnpm run check`, `pnpm test`, `pnpm run lint`,
      `prek run --all-files` pass after any refactor.
- [x] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
