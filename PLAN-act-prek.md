# PLAN-act-prek — Add `act` (nektos/act) + prek workflow lint

Add [nektos/act](https://github.com/nektos/act) to the repo so GitHub
Actions workflows can be run locally, add a prek workflow lint using
[actionlint](https://github.com/rhysd/actionlint) (`actionlint-system`,
system binary via mise — act has no `lint` subcommand), pin act and
actionlint in `mise.toml`, add a committed `.actrc`, install the
pinned actionlint in CI before `prek`, and document concise act
usage in `AGENTS.md`.

## Verification guidelines

- `act --version` reports the pinned version from `mise.toml`.
- `prek run --all-files` exits 0 (including the new act hook, in its
  skip-or-run mode as decided in the questionnaire).
- `pnpm run check`, `pnpm test`, `pnpm run lint` pass (any new
  `scripts/*.ts` is covered by them).
- Any `act` run is recorded honestly: Docker daemon availability and
  which matrix leg(s) actually executed. Never claim a Windows/macOS
  workflow leg ran in Docker — act can only containerise `ubuntu-*`
  labels (Windows/macOS need a self-hosted host, out of scope here).
- Commit each task separately; mark the task `[x]` in its task file
  only when its Definition of Done is met and committed.

## Questionnaire answers (persisted 2026-12-27)

- Q1: **Pin exact `0.2.99`** in `mise.toml` (latest verified
  2026-12-27 via mise-versions, `aqua:nektos/act`).
- Q2: **Add actionlint instead** — the prek lint is
  `actionlint-system` (rev `v1.7.12`, `aqua:rhysd/actionlint`), not
  an act dry-run. act is for local workflow runs only.
- Q3: **Enforce in CI** — CI installs the pinned actionlint before
  `prek run --all-files`; a missing linter must fail, not skip.

## Tasks

Phase 1 — Tooling pin and act config

- [x] [TASK-001-pin-act-mise](./docs/PLAN-act-prek-TASK-001-pin-act-mise.md)
- [x] [TASK-002-actrc](./docs/PLAN-act-prek-TASK-002-actrc.md)

Phase 2 — Prek workflow lint (actionlint)

- [x] [TASK-003-actionlint-verify](./docs/PLAN-act-prek-TASK-003-actionlint-verify.md)
- [x] [TASK-004-wire-prek-hook](./docs/PLAN-act-prek-TASK-004-wire-prek-hook.md)

Phase 3 — CI enforcement (Q3 = enforce)

- [x] [TASK-005-ci-install-actionlint](./docs/PLAN-act-prek-TASK-005-ci-install-actionlint.md)

Phase 4 — Documentation

- [x] [TASK-006-agents-act-docs](./docs/PLAN-act-prek-TASK-006-agents-act-docs.md)

Phase 5 — Refactor and verification

- [x] [TASK-007-refactor-review](./docs/PLAN-act-prek-TASK-007-refactor-review.md)
- [x] [TASK-008-verify-act-prek](./docs/PLAN-act-prek-TASK-008-verify-act-prek.md)

## Dependencies

- TASK-002 depends on TASK-001 (pin verified before config is tuned).
- TASK-004 depends on TASK-003.
- TASK-005 depends on TASK-004 (hook behaviour defines CI requirement).
- TASK-006 depends on TASK-002 and TASK-004 (docs must match shipped
  commands).
- TASK-007 depends on TASK-001..006.
- TASK-008 depends on TASK-007.
