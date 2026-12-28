# TASK-005 — Refactor: review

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

## Scope

Only files touched by TASK-001..TASK-004 commits (expected:
`nsh.json`, `.github/workflows/release.yml`, `README.md`,
`test/pipeline-*.test.ts`, `test/nsh-identity.test.ts`). Confirm in
particular that no production script now needs a name-sanitization
workaround, that the renamed identity is not duplicated in a second
hand-written constant that could drift from `nsh.json`, and that no
stale comment still describes the Linux executable as `Sync Doodad`.

## Definition of Done

- Review done; any found risk fixed in this task's commit (or, if none,
  state that in the commit message).
- `pnpm run check` and `pnpm test` still pass.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
