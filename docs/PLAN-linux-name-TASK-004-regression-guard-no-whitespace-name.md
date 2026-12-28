# TASK-004 — Regression guard: `nsh.json` name must not contain whitespace

## Context

The bug only surfaced in a release build because every test used a
fixture `nsh.json`, never the real one. A future rename back to a spaced
name would re-break Linux (and diverge Windows/macOS) silently until the
next release. Depends on TASK-001.

## Task

Add a test (new file `test/nsh-identity.test.ts`, following the repo's
`node:test` + `tsx` style, reading the real `nsh.json` from the repo
root relative to the test file) asserting:

- top-level `name` is exactly `SyncDoodad` and contains no whitespace;
- `store.locales["en-US"].name`, if present, likewise contains no
  whitespace.

Keep it dependency-free (only `node:fs`/`node:path`/`node:url`).
Do not assert on `window.title` or other display text.

## Definition of Done

- New test passes now and fails if `nsh.json` `"name"` is given a space.
- Full `pnpm test` still passes.
- Task checked `[x]` in `PLAN-linux-name.md` index and committed.
