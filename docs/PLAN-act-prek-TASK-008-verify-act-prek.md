# TASK-008 — Verify act + prek end to end

## Objective

Run the full local gate set for this change and record exactly what
was and was not verified, especially around Docker/act execution.

## Definition of Done

- [x] `act --version` reports the pinned version.
- [x] `actionlint --version` reports `1.7.12` and `actionlint`
      exits 0 on both workflows.
- [x] `act --list` (and `act -n` dry-run, if Docker is running)
      succeeds for `.github/workflows/ci.yml` (ubuntu leg) — or, if
      the Docker daemon is not running on this machine, that is
      recorded as unverified. Never claim a workflow executed in
      Docker that did not.
- [x] `prek run --all-files` exits 0 and shows the actionlint hook
      running.
- [x] `pnpm install --frozen-lockfile`, `pnpm run check`,
      `pnpm test`, `pnpm run lint` pass.
- [x] `git status` is clean apart from this task's commit; the task
      is marked `[x]` in `PLAN-act-prek.md` and its task file, and
      committed.

## Dependencies

- TASK-007.

## Verification record (2026-12-27)

All commands run via `mise exec --` from the repo root.

- `act --version` → `act version 0.2.99` (matches `mise.toml`).
- `actionlint --version` → `1.7.12`; `actionlint
  .github/workflows/ci.yml .github/workflows/release.yml` and bare
  `actionlint` both exit 0.
- Docker daemon **down**: `docker info` exits 1 — `failed to
  connect to the docker API at
  npipe:////./pipe/dockerDesktopLinuxEngine ... The system cannot
  find the file specified.` Therefore no workflow was executed in
  Docker; the ubuntu leg remains **unverified by act execution**.
  Non-Docker discovery still passed: `act --list -W
  .github/workflows/ci.yml` and `act -n -l -W
  .github/workflows/ci.yml` both exit 0 (listing the single `test`
  job), each with act's `Couldn't get a valid docker connection`
  warning. No ubuntu-leg dry-run (`-n` with a job) or `act push`
  run was attempted against Docker.
- `prek run --all-files` → exit 0; all 10 hooks Passed, including
  `Lint GitHub Actions workflow files` (actionlint-system).
- `pnpm install --frozen-lockfile` → exit 0 (lockfile up to date).
- `pnpm run check` (`tsc --noEmit`) → exit 0.
- `pnpm test` → exit 0: 414 tests, 413 pass, 1 skipped, 0 fail.
- `pnpm run lint` (`eslint .`) → exit 0.
