# TASK-007 — Refactor review of the previous 6 commits

Review the files touched by the previous 6 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

## Scope
Commits from TASK-001 through TASK-006 in this turn only
(`scripts/versioning.ts`, `scripts/package-linux.ts`,
`scripts/arch-package.ts`, tests, `nsh.json`, `.github/workflows/release.yml`).
Compare against `scripts/package-windows.ts` / `scripts/build-release.ts`
as the existing baseline — do not refactor Windows code unless a
shared helper makes a Linux fix safer.

## Definition of Done
- Each of the eight risks is explicitly addressed in the commit
  message / final report: fixed, or recorded as not present with the
  evidence (e.g. "version derivation now lives only in versioning.ts").
- Any fix is covered by the existing test suite; `pnpm run check`,
  `pnpm test`, `pnpm run lint`, `prek run --all-files` pass.
- No behaviour change to artifact names, `nsh` invocations, or
  workflow triggers unless a risk fix requires it and the task file
  is updated first.
