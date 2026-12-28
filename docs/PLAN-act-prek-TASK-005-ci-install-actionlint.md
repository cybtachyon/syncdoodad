# TASK-005 — CI: install pinned actionlint before `prek`

## Objective

Questionnaire answer Q3 = enforce: install the pinned actionlint
(1.7.12) in CI before every `prek run --all-files` invocation so the
`actionlint-system` hook fails rather than silently skipping when
the linter is absent. act itself is local-only and is NOT installed
in CI.

## Scope

- `.github/workflows/ci.yml` (prek step, all three OS matrix legs)
  and `.github/workflows/release.yml` `verify` job — first check
  whether `scripts/verify.ts --strict` invokes prek/actionlint; add
  the install there only if it does.
- Prefer the repo's existing install idiom: pinned direct download
  with SHA-256 verification (like the Inno Setup / appimagetool
  steps) or the upstream `scripts/download-actionlint.bash` with an
  explicit version — but verify it actually works on Windows too
  (the download script is bash; on `windows-latest` use a pwsh
  equivalent or `shell: bash` if Git Bash is present — test the
  chosen path, do not assume). Alternative: a pinned mise install
  if it fits the existing steps. Do not add an unpinned installer.

## Definition of Done

- [x] Every CI `prek` invocation is preceded by a pinned,
      verified actionlint install on all relevant OS legs.
- [x] `actionlint --version` in CI would report 1.7.12 (install
      step prints it); the install approach is recorded in comments.
- [x] `prek run --all-files` locally still exits 0.
- [x] The change is committed.

## Dependencies

- TASK-004.

## Verification (2026-12-27)

Asset names and SHA-256 digests verified from the v1.7.12 GitHub
release: the six `linux`/`darwin`/`windows` × `amd64`/`arm64`
digests in the steps match both the release's
`actionlint_1.7.12_checksums.txt` and the GitHub API asset `digest`
fields. `scripts/verify.ts --strict` does invoke
`prek run --all-files` (lines 132–141), so `release.yml`'s `verify`
job (ubuntu-latest) got the same bash install step; no other job
runs prek. act is not installed in CI.

Locally (Windows x64): the exact pwsh step logic was run against
the real download — SHA-256 verified, extracted, and
`actionlint --version` printed `1.7.12`. The Linux tarball's
downloaded SHA-256 also matched and `tar -tzf` confirmed a
top-level `actionlint` member. The bash/macOS and Windows-ARM64
branches use the same logic with their verified asset/hash; they
could not be executed on this host.

```
$ mise exec -- prek run --all-files   # actionlint hook Passed; exit 0
```
