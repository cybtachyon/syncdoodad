# TASK-003 — Replace the actionlint prek hook with a local arbitre hook

In `.pre-commit-config.yaml`, remove the `repo: https://github.com/rhysd/actionlint`
block (`rev: v1.7.12`, `actionlint-system`, `-shellcheck=`/`-pyflakes=`)
and add a repository-local hook under `- repo: local`:

```yaml
- id: arbitre
  name: arbitre (GitHub Actions lint, default profile)
  entry: arbitre
  language: system
  args: ["--profile=default"]
  types: [yaml]
  files: '^(\.github/workflows/|\.github/dependabot\.ya?ml$|(.*/)?action\.ya?ml$)'
```

No companion disables: arbitre auto-detects shellcheck/pyflakes on
PATH and only notes their absence. Adapt only if TASK-001 evidence
contradicts a field (e.g. `language`). Update the header comment
above the removed block: system binary pinned via mise, no Go/Docker
variant, default profile (workflows are fixed for it in
TASK-010/011). Do not touch other hooks.

## DoD

- No `actionlint`/`rhysd`/`actionlint-system` string in the file.
- Hook uses `entry: arbitre`, `language: system`, the `files`
  pattern above, `args: ["--profile=default"]`, no companion disables.
- YAML parses. If arbitre is installed, `prek run arbitre
  --all-files` may fail until TASK-010/011 land — record the
  findings, do not suppress them here. Commit.

## Dependencies

- TASK-001 (hook form/flags), TASK-002 (mise pin, for local run).
