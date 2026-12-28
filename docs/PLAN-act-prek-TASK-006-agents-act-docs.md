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

- [ ] The three doc updates above are present, consistent with the
      shipped config, and every command shown is one verified in
      TASK-002/TASK-003/TASK-008 (or explicitly marked as requiring a
      running Docker daemon).
- [ ] No stale statement (e.g. prek pin list) is left inconsistent.
- [ ] The change is committed.

## Dependencies

- TASK-002, TASK-004.
