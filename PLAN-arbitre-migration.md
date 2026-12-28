# PLAN — Replace actionlint with arbitre (jdx/arbitre)

Replace every actionlint reference with `https://github.com/jdx/arbitre`:
pin it in `mise.toml`, wire it into prek (`.pre-commit-config.yaml`),
install it SHA-256-verified in CI (`ci.yml`) and the release `verify`
job (`release.yml`), and document the new setup in `AGENTS.md`. Zero
tracked `actionlint`/`rhysd`/`ACTIONLINT` references may remain.

## Verified facts (2026-12-27)

- Latest arbitre release is **v3.2.0** (published 2026-12-26). Asset
  names: `arbitre_<ver>_<linux|darwin|windows>_<amd64|arm64>.tar.gz`
  (zip on Windows). Digests are published per-asset in the GitHub API
  and in `arbitre_3.2.0_checksums.txt`.
- **v3 publishes no `.pre-commit-hooks.yaml`** (confirmed 404 on main).
  Upstream's hooks page prescribes a repository-local prek/pre-commit
  hook: `entry: arbitre`, `files` covering `.github/workflows/**`,
  `.github/dependabot.y*ml`, and `**/action.y*ml`. Existing local
  hooks in this repo use `language: system`, so the new hook uses that
  (upstream's example uses `unsupported`, pre-commit 4.4+ only).
- `--profile correctness` is the actionlint-equivalent check set
  (upstream migration guide); the `default` profile adds security /
  policy rules (unpinned `uses:`, missing timeouts/permissions,
  concurrency) that the workflows must be fixed to satisfy (answers
  above, TASK-010/011).
- A missing shellcheck/pyflakes companion only prints a note and
  never fails a run, so dropping the old `--shellcheck=` /
  `--pyflakes=` disables is safe on Windows/macOS.
- mise installs arbitre from the mise registry (`mise use -g arbitre`);
  older mise falls back to `github:jdx/arbitre`.
- `jdx/mise-action` v5.7.1 = `a5ec3d509d64a7ab52a24d42140b1d69468bb72d`;
  `install_args: "arbitre"` limits its `mise install` to that one
  tool (no later step uses `mise run`/`mise exec`), and
  `cache: false` keeps it deterministic.

## Verification guidelines

- `git grep -n -i -E 'actionlint|rhysd|ACTIONLINT' -- .` (tracked
  files only, excluding this plan and its task files while they exist)
  returns nothing.
- `arbitre --version` reports 3.2.0 when installed via mise.
- `prek run --all-files` exits 0 (with arbitre installed via mise).
- `pnpm run check`, `pnpm test`, `pnpm run lint` pass if any TS is
  touched (none expected).
- Workflow YAML parses and the new install steps keep the existing
  fail-rather-than-skip, SHA-256-verified download pattern.

## Answers (2026-12-27)

1. **Profile: `default`, and fix the workflows for it.** No baseline.
   This means SHA-pinning every `uses:`, job timeouts, concurrency,
   `persist-credentials: false`, and remediating other default-profile
   findings (TASK-010/011).
2. **CI install: `jdx/mise-action` + `mise.toml`.** Use the
   SHA-pinned action (v5.7.1 =
   `a5ec3d509d64a7ab52a24d42140b1d69468bb72d`) with
   `install_args: "arbitre"` and `cache: false`, so only arbitre is
   installed from the `mise.toml` pin. No `ARBITRE_VERSION` env
   restatement in workflows; `mise.toml` is the single source.
3. **shellcheck/pyflakes: enable where present.** Drop the
   `--shellcheck=` / `--pyflakes=` disables; arbitre auto-detects
   companions on PATH (ubuntu runners have shellcheck; Windows/macOS
   print a note and skip, never fail).
4. **Pin format: plain `arbitre = "3.2.0"`** (mise registry).

## Tasks

### Phase 1 — Research & pinning

- [x] [TASK-001-verify-arbitre-surface](./docs/PLAN-arbitre-migration-TASK-001-verify-arbitre-surface.md)
- [x] [TASK-002-pin-mise](./docs/PLAN-arbitre-migration-TASK-002-pin-mise.md)

### Phase 2 — prek integration

- [x] [TASK-003-replace-prek-hook](./docs/PLAN-arbitre-migration-TASK-003-replace-prek-hook.md)
- [x] [TASK-004-add-arbitre-config](./docs/PLAN-arbitre-migration-TASK-004-add-arbitre-config.md)

### Phase 3 — CI installers

- [x] [TASK-005-ci-installer](./docs/PLAN-arbitre-migration-TASK-005-ci-installer.md)
- [x] [TASK-006-release-installer](./docs/PLAN-arbitre-migration-TASK-006-release-installer.md)

### Phase 4 — Workflow remediation

- [x] [TASK-010-pin-uses-and-harden-jobs](./docs/PLAN-arbitre-migration-TASK-010-pin-uses-and-harden-jobs.md)
- [x] [TASK-011-fix-default-findings](./docs/PLAN-arbitre-migration-TASK-011-fix-default-findings.md)

### Phase 5 — Review, docs & verification

- [x] [TASK-007-refactor-ci-installers](./docs/PLAN-arbitre-migration-TASK-007-refactor-ci-installers.md)
- [ ] [TASK-008-update-agents-md](./docs/PLAN-arbitre-migration-TASK-008-update-agents-md.md)
- [ ] [TASK-009-final-verification](./docs/PLAN-arbitre-migration-TASK-009-final-verification.md)
