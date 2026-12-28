# TASK-004 — Add .github/arbitre.yaml (default profile)

Create `.github/arbitre.yaml` so bare `arbitre` runs use the same
profile as the prek hook:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/jdx/arbitre/main/schema/arbitre-config.json
profile: default
```

Add rule-level overrides ONLY after TASK-011, for findings that are
genuinely false positives, each with a comment justifying it; prefer
fixing the workflow. Never set `profile: correctness` here.

## DoD

- File exists, is valid YAML, sets `profile: default`.
- `git grep -n -i actionlint -- .github/arbitre.yaml` returns nothing.
- Commit (bare `arbitre` may fail until TASK-010/011 land — that is
  expected; TASK-011 makes it exit 0).

## Dependencies

- TASK-003 (hook profile must match this config).
