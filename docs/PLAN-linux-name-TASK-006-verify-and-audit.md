# TASK-006 — Verify and audit

Depends on TASK-005.

## Task

1. Audit `scripts/` and `.github/workflows/` for any remaining
   hard-coded spaced executable/bundle path derived from the old
   identity (packagers derive from `nsh.json`, so this should be
   none — prove it with grep and record the result).
2. Run the full gates from the plan's Verification guidelines:
   `pnpm install --frozen-lockfile`, `pnpm run check`, `pnpm test`,
   `pnpm run lint`, `prek run --all-files`. (Rust gates do not apply —
   no `ext/**` change.)
3. Do NOT tag or push a release. Report the exact re-release steps for
   the maintainer: push `main`, compute `git rev-list --count HEAD`,
   create annotated tag `v0.1.<count>`, push the tag (pushing a `v*`
   tag triggers `release.yml`). Note the existing `v0.1.1` tag points
   at the broken commit and must not be re-dispatched.

## Definition of Done

- All gates pass (or any failure documented as pre-existing/unrelated).
- Audit conclusion and re-release steps recorded in the task result.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
