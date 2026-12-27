# TASK-005 — Refactor: review of TASK-003..004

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

Scope: `scripts/package-macos.ts` and `test/pipeline-package-macos.test.ts`
only (plus shared helpers in `scripts/versioning.ts` /
`scripts/command-runner.ts` / `scripts/build-release.ts` if a genuine
duplication is found there — prefer reusing existing helpers over new
abstractions). If a risk is a false positive, say so in the commit
message rather than refactoring gratuitously. Do not change behaviour:
all TASK-004 tests must pass unchanged in intent.

## Definition of Done
- Review done; any real risks fixed, or explicitly cleared as
  non-issues in the commit message.
- `pnpm run check`, `pnpm test`, `pnpm run lint`,
  `prek run --all-files` pass. Commit (even a docs-only commit
  message noting "no risks found" is acceptable if truly clean).
