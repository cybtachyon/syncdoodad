# TASK-004 — Wire the actionlint lint into `.pre-commit-config.yaml`

## Objective

Add the actionlint workflow lint to the prek config as the
`actionlint-system` hook (system-installed binary from mise — no Go
toolchain download, no network, matching the repo's existing local
hooks), pinned to `rev: v1.7.12`:

```yaml
  - repo: https://github.com/rhysd/actionlint
    rev: v1.7.12
    hooks:
      - id: actionlint-system
```

## Scope

- `.pre-commit-config.yaml` only. Do not change existing hooks.
- Use `actionlint-system`, NOT the default `actionlint` hook
  (which installs via the Go toolchain) and NOT `actionlint-docker`
  (needs a Docker daemon for a lint). Add any `args:` decided in
  TASK-003 (e.g. `-shellcheck=` / `-pyflakes=` if needed for
  cross-platform parity).

## Definition of Done

- [ ] The `actionlint-system` hook is present, pinned to `v1.7.12`,
      with any TASK-003 args applied.
- [ ] `prek run --all-files` exits 0 and the actionlint hook
      actually executes (visible in prek output, not filtered out).
- [ ] `check-yaml` passes on the edited config.
- [ ] The change is committed.

## Dependencies

- TASK-003.
