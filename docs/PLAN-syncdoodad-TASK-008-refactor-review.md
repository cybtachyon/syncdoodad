# TASK-008 — Refactor: review of the first 7 tasks

Review the files touched by the previous 7 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

## Scope guardrails
- Fix only risks actually found; record each finding + resolution (or an
  explicit "accepted, because …") in the commit message and in a short
  `docs/refactor-001.md` note. Do not rewrite working modules wholesale.
- Re-run full gates (`npm run check`, `npm test`, `npm run lint`,
  `cargo test`, `prek run --all-files`) after changes.
- If a risk spans a module owned by a later task (e.g. WoW plugin not yet
  written), note it in `docs/refactor-001.md` for that task instead of
  pre-emptively restructuring.

## Definition of Done
Findings enumerated and either resolved or explicitly accepted with
rationale; gates green; committed.
