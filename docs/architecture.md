Sync Doodad is a single-process Native Shell (nsh) desktop app that minimizes to
the system tray and keeps a background supervisor running independently of
the UI window lifecycle, cross-platform on Windows, Linux, and MacOS.
As shipped, that supervisor is TypeScript (`src/engine/`), not a Rust/tokio
host: there is no Rust host process yet. The tray/window behaviour is
implemented in the NSH host (`app/App.tsx`); the background loops run in
the headless TS worker (`src/` + `plugins/wow/`), which the CLI drives
today. A Rust host is design intent, not 0.1.0 reality.

It manages an isolated SyncThing sidecar on an ephemeral local port
(design intent: OS hold guards and Job Objects/process groups;
as shipped, process-group / `taskkill` tree kills — see the Status
table). Rather than syncing live game
directories directly, a process watchdog (TypeScript, `src/engine/`) pauses SyncThing folders while
games are running and coordinates atomic, snapshot-backed extract() and inject()
pipelines through an internal staging directory after game exit.

## Status (as shipped in 0.1.0)

This document is still the design source of truth; the table below records
what the code actually does. Where the design text below describes a
subsystem that is only Partial, the correction is noted inline.

| Subsystem | Status | Notes |
| --- | --- | --- |
| WoW plugin (flavors, add-on discovery, extract/inject, Class A/B) | Implemented | TypeScript under `plugins/wow/`, fixture-tested; see `docs/wow-plugin.md`. |
| CLI / headless worker (`doctor`, `detect`, `extract`, `inject`, `sync-once`, `watch`) | Implemented | `src/cli.ts` + `scripts/cli.ts`; verified against fixture WoW trees. |
| NSH host shell + WoW settings view (NSH 0.10.1) | Implemented | `nsh.json`, `app/App.tsx`, `plugins/wow/settings.tsx`. `nsh test`: 3 app + 4 settings tests. Window close hides the window (`closeOnPress={false}` + `onClosePress` hide, `Application.setQuitMode("explicit")`); quit only via tray menu / Quit button. |
| Syncthing sidecar (TS supervisor + REST client) | Implemented | `src/syncthing/`: spawn on `127.0.0.1:0`, parse `config.xml` once, runtime state from `/rest/events`; pause/unpause via `PATCH /rest/config/folders/<id>`; Unix process-group kill and Windows `taskkill /T /F` tree kill. No real Syncthing binary is used in tests (in-process stub). |
| Watchdog / supervisor engine | Implemented | `src/engine/`: 3 s exit debounce (`EXIT_DEBOUNCE_MS = 3000`), per-plugin mutex, rolling `.bak` snapshots (max 3), single-instance lock, failure isolation via `onError`. |
| Lua SavedVariables surgeon | Implemented (TS reference) | `src/lua/` (lexer/parser/serializer, `extractKeys`/`patchKeys`, `Config.wtf`). The Rust `ext/` mirror is implemented and `cargo test`-green against the shared golden fixtures, but is **not** a live QuickJS binding. |
| Rust `ext/` modules (`nshm:saves`, `nshm:lua`, `nshm:machine`) | Partial | Pure logic implemented in `ext/` (std-only, `cargo test` 71 tests). The NSH binding in `ext/src/nsh_binding.rs` is a feature-gated (`nsh`, default off) unverified stub that refuses to register; `nsh.json` declares no `"rust": "./ext"` entry. The TS worker uses the TS reference implementations. |
| Capability sandbox / path-jailed I/O | Partial | In the TS worker, all plugin file access goes through the jail (`plugins/wow/jailed-fs.ts` is the only plugin file importing `node:fs`); the Rust jail mirrors the contract. Live QuickJS capability enforcement depends on the unverified `nshm` binding above. |
| Staging-only sync | Implemented | Syncthing only ever watches `<app_data>/staging/<plugin_id>/`; live `WTF/` folders are never Syncthing folders. |
| Syncthing bundling in releases | Deferred (not shipped) | Bundling went with the dropped headless release: no release workflow uses it and no shipped artifact bundles Syncthing. All releases require Syncthing on `PATH`. The only remaining bundling capability is local-only — `scripts/build-release.ts --bundle-syncthing` / `BUNDLE_SYNTCHING=1` via `scripts/syncthing-fetch.ts`, which downloads the pinned Syncthing release (default `v1.28.0`) and verifies its SHA-256 against upstream before extracting. |
| Release artifacts | Implemented (unsigned) | `scripts/generate.ts` → `scripts/package-windows.ts` (`nsh package --target windows`, NSH 0.10.1) produce a Windows NSH native zip (native exe beside its `nsh/` bundle) and an Inno Setup 6 installer for x64 (`windows-latest`) and arm64 (`windows-11-arm`); `scripts/package-linux.ts` produces six Linux formats (tar.gz, AppImage, Flatpak, deb, RPM, Arch `.pkg.tar.zst`) for x86_64 (`ubuntu-24.04`) and aarch64 (`ubuntu-24.04-arm`); `scripts/package-macos.ts` produces a macOS `<Name>.app` zipped with `ditto` (`--arch universal` from `macos-latest`, unsigned, no update archive). All build jobs write `release/SHA256SUMS` and `publish` merges them. Combinatorial versioning: major/minor from `package.json` via `dist/release.json`, patch = `git rev-list --count HEAD`, `--build` = `((major * 100) + minor) * 10000 + patch`. The headless JS-bundle archives (`compile.ts` → `build-release.ts`) are dropped from releases and no longer run by `release.yml`. No `.nshpkg` is built. |
| Ed25519 `.nshpkg` signing | Deferred | 0.1.0 is unsigned; signing needs a maintainer key. |
| Cloud sync links (Google Drive, OneDrive, ProtonDrive) | Deferred | No implementation. |
| Dark Souls I–III, other games | Deferred | Only World of Warcraft ships. |
| Heroic Games Launcher integration | Deferred | No implementation. |
| Windows Job Object enforcement (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) in a Rust host | Deferred | The TS supervisor cannot assign a Job Object from Node; it falls back to `CREATE_NEW_PROCESS_GROUP` + `taskkill /T /F`. Job Object enforcement remains Rust-host design intent, pending the `ext/` binding. |
| `PR_SET_PDEATHSIG(SIGKILL)` on Linux | Deferred (design only) | The TS supervisor kills the child's process group on `stop()`; no `PR_SET_PDEATHSIG` is set anywhere in shipped code. |

