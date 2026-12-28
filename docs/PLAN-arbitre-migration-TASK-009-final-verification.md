# TASK-009 — Final verification

Prove the migration is complete and green. If any gate fails, fix it
in a follow-up commit and re-run; do not waive a gate.

## DoD

- `git grep -n -i -E 'actionlint|rhysd|ACTIONLINT' -- .` (tracked
  files, excluding `PLAN-arbitre-migration.md` and
  `docs/PLAN-arbitre-migration-TASK-*.md`, which the parent agent
  deletes afterwards) returns nothing.
- `arbitre --version` reports 3.2.0 (via mise install if possible);
  bare `arbitre` (default profile) from repo root exits 0.
- No workflow `uses:` is tag-pinned; every job has `timeout-minutes`.
- `prek run --all-files` exits 0.
- `pnpm run check`, `pnpm test`, `pnpm run lint` pass (no TS was
  touched, but confirm the tree is still green).
- `git status` clean apart from the plan artifacts; commit any
  verification fixes. Report honestly any gate that could not run
  locally (e.g. mise/arbitre unavailable offline) and what CI will
  cover instead.

## Dependencies

- All previous tasks.
