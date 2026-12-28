# TASK-004 — Refactor: review the updated workflows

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

## Scope notes for this review

The "code" here is workflow YAML. Apply the risks analogously:

- **Multiple Sources of Truth**: pnpm / Node / NSH pins appearing in
  `ci.yml` and `release.yml` (`env:` vs inline) — confirm they still
  agree, and that no new `version:` literal was introduced where a pin
  already lives.
- **Duplicate Code**: the repeated pnpm + Node + NSH setup blocks
  (4× in `release.yml`, 1× in `ci.yml`) — do not refactor them into a
  composite/reusable workflow (out of scope, behaviour risk); instead
  confirm every copy got the identical action bump and input migration,
  i.e. no copy was missed or migrated differently.
- **Magic Numbers**: bare version literals (`26.15.1`, `12.30.1`,
  `0.10.1`, `retention-days: 7`) — confirm each still matches its
  documented source (`mise.toml` / `package.json` / `env:`).
- **Shotgun Edits**: the two implementation commits should each touch
  exactly one workflow file; if a pin bump leaked into an unrelated
  file, revert or justify it.
- **Bloaters / Feature Envy / Data Clumps / Overengineering**: flag
  only if a migration introduced a new abstraction or a step now
  duplicates another step's logic; otherwise record "not applicable".

## Definition of Done

- Each of the 8 risks is explicitly addressed in the task report /
  commit message: either fixed (with the fix committed) or recorded as
  not applicable with a one-line reason.
- If a fix changes a workflow, the file is re-parsed as YAML and the
  fix is committed separately.
- No new jobs, steps, or abstractions are introduced.
- Work committed.
