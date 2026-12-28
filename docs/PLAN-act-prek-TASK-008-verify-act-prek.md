# TASK-008 — Verify act + prek end to end

## Objective

Run the full local gate set for this change and record exactly what
was and was not verified, especially around Docker/act execution.

## Definition of Done

- [ ] `act --version` reports the pinned version.
- [ ] `actionlint --version` reports `1.7.12` and `actionlint`
      exits 0 on both workflows.
- [ ] `act --list` (and `act -n` dry-run, if Docker is running)
      succeeds for `.github/workflows/ci.yml` (ubuntu leg) — or, if
      the Docker daemon is not running on this machine, that is
      recorded as unverified. Never claim a workflow executed in
      Docker that did not.
- [ ] `prek run --all-files` exits 0 and shows the actionlint hook
      running.
- [ ] `pnpm install --frozen-lockfile`, `pnpm run check`,
      `pnpm test`, `pnpm run lint` pass.
- [ ] `git status` is clean apart from this task's commit; the task
      is marked `[x]` in `PLAN-act-prek.md` and its task file, and
      committed.

## Dependencies

- TASK-007.
