# PLAN-actions-update

Update `.github/workflows/ci.yml` and `.github/workflows/release.yml` to the
latest version of every GitHub Action they use, fetching each action's
default-branch (`main`/`master`) manifest and release notes first so the
workflows' inputs match the actions' current API surface. The Node-version
warnings in CI come from the actions themselves running on the deprecated
Node 20 runtime (`actions/*@v4` etc.); the toolchain Node pin
(`26.15.1`, already the latest stable LTS) is not the problem. The goal is a
mechanical, behaviour-preserving migration: same jobs, triggers, matrices,
permissions, steps and toolchain pins — only `uses:` refs, their `with:`
inputs, and comments describing them change (unless a questionnaire answer
says otherwise).

## Verification guidelines (workflow-specific)

- Every version claim is verified against the action's default-branch
  `action.yml` / release notes fetched during execution, never from memory
  or from a secondary summary alone.
- After updating: no `uses:` ref remains on a major older than the latest
  published major for that action (except where TASK-001 research proves a
  ref is already latest, e.g. `native-shell/setup-nsh@v1` if no newer major
  exists), and every `with:` input used exists in the fetched manifest.
- Jobs, triggers, matrices, permissions, step order, run commands and
  toolchain pins (pnpm / Node / NSH / Inno Setup / appimagetool / prek)
  are unchanged apart from action refs, their inputs, and comments that
  describe the actions.
- Both workflow files parse as YAML and pass `prek run --all-files`
  (at minimum its `check-yaml` hook); `git diff` touches only the two
  workflow files (plus `AGENTS.md` only if Q5 is answered yes).

## Open questions

1. **Pinning style** — keep floating major tags (`actions/checkout@v7`,
   matching the current style and the existing "pin to SHA in production"
   policy notes), or pin every action to a full commit SHA? (Recommended:
   major tags.)
2. **Node version** — keep `NODE_VERSION: 26.15.1` / `node-version:
   "26.15.1"` (latest stable LTS, already pinned identically in
   `mise.toml`, `package.json` `packageManager` companion, `ci.yml` and
   `release.yml`), bumping only if TASK-001 finds a newer `26.x` stable?
   (Recommended: keep, bump only on a newer stable.)
3. **pnpm/action-setup API change** — if the latest major drops or
   deprecates the `version:` input in favour of reading `packageManager`
   from `package.json`, drop `version:` and rely on `packageManager`?
   (Recommended: yes, follow upstream.)
4. **Changed upstream defaults** — if a new major changes a default the
   workflows silently relied on (e.g. checkout credential persistence,
   setup-node cache behaviour, artifact retention / path handling), adopt
   the new default, or set the old behaviour explicitly? (Recommended:
   adopt the new default unless it changes job behaviour.)
5. **Docs scope** — update stale action-version mentions in `AGENTS.md`
   (e.g. `native-shell/setup-nsh@v1`) if they become wrong, or leave
   `AGENTS.md` untouched and change only the two workflows?
   (Recommended: update only mentions that become factually wrong.)
6. **Breaking-input holds** — if TASK-001 finds a breaking input change
   for `upload-artifact` / `download-artifact` / `action-gh-release`
   that cannot be migrated mechanically (e.g. `generate_release_notes`
   removed), migrate to the researched replacement, or hold that one
   action at its current major and record the hold? (Recommended:
   migrate to the researched replacement.)

## Answers (2026-12-27)

1. **Pinning style** — floating major tags (e.g. `actions/checkout@v7`).
2. **Node version** — keep `26.15.1` (latest stable LTS at planning
   time; bump only if TASK-001 finds a newer `26.x` stable, applied to
   both workflows + `mise.toml` together).
3. **pnpm/action-setup** — drop `version:` if the latest major makes
   `packageManager` authoritative; rely on `package.json`.
4. **Changed upstream defaults** — adopt the new default unless it
   changes job behaviour.
5. **Docs scope** — update `AGENTS.md` only where a named action
   version becomes factually wrong; otherwise workflows only.
6. **Breaking-input holds** — migrate to the researched replacement
   for `upload-artifact` / `download-artifact` / `action-gh-release`.

## Tasks

### Phase 1 — Research

 - [x] [TASK-001-research-action-matrix](./docs/PLAN-actions-update-TASK-001-research-action-matrix.md)

### Phase 2 — Implementation

  - [x] [TASK-002-update-ci-workflow](./docs/PLAN-actions-update-TASK-002-update-ci-workflow.md)
  - [x] [TASK-003-update-release-workflow](./docs/PLAN-actions-update-TASK-003-update-release-workflow.md)
 - [x] [TASK-004-refactor-review-workflows](./docs/PLAN-actions-update-TASK-004-refactor-review-workflows.md)

### Phase 3 — Verification

 - [ ] [TASK-006-document-pnpm-source](./docs/PLAN-actions-update-TASK-006-document-pnpm-source.md)
 - [ ] [TASK-005-validate-workflows](./docs/PLAN-actions-update-TASK-005-validate-workflows.md)

## Dependencies

- TASK-002 and TASK-003 depend on TASK-001 (migration matrix first).
- TASK-004 depends on TASK-002 and TASK-003.
- TASK-006 depends on TASK-004 (found by its review).
- TASK-005 depends on TASK-004 and TASK-006.
