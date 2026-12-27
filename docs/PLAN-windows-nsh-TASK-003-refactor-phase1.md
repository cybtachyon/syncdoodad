# TASK-003 — Refactor: Phase 1 review

Review the files touched by the previous 2 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

Scope: `scripts/package-windows.ts` and
`test/pipeline-package-windows.test.ts` (TASK-001/002). Specifically
check: zip/SHA256 helpers are reused from `build-release.ts` rather
than re-implemented; arg-parsing does not fork a third copy of the
`build-release.ts`/`generate.ts` parser without a shared helper being
worth extracting; the `nsh`/`ISCC` runner injection is not duplicated
between script and test fakes. Do not refactor unrelated files.

## Definition of Done

- [ ] Each risk above is explicitly considered in the commit message or
      task notes (found-and-fixed or checked-and-clean).
- [ ] `pnpm run check`, `pnpm test`, `pnpm run lint` pass after any
      refactor.
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
