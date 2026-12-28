# TASK-007 — Refactor review of the act/prek work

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

## Definition of Done

- [ ] Each risk above is explicitly considered against the diff
      (TASK-001..006 commits); findings and resolutions (or a
      justified "no risk found" per item) are recorded in the commit
      message or task notes.
- [ ] Any refactor is behaviour-preserving: `pnpm run check`,
      `pnpm test`, `pnpm run lint`, `prek run --all-files` still pass.
- [ ] The review (and any fixes) is committed.

## Dependencies

- TASK-001..006.
