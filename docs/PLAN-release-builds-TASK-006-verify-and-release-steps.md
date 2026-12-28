# TASK-006 — Verify and record re-release steps

Depends on TASK-005.

## Task

1. Confirm the Linux/identity fix from the previous round is intact
   on this branch: `nsh.json` `name` is `SyncDoodad` (both fields),
   `test/nsh-identity.test.ts` passes, and `git log` shows the
   `b265a69`..`1ad1895` rename commits below this plan's commits.
2. Run the full gates from the plan's Verification guidelines:
   `pnpm install --frozen-lockfile`, `pnpm run check`, `pnpm test`,
   `pnpm run lint`, `prek run --all-files`. (Rust gates do not apply —
   no `ext/**` change.)
3. Do NOT tag, push, or dispatch. Report the exact re-release steps:
   push `main`, compute `git rev-list --count HEAD`, create annotated
   tag `v0.1.<count>`, push the tag. Note the existing `v0.1.1` tag
   points at the broken `001195c` commit and must not be re-dispatched.
   State honestly that Windows ARM64 and macOS universal are proven
   only by CI on the next run, not locally.

## Definition of Done

- All gates pass (or any failure documented as pre-existing/unrelated).
- Linux-fix confirmation and re-release steps recorded in the result.
- Task checked `[x]` in `PLAN-release-builds.md` index and committed.
