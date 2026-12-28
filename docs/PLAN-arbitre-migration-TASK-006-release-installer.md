# TASK-006 — Install arbitre in release.yml via jdx/mise-action

In `.github/workflows/release.yml` (`verify` job only), mirror
TASK-005:

- Delete env `ACTIONLINT_VERSION: "1.7.12"`.
- Replace the `Install actionlint` bash step with the same
  SHA-pinned `jdx/mise-action` step (`install_args: "arbitre"`,
  `cache: false`), placed before `Install dependencies` /
  `Verify (strict)` so `scripts/verify.ts --strict` →
  `prek run --all-files` sees `arbitre` on PATH.
- Update comments referencing `actionlint-system` / actionlint.

## DoD

- No `actionlint`/`rhysd`/`ACTIONLINT`/`ARBITRE_VERSION` string in
  `release.yml`; the mise-action step precedes the Verify step.
  YAML parses. Commit.

## Dependencies

- TASK-001 (mise-action pin), TASK-002, TASK-005 (pattern to mirror).
