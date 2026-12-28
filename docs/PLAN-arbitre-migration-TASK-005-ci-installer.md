# TASK-005 — Install arbitre in ci.yml via jdx/mise-action

In `.github/workflows/ci.yml`:

- Delete env `ACTIONLINT_VERSION: "1.7.12"` (no version restatement:
  `mise.toml` is the source of truth for arbitre).
- Replace both `Install actionlint` steps (bash + pwsh) and their
  comment block with one step, placed before `Set up uv` / the prek
  install (i.e. before `prek run --all-files`):

  ```yaml
  # arbitre (pinned in mise.toml; installed via mise-action so the
  # hook and local runs use the identical, checksum-verified build).
  # install_args limits mise to arbitre only -- this job installs its
  # other toolchains via their own setup actions.
  - name: Install arbitre (via mise)
    uses: jdx/mise-action@a5ec3d509d64a7ab52a24d42140b1d69468bb72d # v5.7.1
    with:
      install_args: "arbitre"
      cache: false
  ```

  Verify the SHA/tag against the GitHub API if TASK-001 recorded a
  different pin; do not use a floating `@v5` tag.
- Update the header comment listing files a pin bump touches
  (`.pre-commit-config.yaml`, `.github/arbitre.yaml`, `mise.toml`).
  Do not yet fix other default-profile findings (TASK-010/011).

## DoD

- No `actionlint`/`rhysd`/`ACTIONLINT`/`ARBITRE_VERSION` string in
  `ci.yml`; exactly one mise-action arbitre step, SHA-pinned, before
  the prek step.
- YAML parses; `git diff` shows only env/install/header changes.
  Commit.

## Dependencies

- TASK-001 (mise-action pin), TASK-002 (mise pin exists).