Plugins are split between headless background QuickJS worker isolates and
on-demand .nshpkg settings views, interacting with the host strictly through
capability-sandboxed Rust ext/ modules (nshm:saves, nshm:lua, and nshm:machine).
As shipped, that last clause is aspirational: the worker runs the
TypeScript reference implementations in `src/lua/` and `src/core/`
(path jail, atomic writes, machine fingerprint), and the Rust modules
in `ext/` mirror their contracts against shared golden fixtures.
Live `nshm:*` bindings land only when the `nsh` feature is verified
against a real NSH 0.10.1 host (see `ext/README.md`). The design intent
is unchanged: timestamp-based latest-wins rules for databases (like
World of Warcraft's Auctionator, for example) while preserving local
machine-specific overrides for monitor layouts and UI coordinates.

## Process & Window Lifecycle (Single-Process Tray Host)

Application Boot Order:

    1. Acquire a single-instance OS lock (named mutex on Windows,
       flock on Linux/macOS) before initializing UI or Syncthing;
       exit immediately if another instance is active.
    2. Start the background supervisor before
        creating the nsh GUI window so sync/watch loops survive window teardown.
    3. Register the OS system tray icon and intercept window
        close events to hide the window while keeping the process and
        background supervisor alive. As shipped this is
        `closeOnPress={false}` + `onClosePress` hide in `app/App.tsx`
        (verified against NSH 0.10.1), with
        `Application.setQuitMode("explicit")` as the quit backstop.

Linux / Wayland Gotcha: Do not rely on gtk::Application default window-count
lifetime management, which terminates the process when the last window closes;
hold an explicit gio::ApplicationHoldGuard while the tray icon is active.

## SyncThing Sidecar Supervisor

Implemented in TypeScript (`src/syncthing/`), not a Rust core. The
supervisor, client, and `config.xml` parser below are the shipped
behaviour; the Rust-host framing was design intent.

Isolation & Port Discovery:
 - Spawn SyncThing with
    `--no-browser --home=<app_data>/syncthing --gui-address=127.0.0.1:0`.
  - Parse `config.xml` once at startup to read the ephemeral REST port and
    auto-generated <apikey>.
  - Orphan Prevention:
    - Windows: Assign the child handle to a Win32 Job Object with
       `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
       **Not enforced as shipped** — see the Status table. The TS
       supervisor spawns with `detached: true`
       (`CREATE_NEW_PROCESS_GROUP`) and kills the process tree with
       `taskkill /T /F` (falling back to `child.kill()`).
    - Linux/macOS: Spawn in a new process group (process_group(0)) and set
       `PR_SET_PDEATHSIG(SIGKILL)` on Linux so a SIGKILL to the nsh host never
        leaves an orphaned Go daemon holding file locks.
       **Process-group kill is implemented; `PR_SET_PDEATHSIG` is not**
       (see the Status table).
  - State Synchronization: Subscribe to Syncthing's /rest/events long-polling
    stream in Rust; push normalized state updates to the nsh reactive signals
    rather than polling or caching `config.xml`.

   As shipped, the TS supervisor polls `/rest/events` and the
   supervisor engine acts on `FolderCompletion` / `ItemFinished`;
   `config.xml` is never re-read for runtime state.

## Staging Directory & Game Process Watchdog

  - Never Sync Live Game Folders Directly: SyncThing must only watch an internal
    <app_data>/staging/<plugin_id>/ directory.
  - Process Detection (dependency-free `ps` / `tasklist` parsing in
    `src/engine/process-source.ts`):
     - Watch for the plug-in configured executible list.
       e.g. Wow.exe / WowClassic.exe, wine64-preloader / proton child on Linux.
     - On Game Launch: Immediately call Syncthing PATCH /rest/config/folders/<id>
        with {"paused": true} so incoming network updates never mutate staging
        mid-session.
   - On Game Exit: Wait for a 3-second debounce after process termination
     (allowing Battle.net / WoW to flush SavedVariables .lua and .lua.bak
     renames), run the plugin's extract() pipeline into staging, then unpause
     the SyncThing folder.
 - Incoming Sync Hook: When SyncThing emits a FolderCompletion / ItemFinished
   event on a staging folder while the game is not running, acquire a per-plugin
   mutex, create a rolling .bak snapshot of target game files, and execute the
   plugin's inject() pipeline.

## Rust ext/ Modules (nshm) & Capability Sandbox

**As shipped:** the `ext/` crate implements the pure logic below and
is `cargo test`-green standalone, but its NSH binding is a
feature-gated unverified stub — the worker runs the TypeScript
reference implementations in `src/lua/` and `src/core/`. The bullets
below are the design intent for when the binding is verified.

Do not expose raw fs or child_process to QuickJS. Build domain-specific Rust
modules in ext/ enforced against the plugin's manifest:
 - nshm:saves (Path-Jailed I/O):
   - Plugins request logical roots (wow_wtf, staging) and pass relative paths.
     Rust canonicalizes paths and rejects any `..` traversal or symlink escapes
     outside the declared game paths.
     e.g. for WoW, `_retail_/WTF` / `_classic_/WTF` / `_forever_/WTF`
   - All writes use atomic write-to-temp + fs::rename in the same filesystem to
     prevent partial reads.
 - nshm:lua (Rust-Native AST/Table Surgeon):
  - QuickJS enforces strict call-time and memory budgets;
    e.g. parsing 50+ MB Auctionator.lua files in JS will stall or OOM the VM.
  - Implement a streaming/zero-copy Lua SavedVariables parser/serializer in Rust
    (ext/) exposed to TypeScript as table-level primitives:
    - extractKeys(file, topLevelVars[]) -> StagingBlob
    - patchKeys(targetFile, incomingBlob, ignoreKeyPaths[])
 - nshm:machine (Hardware & Display Context):
 - Exposes read-only host fingerprint (machineId hash, active monitor count,
   primary resolution, UI scale) so plugins can conditionally strip or rewrite
   machine-specific Lua keys without raw OS access.

## TypeScript Plugin Architecture (Dual-Runtime Split)

Split plugin code into two execution contexts:
1. Headless Sync Worker (Background QuickJS Isolate): Survives UI window close;
   executes detect(), extract(), resolveConflict(), and inject().
2. Settings UI View (.nshpkg mounted in NshView): Loaded on demand when
   configuring a plugin, granted only nshm:config capabilities.

## World of Warcraft Plugin Implementation Rules

 - Class A — Latest-Wins Binary/Database Files (e.g., Auctionator.lua):
   - WoW overwrites SavedVariables in full on /reload or logout. If Device B
     syncs an older scan while Device A just logged out, standard file-level
     sync creates .sync-conflict files or clobbers newer price history.
   - Rule: Embed a monotonic UTC timestamp (exportedAt) + machineId sidecar
     metadata file in staging (Auctionator.meta.json) or read
     `AUCTIONATOR_POSTING_HISTORY` / scan timestamps via nshm:lua. During
     inject(), compare the incoming timestamp against the local file's
     timestamp; silently drop incoming files older than local, and auto-delete
     SyncThing .sync-conflict-* artifacts after resolving.
- Class B — Machine-Specific UI/Layout Addons
  (e.g., ElvUI, Bartender4, VuhDo, Config.wtf):
  - Monitor coordinates, gxResolution, uiScale, and window anchor points break
    when syncing between devices with different monitor layouts (e.g., dual 4K
    165Hz desktop vs. laptop/Steam Deck).
  - Rule: Declare a machineIgnorePaths list in the WoW plugin config (e.g.,
    ElvDB.profiles.*.movers, Config.wtf SET gx* directives). During inject(),
    nshm:lua merges synced addon profiles into the local file while preserving
    the local machine's existing values for all ignored key paths (or falling
    back to a `machineOverrides[machineId]` map stored locally outside SyncThing).

## Trust & Signing Policy (.nshpkg)

 - **Deferred.** The first-party WoW plugin is **not** signed in 0.1.0:
   there is no Ed25519 maintainer key yet, and no `.nshpkg` is built
   by the release pipeline. The design intent — bundle the plugin
   signed with an offline Ed25519 root key so it loads with
   `nshm:saves`, `nshm:lua`, and `nshm:machine` capabilities — is
   recorded here, not shipped. Release artifacts are unsigned Windows,
   Linux, and macOS NSH native packages (see the Status table). Apple
   Developer ID signing and notarisation are likewise deferred —
   `build-macos` passes no `--sign` and holds no Apple credentials, so
   the `.app` carries no Hardened Runtime or timestamp and Gatekeeper
   warns on other Macs; the Mac App Store `.pkg` is not built.
 - For community/local plugins, require an explicit user consent prompt
    displaying the manifest's requested nshm capabilities and target paths before
     registering the headless worker isolate.
  - The codebase must remain SyncThing-compatible MPL-2.0 licensed.
