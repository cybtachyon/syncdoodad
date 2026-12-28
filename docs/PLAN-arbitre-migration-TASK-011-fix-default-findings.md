# TASK-011 — Fix remaining default-profile findings; arbitre exits 0

Install arbitre 3.2.0 (mise) if possible and run bare `arbitre`
(repo root, default profile) plus `prek run arbitre --all-files`.
Fix every remaining finding in the workflow YAML:

- `template-injection`: move `${{ }}` expressions out of `run:`
  scripts into `env:` (or step arguments that are not shell-interpolated).
- `shellcheck` (when present): fix genuine script issues; do not
  disable the rule.
- `unverified-download` / `cache-poisoning` / `unknown-action-input`
  / any other rule: fix the workflow (e.g. verify downloads before
  use, add known inputs) or, only for a proven false positive, add
  a justified rule override / `# arbitre ignore=<rule>` with a
  comment in `.github/arbitre.yaml` or at the site.

Do not downgrade the profile, add a baseline, or suppress findings
without a written justification. If arbitre cannot be installed
locally, use the downloaded release binary (TASK-001 digests) and
report that honestly.

## DoD

- `arbitre` exits 0 from the repo root.
- `prek run arbitre --all-files` exits 0.
- Every suppression/override in `.github/arbitre.yaml` carries a
  justification comment. Commit all fixes (one commit per concern
  preferred).

## Dependencies

- TASK-003, TASK-004, TASK-010.
