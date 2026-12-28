# TASK-001 — Verify the arbitre 3.2.0 install surface

Verify, from upstream sources (not assumption), everything later tasks
depend on: the pinned version, mise resolution, CLI flags, release
asset names/digests, and the local-hook form.

## DoD

- Confirm latest release is v3.2.0 via the GitHub API; record SHA-256
  digests for: `linux_amd64`, `linux_arm64`, `darwin_amd64`,
  `darwin_arm64`, `windows_amd64`, `windows_arm64` (asset names
  `arbitre_3.2.0_<os>_<arch>.tar.gz`, zip on Windows).
- Confirm `mise ls-remote arbitre` (or equivalent) resolves 3.2.0 via
  the registry; if the registry entry is missing, record that
  `github:jdx/arbitre` is required instead. If mise is unavailable,
  record that and proceed on the docs evidence already gathered.
- Confirm `arbitre --help` (if installable locally) or upstream docs
  accept: `--profile=correctness`, `--shellcheck=` (empty = off),
  `--pyflakes=` (empty = off). Record any discrepancy.
- Confirm v3 has no `.pre-commit-hooks.yaml` (already 404 on main).
- Append the verified digests/flags to this task file (or the plan's
  Verified facts) so TASK-005/006 copy them verbatim. No other file
  changes; commit nothing except any recorded evidence if needed.

## Dependencies

- None (first task).
