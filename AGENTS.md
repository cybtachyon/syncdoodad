# AGENTS.md — Sync Doodad

Non-obvious project knowledge for agents and contributors. The design
source of truth is `docs/architecture.md`; the task-by-task source of
truth is `PLAN-syncdoodad.md` plus one file per task in `docs/`
(`PLAN-syncdoodad-TASK-*.md`), plus `PLAN-windows-nsh.md` and its
`docs/PLAN-windows-nsh-TASK-*.md` files for the Windows NSH release
turn. Do not claim a subsystem is implemented until its task file's
Definition of Done is met and committed. The original TASK-001..014
and `PLAN-windows-nsh.md` TASK-001..006 are committed: the WoW
plugin, CLI, NSH host, pipeline, and CI/release workflows exist, with
Windows, Linux, and macOS NSH native release artifacts (unsigned). `docs/architecture.md` carries a
Status table (Implemented / Partial / Deferred) that is the
authoritative "what shipped" record; the sections below describe the
architecture that code must honour, including the still-deferred
parts (Rust `nshm` binding, signing, cloud, Dark Souls, Heroic).

## What Sync Doodad is

A fast, native desktop app that syncs game save data — World of Warcraft
first (including add-ons such as Auctionator) — between a user's devices
through [Syncthing](https://github.com/syncthing/syncthing). It is a
single-process Native Shell (nsh) tray app: the background sync/watch
loops run on a supervisor independent of the UI window lifecycle, so
closing the window must not kill syncing. It is MPL-2.0 licensed
(`LICENSE`, `package.json` `"license": "MPL-2.0"`) to stay
Syncthing-compatible. Release artifacts are unsigned NSH native
packages (combinatorial versioning — see CI/release flow): Windows
zips and Inno Setup 6 installers (x64/arm64), six Linux formats
(x86_64/aarch64), and a macOS `SyncDoodad.app` zip
(`--arch universal`). Ed25519 `.nshpkg` signing and Apple Developer
ID signing/notarisation are deferred until maintainer credentials
exist.

## Staging-only rule (never sync live game folders)

Syncthing must only ever watch an internal staging directory,
`<app_data>/staging/<plugin_id>/`. Live game directories (e.g. a
flavor's `WTF/`) are never Syncthing folders. Plugins move data in and
out of staging with `extract()` (game → staging, after game exit) and
`inject()` (staging → game, only while the game is stopped). Syncing
live folders directly would let incoming network updates mutate files
mid-session and corrupt SavedVariables.

## Class A / Class B WoW rules

Add-ons are discovered from what is actually installed
(`Interface/AddOns/*/*.toc`), never from a hard-coded list.

- **Class A — latest-wins databases** (Auctionator, TradeSkillMaster /
  TSM, plus `.toc` opt-in via `## X-SyncDoodad-Class: A`): WoW rewrites
  these files in full on `/reload` or logout, so file-level sync can
  clobber newer scan history with `.sync-conflict-*` artifacts. Stage a
  sidecar `<file>.meta.json` with monotonic UTC `exportedAt` + `machineId`;
  on inject, silently drop incoming files older than the local file and
  delete `.sync-conflict-*` siblings after resolving.
- **Class B — machine-specific UI/layout** (ElvUI, Bartender4, VuhDo,
  `Config.wtf`): monitor coordinates, `gx*` resolution, `uiScale`, and
  mover/anchor points break across machines. Declare `machineIgnorePaths`
  per add-on (e.g. `ElvDB.profiles.*.movers`); on inject, merge with
  `nshm:lua` `patchKeys` so local values win for ignored paths, keeping
  local overrides in `appData/<plugin>/machine-overrides/<machineId>.json`
  outside Syncthing. Everything else is plain file sync with latest-wins
  on mtime + sidecar meta.

## Dual runtime

Plugin code is split into two execution contexts, and they must not be
merged:

1. **Headless sync worker** — background QuickJS isolate, survives UI
   window close; runs `detect()`, `extract()`, `resolveConflict()`,
   `inject()`. This is what `src/` / `plugins/` TypeScript targets today
   (Node `node:test` + `tsx`).
2. **Settings UI view** (`.nshpkg` mounted in `NshView`) — loaded on
   demand for configuration only, granted only `nshm:config`
   capabilities. Pure logic (no raw `fs`/`child_process` in TSX).

## Rust `ext/` modules are host-only

The capability-sandboxed Rust modules `nshm:saves` (path-jailed I/O),
`nshm:lua` (streaming Lua SavedVariables table surgeon with
`extractKeys`/`patchKeys`), and `nshm:machine` (read-only fingerprint:
machineId hash, monitor count, primary resolution, UI scale) live in
`ext/` and ship with the **host app build**. Per the NSH docs they
**cannot be carried inside a `.nshpkg`**. The crate is std-only and
offline-safe so it builds/tests standalone (`cargo test`); the NSH
binding is feature-gated behind `nsh` (default off) and must not be
faked as working until verified against a real `nsh` CLI. The TS Lua
implementation (TASK-004) is the reference; Rust mirrors its contract
against shared golden fixtures in `test/fixtures/lua/`.

## Capability sandbox

QuickJS plugins get **no raw `fs` or `child_process`** — only the
declared `nshm:*` capabilities in their manifest. Community/local
plugins require an explicit user consent prompt showing requested
capabilities and target paths. `nshm:saves` takes logical roots
(`wow_wtf`, `staging`, `app_data`) plus relative paths, canonicalizes,
and rejects `..` traversal and symlink escapes. All writes are atomic:
write to a temp file in the **same directory**, fsync, then rename.

## Syncthing sidecar contract

Spawned as an isolated child with
`--no-browser --home=<app_data>/syncthing --gui-address=127.0.0.1:0`
(ephemeral loopback port only; the host's `network` capability is
loopback Syncthing REST). Parse `config.xml` **once at startup** to
learn the ephemeral port + API key; runtime state comes from the
`/rest/events` long-poll, not from re-reading `config.xml`. Orphan
prevention is mandatory: Windows Job Object with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, Linux/macOS new process group
(`process_group(0)`) plus `PR_SET_PDEATHSIG(SIGKILL)` on Linux. A
killed host must never leave a Go daemon holding file locks. Pause /
unpause a folder with `PATCH /rest/config/folders/<id>`.

## Debounce, mutex, snapshot rules

- **3-second exit debounce:** on game exit, wait 3 s (`EXIT_DEBOUNCE_MS
  = 3000`) for Battle.net/WoW to flush SavedVariables `.lua` /
  `.lua.bak` renames before `extract()`; if the process reappears
  inside the window, cancel. On game launch, pause the Syncthing folder
  immediately.
- **Per-plugin mutex:** incoming `FolderCompletion` / `ItemFinished`
  events for a staging folder are handled under a per-plugin async
  mutex (FIFO). One plugin's failure is reported via an `onError` hook
  and never crashes the others.
- **Rolling `.bak` snapshots:** before any `inject()` writes a game
  file, snapshot it to `<file>.bak` (newest) plus `.bak.1` / `.bak.2`
  (older), pruning to at most 3. No-op if the source is missing.
- **Single-instance lock:** acquire an OS lock (named mutex on
  Windows, `flock` on Linux/macOS) before UI or Syncthing init; exit
  immediately if another instance is active.
- The TS worker mirrors these rules with injectable clocks/process
  sources so tests are deterministic; do not read wall-clock time or
  real processes inside the engine modules.

## Deferred scope — do not stub as finished

Cloud sync links (Google Drive, OneDrive, ProtonDrive), Dark Souls
I–III, other games, Heroic Games Launcher integration, release
signing (Ed25519 `.nshpkg` and Apple Developer ID signing/
notarisation, including the Mac App Store `.pkg`), and Syncthing
bundling (only a local headless `scripts/build-release.ts` option,
dropped from releases; shipped Windows, Linux, and macOS artifacts
require Syncthing on PATH) are all deferred.
`README.md` and `docs/architecture.md` mark these as deferred.
Leave a `TODO` / deferred marker rather than a fake implementation.

## Toolchain & package manager

- **pnpm only.** `pnpm-lock.yaml` is the one lockfile; keep
  `pnpm-workspace.yaml` (`allowBuilds: esbuild: true`) — deleting it
  breaks esbuild builds. If `npm install` accidentally generates a
  `package-lock.json`, delete it. `packageManager: pnpm@12.30.1`,
  Node `>=22` (mise pins node 26.15.1), TypeScript **5.9.3 pinned**
  (typescript-eslint 8.77.0 cap — do not bump TS without checking
  typescript-eslint compatibility).
- `mise.toml` pins node, nsh 0.10.1, pnpm, rust `stable`,
  `prek = "0.6.2"` (mise registry, `aqua:j178/prek`), `act = "0.2.99"`
  (`aqua:nektos/act`), and `arbitre = "3.2.0"` (plain mise registry
  pin — the single source of truth for the arbitre version).
- Rust 1.100 is on PATH in a fresh shell; in a stale shell add
  `"$env:USERPROFILE\.cargo\bin"` to `$env:Path` first.

## prek lint hooks

```powershell
# Install prek (verified: `prek --version` → prek 0.6.2)
uv tool install prek==0.6.2        # or: pipx install prek==0.6.2
# Fallback if uv/pipx are unavailable: python -m pip install prek
prek install                       # install the git hooks
pnpm install                       # local hooks call node_modules/.bin/*
prek run --all-files               # must exit 0 before committing
```

`.pre-commit-config.yaml` (prek-compatible, same format as pre-commit)
runs: `trailing-whitespace`, `end-of-file-fixer`, `check-yaml`,
`check-toml`, `check-json`, `mixed-line-ending` (pre-commit-hooks
`v5.0.0`), the local `arbitre` workflow lint (a repository-local
`language: system` hook, `entry: arbitre`, not a repo hook — arbitre
v3 ships no `.pre-commit-hooks.yaml` — using the mise-pinned
`arbitre = "3.2.0"` system binary, with `--profile=default`; the
same default profile is set in `.github/arbitre.yaml`. It covers
`.github/workflows/**`, `.github/dependabot.y*ml`, and
`**/action.y*ml`. shellcheck/pyflakes are auto-detected on `PATH`
where present (e.g. Ubuntu runners) and only print a note when
absent — they never fail a run, so no companion disables are set;
CI installs the pinned arbitre before `prek run --all-files`), plus
local hooks —
`eslint --fix` on staged `*.ts`/`*.tsx`,
`tsc --noEmit` whenever any TS file is touched, and
`cargo fmt --check` + `cargo clippy -- -D warnings` when `ext/**` is
staged (via `scripts/prek-cargo.ts`: warns and skips locally if cargo
is absent, fails under `CI`/`PREK_CARGO_REQUIRED=1`; no-op until
`ext/Cargo.toml` exists). Hooks are idempotent and need no network.
If `eslint --fix` rewrites a file, stage the fix and re-run `prek`.

## Local workflow validation (act)

Run GitHub Actions locally with `act` (nektos/act, pinned in
`mise.toml`); for linting workflows, use the `arbitre` prek hook
above — act has no `lint` subcommand. Mise shims are
**not** on `PATH` in a fresh shell, so always invoke act via
`mise exec --`:

```powershell
mise install
mise exec -- act --version   # 0.2.99
mise exec -- act --list      # or: mise exec -- act -n -l (dry-run listing)
# Requires a running Docker daemon — verified only up to the Docker
# boundary on this dev machine (daemon down, 2026-12-27):
mise exec -- act push -W .github/workflows/ci.yml --matrix os:ubuntu-latest
```

- The committed `.actrc` maps only `ubuntu-latest`,
  `ubuntu-24.04`, and `ubuntu-24.04-arm` to `catthehacker/ubuntu`
  Docker images (`act-latest` / `act-24.04`), replacing act's
  built-in defaults (stale micro `node:16` images). There are no
  `windows-`/`macos-` mappings: act can only containerise
  `ubuntu-*` labels, so Windows/macOS legs cannot run locally in
  Docker and must be validated on GitHub/self-hosted runners.
- Verified locally: `mise exec -- act --list` and `mise exec -- act -n -l`
  exit 0 (with a "no valid docker connection" warning). No workflow
  has actually run via act on this dev machine — do not claim one
  did until a run completes against a running Docker daemon.

## Testing

Every task's gates, before committing (main plan, "Verification
guidelines"):

```powershell
pnpm install --frozen-lockfile
pnpm run check      # tsc --noEmit
pnpm test           # node:test via tsx: tsx --test "test/**/*.test.ts"
pnpm run lint       # eslint .
prek run --all-files
# Rust tasks only (once ext/ exists):
cargo test          # std-only crate, offline-safe
# NSH tasks only: `nsh test` — CI gate (see gotchas below)
```

Pipeline scripts are standalone TypeScript under `./scripts/`, run as:

```powershell
npm run tsx -- scripts/<name>.ts   # pnpm run tsx -- scripts/<name>.ts also works
```

There is no Python/Bash logic in the pipeline except trivial one-liners
in the GitHub Actions workflow itself.

Tests prove behaviour with **fixtures, never a real install**: WoW
behaviour uses fixture WoW trees built in `tmpdir` by the tests;
Syncthing behaviour uses an in-process stub HTTP server implementing
the REST surface used; process/watchdog tests use fake process sources
and fake clocks. NSH host tests (`nsh test`, headless QuickJS runner)
run in CI where `native-shell/setup-nsh` installs the CLI.

## CI / release flow

`.github/workflows/ci.yml` (push/PR to `main`, windows/ubuntu/macos
matrix): frozen-lockfile install, `check`, `test`, `cargo test`,
`nsh test` (both `nsh test` and `nsh test plugins/wow/settings.test.tsx`,
unguarded), `lint`, then `prek run --all-files` — preceded by a
`setup-uv` + `uv tool install --force prek==0.6.2` install and a
SHA-pinned `jdx/mise-action` (v5.7.1,
`a5ec3d509d64a7ab52a24d42140b1d69468bb72d`) install with
`install_args: "arbitre"` and `cache: false`, so only arbitre is
installed from the `mise.toml` pin (`mise.toml` is the single source
of truth — no `ARBITRE_VERSION` env restatement) and the `arbitre`
hook fails rather than skipping if the binary is absent. The release
workflow's `verify` job does the same before
`scripts/verify.ts --strict`, which runs `prek run --all-files`.
Every workflow `uses:` is SHA-pinned (with the release version as a
trailing comment), as required by arbitre's default profile.
`.github/workflows/release.yml` (push of `v*` tags or manual dispatch):
verify job (`scripts/verify.ts --strict`) → Windows build jobs
(`windows-latest` x64 + `windows-11-arm` arm64: `scripts/generate.ts`,
Inno Setup 6 pinned in `release.yml`, `scripts/package-windows.ts
--arch <arch>` running
`nsh package --target windows`, artifacts uploaded) → `build-linux`
(`ubuntu-24.04` x86_64 + `ubuntu-24.04-arm` aarch64:
`scripts/generate.ts`, `scripts/package-linux.ts --arch <arch>` —
all six formats: tar.gz, AppImage, Flatpak, deb, RPM, Arch) →
`build-macos` (`macos-latest`, `scripts/generate.ts`,
`scripts/package-macos.ts --arch universal` running
`nsh package --target macos`, unsigned, archived with `ditto` to a
single `.app` zip) → publish job only (needs all three build jobs;
verifies and merges `SHA256SUMS`, creates the GitHub Release with
the runner's built-in `gh release create` — no third-party release
action).
Artifacts are unsigned Windows NSH native zips + Inno Setup 6
`-setup.exe` installers, Linux six formats, and a macOS
`SyncDoodad.app` zip (no `.nshpkg`; Apple signing/notarisation
deferred). `nsh.json` `"icon": "assets/icon.png"` supplies the
macOS `AppIcon.icns`, the Linux `<id>.png`, and the Windows exe
icon; `macos.activationPolicy` is `"accessory"` (menu-bar app, no
Dock icon). Combinatorial versioning: major/minor from
`package.json` via `generate.ts` → `dist/release.json`, patch =
`git rev-list --count HEAD`, `--build` = `((major * 100) + minor) *
10000 + patch`; the tag must be `v<major>.<minor>.<commitCount>`.
`workflow_dispatch` takes an existing tag. The headless
`compile.ts` → `build-release.ts` JS-bundle archives are dropped from
releases. Pushing a `v*` tag
is a maintainer decision — do not tag as part of ordinary tasks.

## Gotchas

- **No WoW install, no Syncthing, no `gh` on this dev machine.**
  NSH 0.10.1 installed successfully during TASK-010 (the
  `v0.10.1` retry after the initial 404) and `nsh test` passed
  locally (3 app + 4 settings tests); the binary may need
  reinstalling via `mise` in a fresh shell. CI installs it via
  `native-shell/setup-nsh@v1` and runs `nsh test` unguarded — if
  it is not on `PATH` locally, let CI be the gate and record the
  status honestly. Likewise never claim a real WoW/Syncthing run
  happened.
- **NSH 0.10.1 quirks:** verify every host API against the 0.10.1
  docs before using it (e.g. window-close interception /
  `Application.setQuitMode`, tray behaviour). If an API is absent,
  document the gap instead of inventing it. On Linux/Wayland, do not
  rely on GTK window-count lifetime — hold an explicit
  `gio::ApplicationHoldGuard` while the tray icon is active.
- **Windows line endings:** this checkout has `core.autocrlf=true`;
  tracked text files are LF in git. The `mixed-line-endings` hook
  normalizes mixed files — let it, and commit the result. Watch
  PowerShell heredocs / `Set-Content` flipping endings in new files.
- **`npm run tsx -- ...` quoting on Windows pwsh:** the `test` script
  relies on PowerShell glob quoting; if it breaks, fix the runner
  rather than dropping the glob silently.
- **No `any` in shipped code:** `eslint.config.js` errors on
  `@typescript-eslint/no-explicit-any` for `src/`, `scripts/`, and
  `plugins/` (tests may use it sparingly). Any justified exception
  needs a comment explaining why.
- **`VERSION` / `package.json` version:** `src/index.ts` `VERSION`
  must stay in sync with `package.json`'s `version`; the smoke test
  enforces it.
- **NSH host tests are headless:** `nsh test` is the QuickJS test
  runner (see https://nsh.dev/docs/testing-and-trace/), not a GUI
  launch.
