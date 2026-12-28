# TASK-007 — Refactor: review the previous 2 CI installer commits

Review the files touched by the previous 2 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

Scope note: this is YAML workflow configuration, not code — focus on
duplication between `ci.yml` and `release.yml` (e.g. the repeated
mise-action step, timeout/concurrency values), stale comments, and
inconsistent pinning. Do not change behaviour, pins, or resolved
SHAs. If no risk needs a change, state that explicitly and make no
commit.

## DoD

- `git log`/`git diff` of the previous 2 commits reviewed; each risk
  category considered; any fix committed separately, or an explicit
  no-change verdict recorded in the commit message / task file.

## Dependencies

- TASK-010, TASK-011 (run last, after all workflow edits).

## Review verdict — no change warranted (2026-12-27)

Reviewed `git show 43fbc2f` (TASK-010) and `git show 94db9ef`
(TASK-011) in full. Both touch only `.github/workflows/ci.yml`,
`.github/workflows/release.yml`, and the plan checkbox. Baseline
before review: `mise exec -- arbitre` exit 0 and
`mise exec -- prek run --all-files` exit 0. No workflow change is
made; only this verdict and the plan checkbox are committed.

Per risk category:

- **Multiple Sources of Truth** — No new one introduced. All 31
  `uses:` now resolve to 9 distinct 40-char SHAs, each repeated
  identically with its tag as a trailing comment. Within
  `release.yml`, `NODE_VERSION` / `NSH_VERSION` / `PREK_VERSION`
  are defined once in top-level `env:` and referenced as
  `${{ env.* }}` by every job; `ci.yml` has a single job, so its
  literals occur once. Cross-file restatement of the same pins
  (vs `mise.toml`) is pre-existing, unavoidable (the `mise-action`
  step installs only `arbitre`; the other toolchains need literals
  for their setup actions), and already documented in both files'
  header comments. YAML anchors would only help within one file
  and would hide repeated SHA pins from grep; not used.
- **Duplicate Code** — Accepted, structural. GitHub Actions has
  no includes: the `mise-action` step, the `setup-uv` + `Install
  prek` block, and the `checkout` / `pnpm` / `setup-node` /
  `setup-nsh` steps must repeat per workflow/job (checkout x6,
  pnpm x6, setup-node x5, setup-nsh x4 in `release.yml`). The
  three identical `No cache:` comments in TASK-011 are the same
  unavoidable per-job statement. Extracting local composite
  actions would trade visible duplication for indirection that
  cannot be validated here (no runner / act Docker daemon) and
  would obscure the SHA pins; rejected.
- **Bloaters** — N/A: declarative YAML, no methods/classes. The
  largest steps (`Smoke-validate`, macOS universal-runner merge)
  pre-date both commits and were not touched by them.
- **Data Clumps** — N/A: no code. The pin set travels as
  `env:` in `release.yml` (see above), which is the YAML
  equivalent of a clump kept together.
- **Shotgun Edits** — Not a defect. TASK-010 touches both
  workflows because pinning *every* `uses:` is one logical
  change; TASK-011 touches only `release.yml`, the only file
  with the cache-poisoning / superfluous-actions findings.
- **Feature Envy** — N/A: no methods manipulating another class.
- **Magic Numbers** — `timeout-minutes: 20/60/15` are explicit
  per-job policy values, not hidden literals in logic. YAML has
  no safe named-constant mechanism for `timeout-minutes`
  (expressions/`env:` there are untested on runners); leaving
  them as literals is preferable to a risky refactor.
- **Overengineering** — None found. The `gh release create`
  replacement in TASK-011 is a deliberate simplification
  (removes a third-party action), not added machinery.

Stale comments: none introduced by TASK-010/011. TASK-010
removed the now-obsolete "pin to a full commit SHA in
production" policy notes; the `softprops/action-gh-release`
mention in the publish comment is intentional provenance for
the TASK-011 replacement. Pinning is consistent: no unpinned
`uses:` remains in either workflow.

## Pre-existing issues for parent review (not fixed here)

1. `ci.yml` line 90 comment says "TASK-010 finding" for the
   explicit `nsh test plugins/wow/settings.test.tsx` step, but
   `git blame` dates it to `34a7709` (pre-arbitre-migration);
   arbitre-migration TASK-010 was pinning/hardening, not NSH
   test discovery. Misattributed task reference from an earlier
   plan numbering; untouched by TASK-010/011.
2. `release.yml` concurrency group includes
   `github.event.pull_request.number`, which never applies to
   its `push: tags` / `workflow_dispatch` triggers, and for a
   dispatch `github.ref` is the dispatch branch, not the input
   tag — two dispatches for different tags from one branch
   serialise under `cancel-in-progress: false`. Left unchanged
   (changing the group would change behaviour).
3. TASK-011's `gh release create` fails if a release for the
   tag already exists (re-dispatch), whereas the replaced
   softprops action updated an existing release. Accepted in
   TASK-011; flagging as a behaviour difference, not a
   refactor risk.
4. `AGENTS.md` still documents actionlint — expected; that is
   TASK-008, the next task.
