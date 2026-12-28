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

- [x] `mise.toml` has `act` and `actionlint` entries with the
      versions above and provenance comments, consistent in style
      with the prek comment.
- [x] `mise install act actionlint` succeeds and `act --version` /
      `actionlint --version` report the pinned versions; output is
      recorded in the commit message or task notes.
- [x] `mise.toml` parses (`mise ls` does not error) and the change is
      committed.

## Verification (2026-12-27)

`mise install act actionlint` succeeded (`2/2` tools installed in
1.6s). With the mise shims directory on `PATH` (as `mise activate`
does), bare commands resolve to the mise pins:

```
$ act --version
act version 0.2.99
$ actionlint --version
1.7.12
installed by downloading from release page
built with go1.26.1 compiler for windows/amd64
$ mise ls act actionlint
act         0.2.99  ...\syncdoodad\mise.toml  0.2.99
actionlint  1.7.12  ...\syncdoodad\mise.toml  1.7.12
```

`mise exec -- act --version` / `mise exec -- actionlint --version`
report the same versions. Caveat, recorded honestly: in a fresh
non-activated `pwsh`, the mise shims directory is not on `PATH`, so
bare `act --version` fails and bare `actionlint --version` resolves
to a pre-existing unrelated build at `C:\Users\Derek\go\bin\actionlint.exe`
(`v1.7.12`, "installed by building from source") that happens to
report the same version number. Verification above was therefore
done via the shims / `mise exec`, not a bare shell. Pre-existing
issue, not caused by this task; see parent report.

## Notes

- mise resolves `act` via `aqua:nektos/act` and `actionlint` via
  `aqua:rhysd/actionlint` (confirmed on mise-versions). Do not add a
  second install path (winget/choco) to the repo config; `mise` is
  the single toolchain source of truth.
