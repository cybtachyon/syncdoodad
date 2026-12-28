# TASK-007 — Refactor review of the act/prek work

Review the files touched by the previous 6 commits and identify the following code risks:
 - **Multiple Sources of Truth**: Same calculations done in multiple places.
 - **Duplicate Code**: Nearly-identical code in multiple methods.
 - **Bloaters**: Too many things done in a single method or class.
 - **Data Clumps**: Single variables that travel in a group for multiple methods.
 - **Shotgun Edits**: Commits with singular changes that touch multiple files.
 - **Feature Envy**: Method where over 50% of the code manipulates a different class.
 - **Magic Numbers**: Literals without context in method bodies.
 - **Overengineering**: Methods with single lines of code or slim classes.

Then address and resolve each risk.

## Review findings (2026-12-27)

Scope reviewed: the files touched by TASK-001..006 commits
`685b99d`..`7221b6e` — `mise.toml`, `.actrc`,
`.pre-commit-config.yaml`, `.github/workflows/ci.yml`,
`.github/workflows/release.yml`, `AGENTS.md` (plus the task/plan
docs, which are prose only). No workflow logic was changed; every
fix below is a pin restatement or a doc correction.

- **Multiple Sources of Truth — found, fixed within each workflow.**
  `prek` `0.6.2` and `actionlint` `1.7.12` were restated as literals
  in every install step and step name in both workflows. `ci.yml`
  now has a top-level `env:` (`PREK_VERSION` / `ACTIONLINT_VERSION`,
  mirroring `release.yml`'s existing `NODE_VERSION` / `NSH_VERSION`
  pattern) and `release.yml`'s `env:` gained the same two pins; all
  `prek==…` / `version="…"` / step-name uses now read
  `${{ env.* }}` / `$PREK_VERSION` / `$ACTIONLINT_VERSION` /
  `$env:ACTIONLINT_VERSION`. Residual, justified: the pins still
  exist in `mise.toml` (local, TOML), `.pre-commit-config.yaml`
  (`rev: v1.7.12`, which prek can only read from the config itself),
  both workflows (CI does not use mise), and `AGENTS.md` (docs).
  No shared machine-readable source spans TOML/YAML/docs; the new
  `ci.yml` env comment names all five places a bump must touch.
- **Duplicate Code — found, deliberately not extracted.**
  The bash actionlint install is duplicated `ci.yml` (Linux+macOS)
  vs `release.yml` (Linux-only subset), and `Set up uv` / `Install
  prek` is duplicated verbatim in both workflows (the latter
  predates TASK-005). Extracting into a reusable workflow would
  restructure jobs/`needs` (release `verify` gates three build
  jobs) and is not behaviour-preserving/minimal, so the duplication
  is retained; each copy already cross-references the other. The
  Linux x64/arm64 SHA-256s are identical in both copies (verified
  against `actionlint_1.7.12_checksums.txt` in TASK-005) — a
  drift risk only a shared include could remove.
- **Bloaters — no risk found.** No methods/classes exist in this
  change; the longest unit is the `ci.yml` non-Windows actionlint
  step (~47 lines), a single arch `case` + download/verify/extract
  sequence that must stay in one step so the `GITHUB_PATH` export
  and `--version` proof apply to the same install.
- **Data Clumps — no fixable risk found.** The `(arch, asset,
  expected SHA-256)` triples travel together in each `case`/`switch`
  because upstream asset names and digests are only meaningful as
  a pair; there is no shared abstraction in YAML shell to extract
  them into without an external data file.
- **Shotgun Edits — found, inherent, recorded.** Bumping prek or
  actionlint touches `mise.toml`, `.pre-commit-config.yaml`,
  `ci.yml`, `release.yml`, and `AGENTS.md` (TASK-005 itself touched
  both workflows). This follows from the Multiple Sources of Truth
  residual above, not from sloppy commits: each format needs its
  own pin. Mitigated only within each workflow by the new `env:`;
  see "Pre-existing issues" below.
- **Feature Envy — not applicable.** No methods; YAML steps
  manipulate only their own runner environment.
- **Magic Numbers — no risk found beyond pins.** Versions and
  SHA-256 digests are exact pins with provenance comments
  (mise-versions 2026-12-27; upstream `checksums.txt` + GitHub API
  digests). `--retry 3`, `retention-days: 7` etc. predate this
  change. The `env:` centralisation removes the repeated bare
  literals from step bodies.
- **Overengineering — no risk found.** `.actrc` is 3 lines and
  `mise.toml` gains 2 pins; the bash+pwsh actionlint pair is
  forced by upstream's bash-only `download-actionlint.bash` on
  Windows, not speculative generality.

Known fix (from the lead): `AGENTS.md` "CI / release flow" said
prek was "installed via pip/uv" and omitted the TASK-005 install.
It now states the `setup-uv` + `uv tool install --force
prek==0.6.2` step and the pinned, SHA-256-verified actionlint
1.7.12 download (bash Linux/macOS, pwsh Windows), plus the
release `verify` job equivalent before `scripts/verify.ts
--strict` — consistent with the "prek lint hooks" and "Local
workflow validation (act)" sections.

Pre-existing issues for the parent to review (not fixed here):
1. Cross-format pin shotgun (above): consider a generated pin or
   a reusable workflow only if a future bump actually drifts.
2. `AGENTS.md` "prek lint hooks" install block still leads with
   `uv tool install` / pipx / pip and does not mention
   `mise install` as the primary path, although `mise.toml` and
   `.pre-commit-config.yaml` make mise primary and uv/pipx the
   fallback.
3. TASK-001 noted a stray unrelated `actionlint.exe` on the dev
   machine's Go bin dir reporting the same version; bare
   `actionlint --version` there is not proof of the mise pin
   (use `mise exec --`).

## Definition of Done

- [x] Each risk above is explicitly considered against the diff
      (TASK-001..006 commits); findings and resolutions (or a
      justified "no risk found" per item) are recorded in the commit
      message or task notes.
- [x] Any refactor is behaviour-preserving: `pnpm run check`,
      `pnpm test`, `pnpm run lint`, `prek run --all-files` still pass.
- [x] The review (and any fixes) is committed.

## Dependencies

- TASK-001..006.
