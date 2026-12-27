# TASK-002 — Gitignore pre-existing untracked `.idea/*.xml`

## Objective
Stop the two pre-existing untracked IDE files from polluting
`git status` (they are local IDE state, not project content). Do not
delete or commit the files themselves.

## Work
1. Add `.idea/*.xml` to the root `.gitignore` under the existing
   `### Sync Doodad` section (top-level `.idea/` only, matching the
   request; the JetBrains template already covers nested/specific
   entries).
2. Verify: `git check-ignore -v .idea/jsLibraryMappings.xml
   .idea/jsonSchemas.xml` reports the new rule for both, and
   `git status --short` no longer lists either file. Confirm no
   tracked file becomes newly ignored (`git ls-files -ci --exclude-standard`
   stays empty).

## Definition of Done
- Both files ignored via the new rule; `git status --short` clean of
  `.idea/` entries; no tracked file newly ignored.
- `prek run --all-files` passes (`.gitignore` formatting untouched
  otherwise). Commit.
