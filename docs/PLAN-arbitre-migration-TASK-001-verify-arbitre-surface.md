# TASK-001 — Verify the arbitre 3.2.0 install surface

Verify, from upstream sources (not assumption), everything later tasks
depend on: the pinned version, mise resolution, CLI flags, release
asset names/digests, and the local-hook form.

## DoD

- Confirm latest release is v3.2.0 via the GitHub API; record SHA-256
  digests for: `linux_amd64`, `linux_arm64`, `darwin_amd64`,
  `darwin_arm64`, `windows_amd64`, `windows_arm64` (asset names
  `arbitre_3.2.0_<os>_<arch>.tar.gz`, zip on Windows).
- Confirm `mise ls-remote arbitre` (or equivalent) resolves 3.2.0 via
  the registry; if the registry entry is missing, record that
  `github:jdx/arbitre` is required instead. If mise is unavailable,
  record that and proceed on the docs evidence already gathered.
- Confirm `arbitre --help` (if installable locally) or upstream docs
  accept: `--profile=correctness`, `--shellcheck=` (empty = off),
  `--pyflakes=` (empty = off). Record any discrepancy.
- Confirm v3 has no `.pre-commit-hooks.yaml` (already 404 on main).
- Append the verified digests/flags to this task file (or the plan's
  Verified facts) so TASK-005/006 copy them verbatim. No other file
  changes; commit nothing except any recorded evidence if needed.

## Dependencies

- None (first task).

## Verified evidence (2026-12-27, re-verified independently by agent-1)

No production file was changed for this task. Evidence gathered from the
GitHub API, a downloaded `checksums.txt`, the local mise registry, and a
local `mise install arbitre@3.2.0` (installed into the mise data dir only;
`git status` stayed clean, `mise.toml` untouched).

### Release and digests

- `GET https://api.github.com/repos/jdx/arbitre/releases/latest` →
  `tag_name: v3.2.0`, `name: v3.2.0: ...`, `published_at:
  2026-12-26T16:12:07Z`, `draft: false`, `prerelease: false`,
  `immutable: true`. Confirms v3.2.0 is the latest release.
- SHA-256 digests from the API asset `digest` fields, cross-checked
  against a freshly downloaded `arbitre_3.2.0_checksums.txt` (its own
  SHA-256 `fe65e9c2b5e1401d5feef25978005935cfea4185e068703ea76fa1e0cbe5e359`
  matches the API digest for that asset; all six digests below match the
  checksums file verbatim). Copy these verbatim in TASK-005/006:

  | Asset | SHA-256 |
  | --- | --- |
  | `arbitre_3.2.0_linux_amd64.tar.gz` | `6773f6aa86ec80d1a613f2b5e27e93ba54100581e36499bdffa4df9325d055f3` |
  | `arbitre_3.2.0_linux_arm64.tar.gz` | `3e2674a588bcec47047b0a722b144e0712b04f93f629ad6ee4b0234356c37894` |
  | `arbitre_3.2.0_darwin_amd64.tar.gz` | `7ecc7a5ddd94ab933d98d04c0f44cbc09497742201720644562634e39223b437` |
  | `arbitre_3.2.0_darwin_arm64.tar.gz` | `0350a73ab4ee32768699dcdf3d0d89c098061762304cc693d5ae707a78a295d8` |
  | `arbitre_3.2.0_windows_amd64.zip` | `1af8bad7262085d246185c14e350d49a0e4763281e0a087b59935dbac91a8653` |
  | `arbitre_3.2.0_windows_arm64.zip` | `42ca7293faec5ac2d7a100b327bcbd9104be7adac8cd2683f8f75462f6d0bed9` |

  Windows assets are `.zip` (all three Windows arches); all other
  platforms are `.tar.gz`. The release also ships extra arches
  (`freebsd_*`, `linux_386`, `linux_armv6`, `windows_386`) and a
  `packslip.sigstore.json` — none are needed by this repo.

### mise resolution

- Local mise `2026.12.15 windows-x64`. `mise ls-remote arbitre` lists
  `2.0.2 … 3.0.0, 3.1.0, 3.2.0` — **3.2.0 is the highest**, so the
  registry resolves it; no `github:jdx/arbitre` fallback is required.
- `mise install arbitre@3.2.0` succeeded in 1.6 s, downloading
  `arbitre_3.2.0_windows_amd64.zip` from the release page (registry
  backend). `mise ls arbitre` → `3.2.0`;
  `mise exec arbitre@3.2.0 -- arbitre --version` → `3.2.0`.
  Note: `mise info --tool arbitre@3.2.0` errors with "no tasks defined
  in …" on this mise build — pre-existing quirk, unrelated; `ls-remote`
  / `install` / `exec` are the authoritative probes.

### CLI flags (`arbitre --help`, v3.2.0)

- `-p, --profile <NAME>`: "Rule profile: correctness, default or
  pedantic." Help example: `arbitre --profile correctness` =
  "what actionlint checks". `--profile=bogus` exits 2 with
  `available values are "correctness", "default" and "pedantic"`.
- `--shellcheck <CMD>`: "Command or path of shellcheck (default
  shellcheck). Empty disables the integration. A command given here
  must exist (exit status 3 otherwise)".
- `--pyflakes <CMD>`: same wording for pyflakes. So the empty-value
  form `--shellcheck=` / `--pyflakes=` is the documented disable;
  a non-empty nonexistent path would fail with exit 3.
- Behaviour probes on `.github/workflows/ci.yml` (unmodified):
  `--profile=correctness --shellcheck= --pyflakes=` → exit 0, no
  findings; `--profile=default --shellcheck= --pyflakes=` → exit 1,
  32 lines of findings (expected pre-remediation: `concurrency-limits`,
  `missing-timeout`, `unpinned-uses`, … — TASK-010/011 scope);
  `--profile=default` without the disables → exit 1, 33 lines (one
  extra line: the shellcheck/pyflakes-not-found note), confirming a
  missing companion only prints a note and never fails the run.
  No discrepancy with the plan's flag claims.

### Local-hook form

- `https://raw.githubusercontent.com/jdx/arbitre/main/.pre-commit-hooks.yaml`
  → **HTTP 404**. Confirmed: v3 publishes no `.pre-commit-hooks.yaml`;
  TASK-003 must use a repository-local hook (`language: system`,
  `entry: arbitre`).
