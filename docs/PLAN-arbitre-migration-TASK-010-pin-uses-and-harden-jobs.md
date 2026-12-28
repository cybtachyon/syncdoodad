# TASK-010 — SHA-pin every `uses:` and harden jobs for the default profile

Make `.github/workflows/ci.yml` and `.github/workflows/release.yml`
pass the default-profile policy rules that are mechanical:

1. **Pin every `uses:` to a full 40-char commit SHA**, keeping the
   current tag in a trailing `# vX.Y.Z` comment. Resolve each tag's
   SHA via the GitHub API (`/repos/<owner>/<repo>/git/ref/tags/<tag>`
   or `/git/refs/tags/<tag>`), including `actions/checkout@v7`,
   `pnpm/action-setup@v6`, `actions/setup-node@v7`,
   `dtolnay/rust-toolchain@stable`, `native-shell/setup-nsh@v1`,
   `astral-sh/setup-uv@v10.4.2`, `actions/upload-artifact@v7`,
   `actions/download-artifact@v8`, `softprops/action-gh-release@v3`,
   and the `jdx/mise-action` step. Record the resolved SHAs in the
   commit message. Do not change which action/version is used.
2. **`persist-credentials: false`** on every `actions/checkout` step
   (and any other checkout-like step), unless a later step provably
   needs the token to push — none do here.
3. **`timeout-minutes`** on every job (ci `test`: 20; release
   `verify`: 20, `build`: 60, `build-linux`: 60, `build-macos`: 60,
   `publish`: 15). Adjust only with a stated reason.
4. **Top-level `concurrency`** on both workflows:
   `group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}`
   with `cancel-in-progress: true` in ci.yml and `false` in
   release.yml (a publishing run must never be cancelled).
5. **Permissions**: keep top-level `permissions: contents: read`
   (ci) / release as-is; add job-level `permissions` only where a
   default-profile `missing-permissions` finding actually appears
   and the job needs more (e.g. `publish` already has
   `contents: write`). Do not grant `write` speculatively.

Do not attempt template-injection or other content findings here —
that is TASK-011.

## DoD

- No `uses: <owner>/<repo>@<tag>` remains (every `uses:` is a
  40-char SHA with a `# <tag>` comment, except any `uses:` whose
  upstream tag has no resolvable commit — report those instead).
- Every job has `timeout-minutes`; both workflows have top-level
  `concurrency`; every checkout sets `persist-credentials: false`.
- YAML parses; `git diff` shows only pinning/hardening changes.
  Commit.

## Dependencies

- TASK-005, TASK-006 (mise-action step must be pinned in the same
  pass), TASK-004 (default profile is the target).
