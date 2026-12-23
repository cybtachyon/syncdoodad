Sync Doodad is a single-process Native Shell (nsh) desktop app that minimizes to
the system tray and keeps a background tokio supervisor running independently of
the UI window lifecycle, cross-platform on Windows, Linux, and MacOS.

It uses OS hold guards and Job Objects/process groups to manage an isolated
SyncThing sidecar on an ephemeral local port. Rather than syncing live game
directories directly, a Rust process watchdog pauses SyncThing folders while
games are running and coordinates atomic, snapshot-backed extract() and inject()
pipelines through an internal staging directory after game exit.

Plugins are split between headless background QuickJS worker isolates and
on-demand .nshpkg settings views, interacting with the host strictly through
capability-sandboxed Rust ext/ modules (nshm:saves, nshm:lua, and nshm:machine)
that handle heavy game settings file AST merging in Rust—enforcing
timestamp-based latest-wins rules for databases (like World of Warcraft's
Auctionator, for example) while preserving local machine-specific overrides for
monitor layouts and UI coordinates.

## Process & Window Lifecycle (Single-Process Tray Host)

Application Boot Order:

    1. Acquire a single-instance OS lock (named mutex on Windows,
       flock on Linux/macOS) before initializing UI or Syncthing;
       exit immediately if another instance is active.
    2. Spawn the background tokio runtime and core supervisor actor before
       creating the nsh GUI window so sync/watch loops survive window teardown.
    3. Register the OS system tray icon (tray-icon crate) and intercept window
       close events (CloseRequested) to hide/destroy the GTK 4 / Win32 / AppKit
       window while keeping the process and tokio runtime alive.

Linux / Wayland Gotcha: Do not rely on gtk::Application default window-count
lifetime management, which terminates the process when the last window closes;
hold an explicit gio::ApplicationHoldGuard while the tray icon is active.

## SyncThing Sidecar Supervisor (Rust Core)

Isolation & Port Discovery:
 - Spawn SyncThing with
   `--no-browser --home=<app_data>/syncthing --gui-address=127.0.0.1:0`.
 - Parse `config.xml` (or stdout) on startup to read the ephemeral REST port and
   auto-generated <apikey>.
 - Orphan Prevention:
   - Windows: Assign the child handle to a Win32 Job Object with
     `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
   - Linux/macOS: Spawn in a new process group (process_group(0)) and set
     `PR_SET_PDEATHSIG(SIGKILL)` on Linux so a SIGKILL to the nsh host never
     leaves an orphaned Go daemon holding file locks.
 - State Synchronization: Subscribe to Syncthing's /rest/events long-polling
   stream in Rust; push normalized state updates to the nsh reactive signals
   rather than polling or caching `config.xml`.

## Staging Directory & Game Process Watchdog

 - Never Sync Live Game Folders Directly: SyncThing must only watch an internal
   <app_data>/staging/<plugin_id>/ directory.
 - Process Detection (sysinfo):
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

 - Bundle the first-party WoW plugin signed with your offline Ed25519 root key
   so it loads silently with nshm:saves, nshm:lua, and nshm:machine capabilities.
 - For community/local plugins, require an explicit user consent prompt
   displaying the manifest's requested nshm capabilities and target paths before
   registering the headless worker isolate.
 - The codebase must remain SyncThing-compatible MPL-2.0 licensed.
