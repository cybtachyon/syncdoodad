# TASK-005 — Validate the updated workflows end to end

## Objective

Prove the updated `ci.yml` and `release.yml` are valid, internally
consistent, and contain no stale action refs or inputs — the closest
available gate short of pushing to GitHub (no `gh` on this machine, and
pushing a tag / branch run is a maintainer decision).

## Work

1. Parse both workflow files as YAML; run `prek run --all-files` (or at
   minimum `prek run check-yaml --all-files` if the full hook set
   needs network) and confirm exit 0.
2. Grep both files for `uses:` and assert every ref is a latest major
   from `docs/actions-update-research.md`; assert no `node20`-era major
   (`@v2`, `@v4`, `@v5` for the actions bumped by this change) remains
   unless the research file records it as already-latest.
3. Cross-check pin consistency: `ci.yml` Node version, `release.yml`
   `NODE_VERSION`, and `mise.toml` `node` agree; pnpm `12.30.1` agrees
   across `ci.yml`, `release.yml` `PNPM_VERSION`, `mise.toml`, and
   `package.json` `packageManager`; NSH `0.10.1` agrees across both
   workflows and `mise.toml`.
4. Run `git diff HEAD~3..HEAD --stat` (or equivalent over this turn's
   commits) and confirm the only non-plan files changed are the two
   workflow files (plus `mise.toml` / `AGENTS.md` only if Q2/Q5
   authorised it). Report any pre-existing issues discovered (e.g.
   unrelated stale refs, broken local hooks) for the parent agent —
   do not fix unrelated issues here.
5. If `actionlint` is available, run it on both files; if it is not
   installable offline, record that explicitly rather than claiming it.

## Definition of Done

- YAML parse + prek check-yaml pass for both workflows.
- No stale action major or invalid `with:` input remains, per the
  TASK-001 matrix.
- Pin consistency (Node / pnpm / NSH) verified and reported.
- Change set is exactly the two workflow files (+ authorised pin/doc
  touches only); pre-existing issues are listed in the task report.
- Work committed (only if this task itself changed a file; a clean
  validation needs no commit).
