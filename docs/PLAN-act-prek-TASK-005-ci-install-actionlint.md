# TASK-005 — CI: install pinned actionlint before `prek`

## Objective

Questionnaire answer Q3 = enforce: install the pinned actionlint
(1.7.12) in CI before every `prek run --all-files` invocation so the
`actionlint-system` hook fails rather than silently skipping when
the linter is absent. act itself is local-only and is NOT installed
in CI.

## Scope

- `.github/workflows/ci.yml` (prek step, all three OS matrix legs)
  and `.github/workflows/release.yml` `verify` job — first check
  whether `scripts/verify.ts --strict` invokes prek/actionlint; add
  the install there only if it does.
- Prefer the repo's existing install idiom: pinned direct download
  with SHA-256 verification (like the Inno Setup / appimagetool
  steps) or the upstream `scripts/download-actionlint.bash` with an
  explicit version — but verify it actually works on Windows too
  (the download script is bash; on `windows-latest` use a pwsh
  equivalent or `shell: bash` if Git Bash is present — test the
  chosen path, do not assume). Alternative: a pinned mise install
  if it fits the existing steps. Do not add an unpinned installer.

## Definition of Done

- [ ] Every CI `prek` invocation is preceded by a pinned,
      verified actionlint install on all relevant OS legs.
- [ ] `actionlint --version` in CI would report 1.7.12 (install
      step prints it); the install approach is recorded in comments.
- [ ] `prek run --all-files` locally still exits 0.
- [ ] The change is committed.

## Dependencies

- TASK-004.
