# Actions-update research — migration matrix (TASK-001)

Fetched 2026-12-27 from each action repo's default branch
(`https://api.github.com/repos/<owner>/<repo>` for `default_branch`,
`https://raw.githubusercontent.com/<owner>/<repo>/<default-branch>/action.yml`
for the manifest, `https://api.github.com/repos/<owner>/<repo>/releases/latest`
and `/releases/tags/<major>.0.0` for release notes). No version claim in
this file is from memory. This is a working artifact for
TASK-002/TASK-003/TASK-005; remove it during Finalize cleanup.

Scope: 9 distinct actions, 30 `uses:` sites total
(`.github/workflows/ci.yml`: 6 sites; `release.yml`: 24 sites).

## Verdict summary

| Action | Current | Latest major (patch) | Default branch | Runtime (latest) | Decision |
| --- | --- | --- | --- | --- | --- |
| `actions/checkout` | `@v4` | **v7** (v7.0.1) | `main` | `node24` | **Bump to `@v7`**, `with:` unchanged |
| `pnpm/action-setup` | `@v4` | **v6** (v6.1.1) | `master` | `node24` | **Bump to `@v6`**, **drop `version:`** |
| `actions/setup-node` | `@v4` | **v7** (v7.2.0) | `main` | `node24` | **Bump to `@v7`**, `with:` unchanged |
| `dtolnay/rust-toolchain` | `@stable` | no newer major (only tag `v1`; `@stable` branch is the moving ref) | `master` | `composite` | **Keep `@stable`**, no `with:` |
| `native-shell/setup-nsh` | `@v1` | **v1** (v1.0.0 — only release) | `main` | `composite` | **Keep `@v1`**, `version:` unchanged |
| `astral-sh/setup-uv` | `@v5` | **v10** (v10.4.2) | `main` | `node24` | **Bump to `@v10`**, no `with:` (unchanged) |
| `actions/upload-artifact` | `@v4` | **v7** (v7.0.2) | `main` | `node24` | **Bump to `@v7`**, `with:` unchanged |
| `actions/download-artifact` | `@v4` | **v8** (v8.0.2) | `main` | `node24` | **Bump to `@v8`**, `with:` unchanged (adopt `digest-mismatch: error` default) |
| `softprops/action-gh-release` | `@v2` | **v3** (v3.1.1) | `master` | `node24` | **Bump to `@v3`**, `with:` unchanged — no hold |

Node pin: **keep `26.15.1`** (see §10). Pinning style: floating major
tags (Q1). Changed upstream defaults are adopted unless they change job
behaviour (Q4) — the only default that bites is
`download-artifact` `digest-mismatch` (see §8); it is adopted.

Runner requirement common to all `node24` bumps: Actions Runner
≥ v2.327.1 (stated in the v5/v6/v7 release notes). All runners used
here are GitHub-hosted (`*-latest`, `ubuntu-24.04*`, `windows-11-arm`),
which track current runner versions. No self-hosted runners exist.

## 1. `actions/checkout` — `@v4` → `@v7` (v7.0.1)

- Default branch: `main`. Latest release: `v7.0.1` (2026-07-20);
  floating `@v7` resolves to `v7.0.1` (SHA `3d3c42e5aac5ba805825da76410c181273ba90b1`).
