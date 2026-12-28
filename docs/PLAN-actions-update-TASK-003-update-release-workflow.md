# TASK-003 — Update `.github/workflows/release.yml` to the latest actions

## Objective

Bring every action in `release.yml` to the latest major recorded in
`docs/actions-update-research.md` (TASK-001), migrating `with:` inputs
to the fetched current API surface, with no other behaviour change.
This file has 24 `uses:` sites across `verify`, `build`,
`build-linux`, `build-macos` and `publish`.

## Work

1. Apply the TASK-001 matrix to all sites: `actions/checkout` (5×,
   including the `ref: ${{ inputs.tag || github.ref }}` +
   `fetch-depth: 0` checkouts), `pnpm/action-setup` (4×),
   `actions/setup-node` (4×, `cache: pnpm`), `dtolnay/rust-toolchain`
   (1×), `native-shell/setup-nsh` (4×, `version: ${{ env.NSH_VERSION }}`),
   `astral-sh/setup-uv` (1×), `actions/upload-artifact` (3×, with
   `if-no-files-found: error` and `retention-days: 7`),
   `actions/download-artifact` (1×, `pattern: syncdoodad-*`,
   `path: artifacts`), and `softprops/action-gh-release` (1×,
   `tag_name` / `generate_release_notes` / `files: release/*, SHA256SUMS`).
2. Preserve every job's purpose and wiring: `needs:` graph, matrices
   (`windows-latest`/`windows-11-arm`, `ubuntu-24.04`/`ubuntu-24.04-arm`,
   `macos-latest`), `permissions:` (only `publish` writes), `env:` pins
   (`PNPM_VERSION`, `NODE_VERSION`, `NSH_VERSION`, `INNO_SETUP_VERSION`,
   `APPIMAGETOOL_VERSION`), all `run:` scripts (generate/package/smoke/
   SHA256SUMS merge), and the `publish` SHA256SUMS verification step.
3. Migrate inputs only where the matrix says the API changed (e.g.
   artifact immutability / same-name handling, gh-release
   `generate_release_notes` replacement if any). If a migration would
   change publish semantics (draft handling, overwrite behaviour),
   follow the questionnaire answer (Q6) and note it in the commit
   message.
4. Keep `NODE_VERSION` / `PNPM_VERSION` / `NSH_VERSION` in sync with
   what TASK-002 did (Q2); update the header comments only where they
   describe a changed action.
5. Parse the edited file as YAML and confirm it loads cleanly.

## Definition of Done

- `release.yml` uses only the latest majors from the TASK-001 matrix;
  every `with:` input exists in the fetched manifest for that action.
- `git diff` for this task touches only `.github/workflows/release.yml`
  (plus `AGENTS.md` only if Q5 authorised a factual version-mention fix).
- The file parses as valid YAML; no job, trigger, matrix, permission,
  `needs:`, `env:` pin, or `run:` change.
- Work committed.
