# TASK-003 — Verify actionlint passes on current workflows

## Objective

Install the pinned actionlint (via mise, TASK-001) and verify it
passes on the current `.github/workflows/ci.yml` and
`release.yml`, so the prek hook in TASK-004 starts green. Decide
whether the hook needs `args` (e.g. `-shellcheck=` / `-pyflakes=`
to disable optional external-linter integrations that are not
installed on Windows/macOS runners) based on what actually runs.

## Scope

- Verification only by default: do not rewrite workflow logic to
  satisfy lint. If actionlint reports real workflow bugs, fix the
  smallest thing and note it; if it reports only optional-integration
  noise (shellcheck/pyflakes), prefer disabling those integrations
  in the hook args rather than editing workflows.
- Reference: https://github.com/rhysd/actionlint — `actionlint`
  with no args checks all workflows in the repo; the pre-commit
  `actionlint-system` hook runs the system-installed binary with
  `types: ["yaml"]`, `files: ^\.github/workflows/`.

## Definition of Done

- [ ] `actionlint --version` reports `1.7.12` and `actionlint`
      exits 0 on the current workflows (with the exact hook args
      decision recorded).
- [ ] A deliberately broken workflow (temporary, reverted — do not
      commit the breakage) makes `actionlint` exit non-zero, proving
      the lint actually catches errors.
- [ ] The verification (command + exit codes, any args decision)
      is recorded in the commit message or task notes and committed
      (if no file changes are needed, commit only this task file's
      checkbox / notes — do not invent changes).

## Dependencies

- TASK-001.
