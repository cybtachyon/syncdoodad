# TASK-001 — Pin act and actionlint in mise.toml

## Objective

Pin both tools in `mise.toml` alongside the existing tools (node,
nsh, pnpm, rust, prek), following the repo convention of exact pins
with a provenance comment (see the `prek = "0.6.2"` entry).

## Scope

- `mise.toml` only (plus this task file).
- Questionnaire answers (2026-12-27): act exact `0.2.99`
  (`aqua:nektos/act`, latest verified 2026-12-27 via mise-versions)
  and actionlint exact `1.7.12` (`aqua:rhysd/actionlint`, latest
  verified 2026-12-27).

## Definition of Done

- [ ] `mise.toml` has `act` and `actionlint` entries with the
      versions above and provenance comments, consistent in style
      with the prek comment.
- [ ] `mise install act actionlint` succeeds and `act --version` /
      `actionlint --version` report the pinned versions; output is
      recorded in the commit message or task notes.
- [ ] `mise.toml` parses (`mise ls` does not error) and the change is
      committed.

## Notes

- mise resolves `act` via `aqua:nektos/act` and `actionlint` via
  `aqua:rhysd/actionlint` (confirmed on mise-versions). Do not add a
  second install path (winget/choco) to the repo config; `mise` is
  the single toolchain source of truth.
