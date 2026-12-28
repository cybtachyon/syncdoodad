# TASK-001 — Research latest default-branch API for every action used

## Objective

Fetch the latest default branch (`main` unless the repo's default branch
is `master`) of each distinct action used in
`.github/workflows/ci.yml` and `.github/workflows/release.yml`, and
record a migration matrix the implementation tasks can follow without
re-deriving anything from memory.

## Distinct actions (9, 30 `uses:` sites total)

- `actions/checkout` (currently `@v4`)
- `pnpm/action-setup` (currently `@v4`)
- `actions/setup-node` (currently `@v4`)
- `dtolnay/rust-toolchain` (currently `@stable`)
- `native-shell/setup-nsh` (currently `@v1`)
- `astral-sh/setup-uv` (currently `@v5`)
- `actions/upload-artifact` (currently `@v4`)
- `actions/download-artifact` (currently `@v4`)
- `softprops/action-gh-release` (currently `@v2`)

## Work

1. For each action, fetch the default branch (check the repo metadata
   for `default_branch` first — `pnpm/action-setup`,
   `dtolnay/rust-toolchain` and `softprops/action-gh-release` use
   `master`), then its `action.yml`/`action.yaml` from that branch
   (GitHub API / `raw.githubusercontent.com`), plus the latest release
   tag and, where a major changed, the major's release notes / breaking
   changes.
2. For each action record: latest major (and latest patch release),
   runtime (`using:` — confirm it is no longer `node20`), full input
   list with defaults, and every input/default the workflows currently
   rely on that was added, removed, renamed or changed-default between
   the pinned version and latest. Pay special attention to:
   `pnpm/action-setup` `version:` (is it still honoured, or is
   `packageManager` now authoritative?), `actions/setup-node`
   `node-version` / `cache: pnpm` interplay with pnpm/action-setup,
   `actions/checkout` `ref` / `fetch-depth` / credential-persistence
   defaults, `upload-artifact` / `download-artifact` `pattern` / `path` /
   `retention-days` / `if-no-files-found` and any immutability or
   same-name behaviour changes, `softprops/action-gh-release`
   `generate_release_notes` / `files` / `tag_name`, `setup-uv`
   `enable-cache` / `python-version` defaults, and whether
   `dtolnay/rust-toolchain@stable` and `native-shell/setup-nsh@v1`
   are already the latest major (if so, record that they stay).
3. Check the latest stable Node release (`https://nodejs.org/dist/index.json`)
   and confirm whether `26.15.1` is still the newest `26.x` stable or a
   newer `26.x` exists; note the LTS codename. Do not change any pin in
   this task.
4. Write the findings as `docs/actions-update-research.md` (new file,
   local to this turn): one section per action with latest major,
   runtime, input deltas affecting this repo's usage, and the exact
   replacement `uses:` + `with:` block for every site, plus a Node-pin
   verdict. This file is a working artifact for TASK-002/003/005 and is
   removed during Finalize cleanup.

## Definition of Done

- `docs/actions-update-research.md` exists, covers all 9 actions with
  fetched (not recalled) evidence, and states for each: keep or bump,
  exact new ref, and any `with:` input changes.
- The Node-pin verdict (keep `26.15.1` or bump to a named newer
  `26.x`) is stated with its source.
- No workflow file is modified in this task.
- The parent agent's questionnaire answers (in `PLAN-actions-update.md`)
  are honoured where they constrain the matrix (pinning style, Q1;
  pnpm `version:` handling, Q3; changed defaults, Q4).
- Work committed.
