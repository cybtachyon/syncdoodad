# TASK-006 — Document act in `AGENTS.md`

## Objective

Update `AGENTS.md` concisely: (1) add act and actionlint to the
`mise.toml` pin list in "Toolchain & package manager", (2) mention
the `actionlint-system` workflow lint in "prek lint hooks", and
(3) add a short "Local workflow validation (act)" section with the
exact commands agents should run to validate workflows locally.

## Scope

- `AGENTS.md` only. Keep it concise — this is a pointer, not a
  tutorial. Commands must match the shipped `.actrc` / hook behaviour
  from TASK-002/TASK-004 (e.g. `mise install`, `act --list`,
  `act push -W .github/workflows/ci.yml --matrix os:ubuntu-latest`,
  `act -n` dry-run) and state the Docker prerequisite and the
  ubuntu-only limitation plainly.
- Do not duplicate the full prek install block; link/point at the
  existing section.

## Definition of Done

- [x] The three doc updates above are present, consistent with the
      shipped config, and every command shown is one verified in
      TASK-002/TASK-003/TASK-008 (or explicitly marked as requiring a
      running Docker daemon).
- [x] No stale statement (e.g. prek pin list) is left inconsistent.
- [x] The change is committed.

## Verification (2026-12-27)

Re-verified before writing the docs (via `mise exec --`, since mise
shims are not on `PATH` in a fresh shell — TASK-001):

```
$ mise exec -- act --version
act version 0.2.99
$ mise exec -- act --list   # exit 0, warns: no valid docker connection
$ mise exec -- act -n -l    # exit 0, same warning
```

No workflow was run via act: the Docker daemon is down on this dev
machine, so the `act push ...` example in AGENTS.md is marked as
requiring a running Docker daemon. The `actionlint-system` wording
matches `.pre-commit-config.yaml` (`rev: v1.7.12`, args
`-shellcheck=` / `-pyflakes=`); the pin list matches `mise.toml`
(`act = "0.2.99"`, `actionlint = "1.7.12"`); `.actrc` mappings are
quoted as committed in TASK-002.

## Dependencies

- TASK-002, TASK-004.