- Runtime: `node20` at v4 → `node24` at v5 (release notes: "Update
  actions checkout to use node 24"), still `node24` on `main`.
- Inputs on `main` (all used inputs exist, defaults unchanged from v4):
  `repository` (default `${{ github.repository }}`), `ref`,
  `token` (default `${{ github.token }}`), `ssh-key`,
  `ssh-known-hosts`, `ssh-strict` (default `true`), `ssh-user`
  (default `git`), `persist-credentials` (**default `true`, unchanged**),
  `path`, `clean` (default `true`), `filter`, `sparse-checkout`,
  `sparse-checkout-cone-mode` (default `true`), `fetch-depth`
  (**default `1`, unchanged**), `fetch-tags` (default `false`),
  `show-progress` (default `true`), `lfs` (default `false`),
  `submodules` (default `false`), `set-safe-directory` (default `true`),
  `github-server-url`, `allow-unsafe-pr-checkout` (**new in v7,
  default `false`**).
- Deltas v4 → v7:
  - v5: node20 → node24 only.
  - v6: credential persistence moved to a separate file
    ("Persist creds to a separate file"); `persist-credentials`
    default is still `true`. No input change.
  - v7: blocks checking out fork PR code for `pull_request_target` /
    `workflow_run` (new `allow-unsafe-pr-checkout`, default `false`).
    This repo only triggers on `push` / `pull_request` / tag push /
    `workflow_dispatch`, so the gate never fires. ESM migration.
- This repo's usage: `ref: ${{ inputs.tag || github.ref }}` +
  `fetch-depth: 0` (4 release sites), bare `uses:` (2 sites: ci `test`,
  release `verify`). All inputs still exist with identical defaults.
- Replacement (all 6 sites; only the ref changes):

```yaml
- uses: actions/checkout@v7
```

```yaml
- uses: actions/checkout@v7
  with:
    ref: ${{ inputs.tag || github.ref }}
    fetch-depth: 0
```

## 2. `pnpm/action-setup` — `@v4` → `@v6` (v6.1.1), drop `version:`

- Default branch: `master`. Latest release: `v6.1.1` (2026-11-03);
  floating `@v6` resolves to v6.1.1.
- Runtime: `node20` at v4 → `node24` at v5 ("Updated the action to
  use Node.js 24"), still `node24` on `master`. v6.0.0 added pnpm v11
  support.
- Inputs on `master`: `version` (optional, no default),
  `dest` (default `~/setup-pnpm`), `run_install` (default `'null'`),
  `cache` (default `'false'`), `cache_dependency_path` (default
  `pnpm-lock.yaml`), `package_json_file` (default `package.json`),
  `standalone` (default `'false'`; for pnpm v12 a no-op — the plain
  `pnpm` package is already a native executable). No input removed
  since v4; only `standalone`'s description changed.
- **`version:` is still honoured, but conflicts with
  `packageManager`.** `src/install-pnpm/run.ts` (`readTargetVersion`)
  on `master`: if `version` is set and `packageManager` in
  `package.json` resolves to a different version, the action **throws**
  ("Multiple versions of pnpm specified … Remove one of these
  versions"). If `version` is set and equal, it is used; if unset, it
  reads `devEngines.packageManager` first, then `packageManager`
  (`pnpm@…`, integrity suffix stripped), then errors. The README
  confirms: "`version` … **Optional** when `package.json` declares
  pnpm in `packageManager`".
- This repo: `package.json` has `"packageManager": "pnpm@12.30.1"`,
  exactly equal to the current `version: 12.30.1` (ci) and
  `version: ${{ env.PNPM_VERSION }}` with `PNPM_VERSION: "12.30.1"`
  (release). Per Q3, **drop `version:`** and rely on
  `packageManager`; the resolved pnpm version is identical.
  Note the upstream README also advertises the newer `pnpm/setup`
  action — **not** adopted: out of scope (different action, different
  install model), Q1/Q3 only sanction the `version:` drop.
- Replacement (all 5 sites — ci `test`, release `verify`, `build`,
  `build-linux`, `build-macos`): bare `uses:`, no `with:` block:

```yaml
- name: Set up pnpm
  uses: pnpm/action-setup@v6
```

- Consequence for TASK-003: `PNPM_VERSION` in release.yml's top-level
  `env:` is then consumed by nothing. Remove that env entry as part of
  the same input migration (its only consumers were the four dropped
  `version:` lines). `NODE_VERSION` / `NSH_VERSION` stay.

## 3. `actions/setup-node` — `@v4` → `@v7` (v7.2.0), `with:` unchanged

- Default branch: `main`. Latest release: `v7.2.0` (2026-12-02);
  floating `@v7` resolves to v7.2.0.
- Runtime: `node20` at v4 → `node24` at v5, still `node24` on `main`.
- Inputs on `main`: `node-version`, `node-version-file`,
  `architecture`, `check-latest` (default `false`),
  **`allow-alpha` (new in v7.2.0, default `false`)**,
  `registry-url`, `scope`, `token`, `cache`,
  **`package-manager-cache` (new in v5, default `true`)**,
  `cache-dependency-path`, `mirror`, `mirror-token`,
  **`force-mirror` (new, default `false`)**. Removed since v4:
  `always-auth` (v6, deprecated; never used here).
- Deltas v4 → v7:
  - v5: node24; automatic caching with package-manager detection when
    no `cache` input is given, controlled by `package-manager-cache`
    (default `true`).
  - v6: automatic caching now applies **only to npm** (README
    "Breaking changes in V6": "For other package managers, such as
    Yarn and pnpm, caching is disabled by default and must be
    configured manually using the `cache` input"). `always-auth`
    removed. This repo's explicit `cache: pnpm` is exactly the
    manual configuration v6 requires — behaviour preserved.
  - v7: ESM migration only; no input/output/behaviour change except
    removal of the dummy `NODE_AUTH_TOKEN` export (only relevant
    when `registry-url` is set; not used here).
- This repo's usage (5 sites): `node-version: "26.15.1"` (ci) or
  `node-version: ${{ env.NODE_VERSION }}` (release) + `cache: pnpm`.
  Both inputs exist on `main` with unchanged meaning. The ci comment
  ("pnpm/action-setup runs first so `cache: pnpm` can locate the pnpm
  executable") remains accurate and must be kept.
- Replacement (only the ref changes):

```yaml
- name: Set up Node
  uses: actions/setup-node@v7
  with:
    node-version: "26.15.1"
    cache: pnpm
```

## 4. `dtolnay/rust-toolchain` — keep `@stable`

- Default branch: `master`. No versioned releases; the only tag is
  `v1` (SHA `d915a31d3cb64096b97269d1c7dd6373c82e7d31`). The moving
  `stable` branch (used here) is the current head; `master`'s
  `action.yml` requires `toolchain`, but the `stable` branch's
  `action.yml` (fetched) makes it optional with `default: stable`.
- Runtime: `composite` (shell steps; no Node runtime at all) — the
  Node-20 deprecation does not apply.
- Inputs: `toolchain` (default `stable` on `@stable`), `targets`,
  `target`, `components`. This repo passes no `with:` at either site.
- Decision: **keep `dtolnay/rust-toolchain@stable` verbatim** (2 sites:
  ci `test`, release `verify`). There is no newer major to bump to.

## 5. `native-shell/setup-nsh` — keep `@v1`

- Default branch: `main`. Only release is `v1.0.0` (2026-12-10);
  `@v1`, `@stable`, and `@nightly` all resolve to the same commit as
  v1.0.0. `@v1` **is** the latest major.
- Runtime: `composite` (bash/PowerShell scripts; no Node runtime).
- Inputs on `main`: `version` (no default; precedence: explicit
  `version` > `.nsh_version` > `stable`, or `nightly` via `@nightly`),
  `components` (default `""`), `cache` (default `"true"`),
  `token` (default `${{ github.token }}`). This repo passes only
  `version: "0.10.1"` (ci) / `version: ${{ env.NSH_VERSION }}`.
- Decision: **keep `native-shell/setup-nsh@v1` and the `version:`
  input unchanged** (5 sites: ci `test`, release `verify`, `build`,
  `build-linux`, `build-macos`). The `version` input is still
  authoritative when set, so the NSH 0.10.1 pin is preserved.
  `AGENTS.md`'s `native-shell/setup-nsh@v1` mention remains factually
  correct (Q5: no docs change needed for this action).

## 6. `astral-sh/setup-uv` — `@v5` → `@v10` (v10.4.2), no `with:`

- Default branch: `main`. Latest release: `v10.4.2` (2026-12-03);
  floating `@v10` resolves to v10.4.2.
- Runtime: `node20` at v5 and v6 → `node24` at v8, still `node24` on
  `main`.
- Inputs on `main`: `version` (default `""`; falls back to
  `pyproject.toml` / `latest`), `version-file` (default `""`),
  `python-version`, `python-arch`, `activate-environment` (default
  `"false"`), `venv-path`, `no-project` (default `"false"`),
  `working-directory` (default `${{ github.workspace }}`),
  `checksum`, `require-checksums` (default `"false"`),
  `github-token`, `enable-cache` (default `"auto"`),
  `cache-dependency-glob`, `restore-cache` (default `"true"`),
  `save-cache` (default `"auto"`), `cache-suffix`, `cache-local-path`,
  `prune-cache` (default `"false"`), `cache-python` (default
  `"false"`), `ignore-nothing-to-cache`, `ignore-empty-workdir`,
  `tool-dir`, `tool-bin-dir`, `manifest-file`,
  `download-from-astral-mirror` (default `"true"`),
  `add-problem-matchers` (default `"true"`), `quiet`,
  `resolution-strategy` (default `"highest"`).
- Deltas v5 → v10 (all defaults that changed were for inputs this
  repo never sets — it uses a bare `uses:`):
  - v6: removed `pyproject-file` / `uv-file`; added
    `activate-environment` (default `"false"`, so `python-version`
    no longer auto-activates a venv) and `working-directory`;
    `cache-dependency-glob` default broadened; self-hosted runners no
    longer get a forced `UV_CACHE_DIR`.
  - v8: node24. v9: `prune-cache` default `"true"` → `"false"`.
  - v10: `enable-cache: auto` now **disables** the cache on
    `pull_request_target`, `workflow_run`, and `release` events
    (cache-poisoning protection); `version: latest-known` added.
    The repo's `release` (tag-push) runs would therefore skip the uv
    cache, and `ci` (push/PR) keeps it — per Q4 this new default is
    adopted (it does not change what is installed; `uv tool install
    prek==0.6.2` follows in the next step regardless).
- Replacement (2 sites: ci `test`, release `verify`):

```yaml
- name: Set up uv
  uses: astral-sh/setup-uv@v10
```

## 7. `actions/upload-artifact` — `@v4` → `@v7` (v7.0.2), `with:` unchanged

- Default branch: `main`. Latest release: `v7.0.2` (2026-10-07);
  floating `@v7` resolves to v7.0.2.
- Runtime: `node20` at v4 → `node24` default at v6 (v5 had
  preliminary Node 24 support), still `node24` on `main`.
- Inputs on `main`: `name` (default `'artifact'`), `path` (required),
  `if-no-files-found` (default `'warn'`), `retention-days`,
  `compression-level` (default `'6'`), `overwrite` (default `'false'`),
  `include-hidden-files` (default `'false'`), **`archive` (new in
  v7, default `'true'`)**. No input removed since v4.
- Deltas v4 → v7: v5/v6 are Node 24 transitions. v7 adds direct
  (unzipped) single-file uploads via `archive: false` (default
  `true`, so zipped behaviour is unchanged) and ESM. Artifacts have
  been immutable since v4 (same name cannot be re-uploaded in one
  run); this repo uploads three distinct per-matrix names
  (`syncdoodad-{windows,linux,macos}-<arch>`), one per job instance,
  so nothing changes.
- This repo's usage (3 sites: `build`, `build-linux`, `build-macos`):
  `name`, multiline `path`, `if-no-files-found: error`,
  `retention-days: 7`. All still exist with identical defaults.
- Replacement (only the ref changes; e.g.):

```yaml
- name: Upload artifact
  uses: actions/upload-artifact@v7
  with:
    name: syncdoodad-windows-${{ matrix.arch }}
    path: |
      release/syncdoodad-*-windows-${{ matrix.arch }}.zip
      release/syncdoodad-*-windows-${{ matrix.arch }}-setup.exe
      release/SHA256SUMS
    if-no-files-found: error
    retention-days: 7
```

## 8. `actions/download-artifact` — `@v4` → `@v8` (v8.0.2), `with:` unchanged

- Default branch: `main`. Latest release: `v8.0.2` (2026-10-07);
  floating `@v8` resolves to v8.0.2.
- Runtime: `node20` at v4/v6 → `node24` at v7, still `node24` on
  `main`.
- Inputs on `main`: `name`, `artifact-ids`, `path`, `pattern`,
  `merge-multiple` (default `'false'`), `github-token`,
  `repository` (default `${{ github.repository }}`),
  `run-id` (default `${{ github.run_id }}`),
  **`skip-decompress` (new in v8, default `'false'`)**,
  **`digest-mismatch` (new in v8, default `'error'`)**. No input
  removed since v4.
- Deltas v4 → v8:
  - v5: single-artifact-by-ID downloads now extract directly to
    `path/` (was `path/<name>/`). This repo downloads by `pattern`,
    not by ID — unaffected.
  - v6/v7: Node 24 transitions.
  - v8: ESM; skips unzipping non-zipped downloads; **digest
    mismatch now fails by default** (`digest-mismatch: error`, was a
    warning). Per Q4 the new default is adopted — no `with:` change;
    a corrupted upload should fail the publish job.
- This repo's usage (1 site, release `publish`): `pattern:
  syncdoodad-*`, `path: artifacts`. Both still exist.
- Replacement:

```yaml
- name: Download build artifacts
  uses: actions/download-artifact@v8
  with:
    pattern: syncdoodad-*
    path: artifacts
```

## 9. `softprops/action-gh-release` — `@v2` → `@v3` (v3.1.1), `with:` unchanged

- Default branch: `master`. Latest release: `v3.1.1` (2026-12-25);
  floating `@v3` resolves to v3.1.1.
- Runtime: `node20` at v2 → **`node24` at v3.0.0** (release notes:
  "moves the action runtime from Node 20 to Node 24"; "Requires the
  Node 24 Actions runtime (unchanged since v3.0.0)" per v3.1.1),
  still `node24` on `master`. No other breaking change in v3.0.0.
- Inputs on `master`: `body`, `body_path`, `name`, `tag_name`,
  `draft`, `prerelease`, `preserve_order`, `files`,
  `working_directory`, `overwrite_files` (default `'true'`),
  `fail_on_unmatched_files`, **`fail_on_published_release` (new,
  default `false`)**, `repository`, `token` (default
  `${{ github.token }}`), `target_commitish`,
  `discussion_category_name`, **`generate_release_notes`** (still
  present, same meaning), `previous_tag`, `append_body`,
  `make_latest`. **No input used here was removed or renamed**
  v2 → v3; only additions. (v3.1.1 tightened boolean parsing —
  `true`/`false` in any case; the workflow passes YAML `true`, fine.)
- This repo's usage (1 site, release `publish`): `tag_name`,
  `generate_release_notes: true`, `files: release/* + SHA256SUMS`.
  All valid on `master`.
- Decision: **bump, no hold** (Q6). Replacement:

```yaml
- name: Publish GitHub Release
  uses: softprops/action-gh-release@v3
  with:
    tag_name: ${{ inputs.tag || github.ref_name }}
    generate_release_notes: true
    files: |
      release/*
      SHA256SUMS
```

## 10. Node pin verdict — KEEP `26.15.1`

Source: `https://nodejs.org/dist/index.json` (fetched 2026-12-27).
The newest non-prerelease entry overall is `v26.15.1`
(LTS codename **Lithium**, released 2026-12-17, `security: false`);
the next entries are `v26.15.0`, `v26.14.0`, … — there is no newer
`26.x`. (The index head is `v27.0.0-alpha.*` prereleases, not stable.)
Per Q2: keep `26.15.1` in `ci.yml`, release.yml `env.NODE_VERSION`,
and `mise.toml` — no pin change anywhere.

## 11. Complete replacement table (for TASK-002 / TASK-003)

| File | Job / step | Old | New |
| --- | --- | --- | --- |
| `ci.yml` | `test` / checkout | `actions/checkout@v4` | `actions/checkout@v7` |
| `ci.yml` | `test` / Set up pnpm | `pnpm/action-setup@v4` + `version: 12.30.1` | `pnpm/action-setup@v6`, no `with:` |
| `ci.yml` | `test` / Set up Node | `actions/setup-node@v4` | `actions/setup-node@v7` |
| `ci.yml` | `test` / Set up Rust | `dtolnay/rust-toolchain@stable` | unchanged |
| `ci.yml` | `test` / Set up NSH | `native-shell/setup-nsh@v1` | unchanged |
| `ci.yml` | `test` / Set up uv | `astral-sh/setup-uv@v5` | `astral-sh/setup-uv@v10` |
| `release.yml` | `verify` | checkout v4 / pnpm v4 / setup-node v4 / rust / nsh / uv v5 | checkout v7 / pnpm v6 (no `with:`) / setup-node v7 / rust unchanged / nsh unchanged / uv v10 |
| `release.yml` | `build` | checkout v4 / pnpm v4 / setup-node v4 / nsh / upload v4 | checkout v7 / pnpm v6 (no `with:`) / setup-node v7 / nsh unchanged / upload v7 |
| `release.yml` | `build-linux` | same shape as `build` | checkout v7 / pnpm v6 (no `with:`) / setup-node v7 / nsh unchanged / upload v7 |
| `release.yml` | `build-macos` | same shape as `build` | checkout v7 / pnpm v6 (no `with:`) / setup-node v7 / nsh unchanged / upload v7 |
| `release.yml` | `publish` | checkout v4 / download v4 / gh-release v2 | checkout v7 / download v8 / gh-release v3 |

Plus: delete `PNPM_VERSION` from release.yml's top-level `env:`
(§2). Everything else — jobs, triggers, matrices, permissions, step
order, `run:` commands, `NODE_VERSION`, `NSH_VERSION`, `INNO_SETUP_VERSION`,
`APPIMAGETOOL_VERSION`, prek pin, and all non-action comments — is
unchanged. Comment edits are limited to text that names a bumped
action version (e.g. ci.yml's "Policy note … (major tag per
TASK-013)" stays valid; no comment names `setup-nsh@v1` incorrectly).

## 12. Pre-existing issues noticed (not fixed in this research task)

- `release.yml` `verify` job: `PNPM_VERSION` is only used by the
  pnpm steps; after the Q3 `version:` drop it becomes dead env
  (handled in §11 as part of TASK-003, not a pre-existing bug).
- No other pre-existing issues found in the two workflow files
  during research. The GitHub API rate limit was hit mid-research
  (unauthenticated, shared egress IP); remaining release notes were
  fetched from the HTML release pages instead, and no finding rests
  solely on the rate-limited endpoint.
