# TASK-008 — Update AGENTS.md to arbitre

Rewrite every actionlint mention in `AGENTS.md` so the file is the
accurate single source of truth for the new setup:

- Toolchain section: `arbitre = "3.2.0"` pin (backend per TASK-002)
  instead of `actionlint = "1.7.12"` / `aqua:rhysd/actionlint`.
- prek lint hooks section: describe the local `arbitre` hook
  (`entry: arbitre`, `language: system`, mise-pinned binary, not a
  repo hook — v3 ships no `.pre-commit-hooks.yaml`), its
  `--profile=default` arg, shellcheck/pyflakes auto-detected on
  PATH (note-only when absent), the `.github/arbitre.yaml` default
  profile, and CI installing arbitre via SHA-pinned
  `jdx/mise-action` (`install_args: "arbitre"`) before
  `prek run --all-files`.
- Local workflow validation (act) section: lint workflows with the
  `arbitre` prek hook instead of `actionlint-system`.
- CI / release flow section: replace the pinned SHA-256-verified
  actionlint download description with the `jdx/mise-action`
  arbitre install in ci.yml and release.yml `verify` (no
  `ARBITRE_VERSION` env restatement — `mise.toml` is the source);
  note every workflow `uses:` is SHA-pinned for the default
  profile.

## DoD

- `git grep -n -i -E 'actionlint|rhysd|ACTIONLINT' -- AGENTS.md`
  returns nothing.
- Every replacement is factually consistent with the committed
  `mise.toml`, `.pre-commit-config.yaml`, `.github/arbitre.yaml`,
  `ci.yml`, and `release.yml`. Commit.

## Dependencies

- TASK-002 through TASK-006 (documents what was actually built).
