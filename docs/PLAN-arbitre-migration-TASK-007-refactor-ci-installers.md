# TASK-007 — Refactor: review the previous 2 CI installer commits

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

Scope note: this is YAML workflow configuration, not code — focus on
duplication between `ci.yml` and `release.yml` (e.g. the repeated
mise-action step, timeout/concurrency values), stale comments, and
inconsistent pinning. Do not change behaviour, pins, or resolved
SHAs. If no risk needs a change, state that explicitly and make no
commit.

## DoD

- `git log`/`git diff` of the previous 2 commits reviewed; each risk
  category considered; any fix committed separately, or an explicit
  no-change verdict recorded in the commit message / task file.

## Dependencies

- TASK-010, TASK-011 (run last, after all workflow edits).
