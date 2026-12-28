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

- [x] `actionlint --version` reports `1.7.12` and `actionlint`
      exits 0 on the current workflows (with the exact hook args
      decision recorded).
- [x] A deliberately broken workflow (temporary, reverted — do not
      commit the breakage) makes `actionlint` exit non-zero, proving
      the lint actually catches errors.
- [x] The verification (command + exit codes, any args decision)
      is recorded in the commit message or task notes and committed
      (if no file changes are needed, commit only this task file's
      checkbox / notes — do not invent changes).

## Dependencies

- TASK-001.

## Verification (2026-12-27)

Run via `mise exec --` (not bare `actionlint`, which in a
non-activated shell resolves to the unrelated pre-existing build at
`C:\Users\Derek\go\bin` — see TASK-001 caveat):

```
$ mise exec -- actionlint --version
1.7.12
installed by downloading from release page
built with go1.26.1 compiler for windows/amd64
version exit: 0

$ mise exec -- actionlint .github/workflows/ci.yml .github/workflows/release.yml
lint exit: 0

$ mise exec -- actionlint            # no-arg repo sweep
no-arg exit: 0

$ mise exec -- actionlint -shellcheck= -pyflakes= .github/workflows/ci.yml .github/workflows/release.yml
explicit-files disabled-args exit: 0
```

No workflow changes were needed — no real workflow bugs found, so
nothing was edited to satisfy lint.

### Hook args decision: `-shellcheck=` `-pyflakes=` (apply in TASK-004)

`actionlint -help` shows `-shellcheck` / `-pyflakes` default to the
command names `shellcheck` / `pyflakes`, looked up in `PATH`; an
empty value disables the integration. On this dev machine neither
binary is on `PATH` (`Get-Command shellcheck` / `pyflakes` find
nothing), so locally the integrations silently no-op and the
no-args run above passes. But `ci.yml` / `release.yml` do contain
multi-line shell `run:` blocks, so on any runner where `shellcheck`
happens to be on `PATH` (e.g. GitHub-hosted ubuntu images) the
default would enable shellcheck findings the Windows/macOS dev
machine never sees — a cross-platform parity trap. No Python
`run:` blocks exist, so pyflakes never applies here. Decision:
the TASK-004 `actionlint-system` hook passes
`args: ["-shellcheck=", "-pyflakes="]` so the lint is
deterministic everywhere. Verified the disabled-args form also
exits 0 on both workflows, so the decision changes nothing
locally.

### Negative test (temporary, reverted)

A throwaway `.github/workflows/zz-broken-test.yml` (job needing a
non-existent job, plus a malformed `if: ${{ ...` expression) was
created, linted, and deleted (`git status` clean afterwards):

```
$ mise exec -- actionlint .github/workflows/zz-broken-test.yml
.github/workflows/zz-broken-test.yml:4:3: job "broken" needs job "does-not-exist" which does not exist in this workflow [job-needs]
.github/workflows/zz-broken-test.yml:10:13: got unexpected character '$' while lexing expression ... [expression]
broken lint exit: 1
```

The breakage was not committed; only this task file's notes/boxes
are in the commit.
