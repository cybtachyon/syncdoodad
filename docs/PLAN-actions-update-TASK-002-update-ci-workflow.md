# TASK-002 — Update `.github/workflows/ci.yml` to the latest actions

## Objective

Bring every action in `ci.yml` to the latest major recorded in
`docs/actions-update-research.md` (TASK-001), migrating `with:` inputs
to the fetched current API surface, with no other behaviour change.

## Work

1. Apply the TASK-001 matrix to all 6 `uses:` sites in `ci.yml`:
   `actions/checkout`, `pnpm/action-setup`, `actions/setup-node`,
   `dtolnay/rust-toolchain`, `native-shell/setup-nsh`,
   `astral-sh/setup-uv`.
2. Update the comments that describe the actions (pnpm/Node version
   provenance, setup-nsh pin note) so they stay accurate after the bump.
   Leave job triggers, matrix (`windows-latest`, `ubuntu-latest`,
   `macos-latest`), `fail-fast`, step order, run commands, and the
   unguarded `nsh test` steps exactly as they are.
3. Keep the Node pin at `26.15.1` unless the TASK-001 verdict plus the
   questionnaire answer (Q2) says to bump it; apply any bump to both
   `ci.yml` and `mise.toml` consistently (TASK-003 handles
   `release.yml`'s `NODE_VERSION` — if the two diverge, stop and report).
   Do not touch the pnpm pin (`12.30.1`) unless the matrix says the new
   action requires it.
4. Parse the edited file as YAML (e.g. `python -c yaml.safe_load` or a
   Node `yaml` parse if available) and confirm it loads cleanly.

## Definition of Done

- `ci.yml` uses only the latest majors from the TASK-001 matrix; every
  `with:` input exists in the fetched manifest for that action.
- `git diff` for this task touches only `.github/workflows/ci.yml`
  (and `mise.toml` only if Q2 authorised a Node bump).
- The file parses as valid YAML; no job, trigger, matrix, permission,
  or run-command change.
- Work committed.
