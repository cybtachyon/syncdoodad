# TASK-006 — Document pnpm version source in release.yml

## Objective

Close the gap found in TASK-004: after dropping `version:` from
`pnpm/action-setup` (Q3 / TASK-001), the four `Set up pnpm` steps in
`release.yml` silently rely on `packageManager` in `package.json`,
whereas `ci.yml` documents it. Add the same provenance comment to
`release.yml` so both workflows explain the pin.

## Work

1. Add a short comment above each `Set up pnpm` step in
   `release.yml` (4 occurrences) stating the pnpm version comes from
   `packageManager` in `package.json` (`pnpm@12.30.1`), matching the
   wording style of the `ci.yml` comment. No `uses:` / `with:` / `env:`
   change; do not reintroduce `version:` or `PNPM_VERSION`.
2. Parse `release.yml` as YAML and run `prek run --all-files`
   (or `check-yaml` at minimum).

## Definition of Done

- All 4 `Set up pnpm` steps in `release.yml` carry the provenance
  comment; `ci.yml` untouched.
- `release.yml` parses as valid YAML and prek passes.
- `git diff` touches only `.github/workflows/release.yml`
  (plus the PLAN checkbox in the same commit).
- Work committed.
