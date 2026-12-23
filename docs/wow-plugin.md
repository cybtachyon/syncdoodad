# World of Warcraft plugin

The first-party plugin (`plugins/wow/`, id `wow`, folder id `wow`)
syncs World of Warcraft SavedVariables and `Config.wtf` between
devices — through an internal staging directory only. Live game
folders are never Syncthing folders.

Plugin capabilities (manifest `plugins/wow/manifest.ts`):
`nshm:saves`, `nshm:lua`, `nshm:machine`. As shipped, the worker
implements those contracts in TypeScript; the Rust `ext/` mirror is
not yet live-bound (see the Status table in
[architecture.md](architecture.md)).

## Flavors

`discoverInstalls()` enumerates, under a WoW install root, each
manifest flavor directory that contains a `WTF/` subdirectory, in
manifest order:

| Flavor | Directory |
| --- | --- |
| Retail | `_retail_` |
| Classic | `_classic_` |
| Forever | `_forever_` |
| PTR | `_ptr_` |
| Classic PTR | `_classic_ptr_` |
| Classic Era | `_classic_era_` |

Watched executables: `Wow.exe`, `WowClassic.exe`, `WowTweaked.exe`,
`wine64-preloader`, `proton`. Settings may restrict sync to a list of
flavors (`enabledFlavors`); the default is `"all"`.

## Add-on discovery

Add-ons are discovered from what is actually installed, never from a
hard-coded list:

- `enumerateAddons(flavorDir)` scans `Interface/AddOns/<dir>/*.toc`
  (first `.toc`, sorted) and parses `## Title`, `## Interface`,
  `## SavedVariables`, `## SavedVariablesPerCharacter`,
  `## X-Category`, and `## X-SyncDoodad-Class`. Directories without
  a `.toc` are skipped.
- `findSavedVariables(wtfDir)` walks every `*.lua` under a
  `SavedVariables` directory (`WTF/Account/<account>/...`), including
  per-character files. `Cache/`, `Logs/`, and `Interface/` subtrees
  are pruned — add-on code is never staged.
- A SavedVariables file's owning add-on is matched by basename:
  `Auctionator.lua` → `Auctionator`, `ElvUI-Player1-Realm1.lua` →
  `ElvUI`. Unowned files sync as plain files.
- All plugin file access goes through the jail
  (`plugins/wow/jailed-fs.ts`); logical roots are `wow`, `staging`,
  and `app_data`, with `..`/symlink escapes rejected.

## Staging layout

`extract()` (game → staging, after the game exits) copies each
SavedVariables file — and `WTF/Config.wtf` per flavor, when
`includeConfigWtf` is set — to:

```
<app_data>/staging/wow/<flavor>/<flavor-relative path>
<app_data>/staging/wow/<flavor>/<flavor-relative path>.meta.json
```

Example:

```
staging/wow/_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua
staging/wow/_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua.meta.json
staging/wow/_retail_/WTF/Config.wtf
staging/wow/_retail_/WTF/Config.wtf.meta.json
```

The sidecar (`.meta.json`) records `exportedAt` (ISO-8601 UTC,
monotonic — bumped by 1 ms if the clock has not advanced past the
previous export), `machineId`, `pluginId`, `flavor`,
`sourceRelativePath`, `sha256`, `class`, `topLevelVars`, and
`machineIgnorePaths`. Files that do not parse as SavedVariables or
have no top-level assignments are skipped safely. `extractKeys` is
run for `.toc`-declared variables for metadata only; the staged
transport is always the full file, and merging happens on inject.

After a successful inject, the meta is mirrored to
`<app_data>/wow/local-meta/<flavor>/<sourceRelativePath>.meta.json`
(outside Syncthing) so staleness checks survive staging churn.

## Sync classes

Classification is explicit only — add-on name on the explicit lists,
a `## X-SyncDoodad-Class: A|B` opt-in in the `.toc` (which wins over
the lists), or a settings-level `classOverrides` entry (which wins
over both). No size or content heuristics; a `*DB` top-level variable
alone never makes a file Class A.

### Class A — latest-wins databases

Explicit add-ons: `Auctionator`, `TradeSkillMaster`, `TSM`.
WoW rewrites these files in full on `/reload` or logout, so
file-level sync would clobber newer scan history (e.g. an older
Auctionator scan winning over a fresh one) and leave
`.sync-conflict-*` artifacts.

On inject: the incoming `exportedAt` is compared with the local
meta (falling back to the local file's mtime). If the incoming file
is not newer, it is silently dropped and counted as
`stale-dropped`. Otherwise the file is replaced wholesale
(atomically), then `.sync-conflict-*` siblings in the target
directory are deleted and counted in `conflictsRemoved`.

### Class B — machine-specific UI/layout

Explicit add-ons: `ElvUI`, `Bartender4`, `VuhDo`; plus `Config.wtf`
always. Monitor coordinates, `gx*` resolution, `uiScale`, and
mover/anchor points break across machines.

On inject, `patchKeys` merges the incoming file into the local one
so local values win for `machineIgnorePaths`; everything else takes
the incoming value. If there is no local file, the incoming file is
copied and any stored overrides for this machine are reapplied.

Default `machineIgnorePaths`:

| Add-on | Ignored paths |
| --- | --- |
| ElvUI | `ElvDB.profiles.*.movers`, `ElvDB.profiles.*.anchors`, `ElvDB.profiles.*.resolution`, `ElvDB.profiles.*.uiScale`, `ElvDBMover.*`, `ElvDBMover`, `ElvUIConfig.uiScale` |
| Bartender4 | `BT4DB.*.anchors`, `BT4DB.*.movers`, `BT4DB.*.position` |
| VuhDo | `VuhDoDB.*.anchors`, `VuhDoDB.*.movers`, `VuhDoDB.*.position` |
| `Config.wtf` | `gx*` (`SET gxResolution`, `SET gxMaximize`, …) |

Settings may add per-add-on paths via `machineIgnorePaths` (merged
over the defaults).

Preserved local values are recorded in
`<app_data>/wow/machine-overrides/<machineId>.json` (outside
Syncthing, keyed by `<flavor>:<sourceRelativePath>` then dot-path;
`Config.wtf` values are stored under `__config__`). The inject
report lists them in `preservedPaths`.

### Plain files

Everything else: latest-wins copy on `exportedAt` (meta, else local
mtime), atomically. No merge.

## Settings

Pure model in `plugins/wow/settings.ts`; the NSH view is
`plugins/wow/settings.tsx` (flavor toggles, add-on include/exclude,
Class A/B badges, machine-ignore summaries, `Config.wtf` toggle).

Defaults: `enabledFlavors: "all"`, `includeConfigWtf: true`,
`debounceMs: 3000`, no excluded/included add-ons, no class
overrides. Fields:

- `enabledFlavors` — `"all"` or an explicit flavor list.
- `includeConfigWtf` — stage/inject `WTF/Config.wtf`.
- `debounceMs` — exit debounce passed to the watchdog (default 3000).
- `excludedAddons` — add-on directory names never synced.
- `includedAddons` — when non-empty, only these are synced.
- `classOverrides` — per-add-on `A` / `B` / `file`.
- `machineIgnorePaths` — extra ignore paths per add-on.

A CLI `--config <path>` JSON file may carry `wowDir`, `appData`,
`syncthingPath`, `debounceMs`, and a `settings` object.

## Watch / sync flow

`watch` (or the supervisor) pauses the `wow` Syncthing folder
immediately when a WoW executable appears, waits 3 seconds after
exit for Battle.net/WoW to flush SavedVariables renames (cancelling
if the process reappears), then runs `extract()` and unpauses.
Incoming `FolderCompletion` / `ItemFinished` events for the staging
folder are handled under a per-plugin mutex while the game is
stopped: inject targets are snapshotted first (rolling `.bak` →
`.bak.1` → `.bak.2`, max 3), then `inject()` runs. A plugin failure
is reported via `onError` and never crashes the others.

## CLI

```powershell
pnpm run tsx -- scripts/cli.ts doctor  --wow-dir <path> --app-data <path>
pnpm run tsx -- scripts/cli.ts detect  --wow-dir <path>
pnpm run tsx -- scripts/cli.ts extract --wow-dir <path> --app-data <path>
pnpm run tsx -- scripts/cli.ts inject  --wow-dir <path> --app-data <path>
pnpm run tsx -- scripts/cli.ts sync-once --wow-dir <path> [--peer-wow-dir <path>] [--local-sync <path>]
pnpm run tsx -- scripts/cli.ts watch   --wow-dir <path> --app-data <path>
```

`sync-once --local-sync <path>` copies the staging tree to a peer
directory instead of relying on Syncthing — an offline/testing path
only. Exit codes: `0` ok, `1` usage, `2` not found, `3` sync error.

## Troubleshooting

- **`.sync-conflict-*` files in `WTF/`** — Syncthing's conflict
  artifacts. Class A inject deletes them after a successful replace.
  If they remain, the file was stale-dropped or the inject was
  skipped; check the inject output (`staleDropped`, `skipped`).
- **Incoming file silently not applied** — it was `stale-dropped`:
  its `exportedAt` was not newer than the local meta / file mtime.
  This is by design for Class A databases. Re-extract on the source
  machine after quitting the game; the monotonic `exportedAt` bump
  makes the new export win.
- **Local UI layout keeps reappearing after sync** — expected for
  Class B: movers/anchors/`gx*` are intentionally kept local. They
  are preserved in `<app_data>/wow/machine-overrides/`.
- **Add-on missing on the target** — inject skips files whose
  flavor directory is missing and lists them in `missingTargets`;
  install the add-on on the target and sync again.
- **Files skipped on extract** — unparseable SavedVariables, files
  with no top-level assignments, excluded/disabled add-ons, or
  flavors not enabled. `extract` prints `staged=` / `skipped=`.
- **`doctor` exits 2 / `syncthing: not found`** — no WoW flavor was
  found under the scanned roots (pass `--wow-dir`), or Syncthing is
  not on `PATH`. `watch` still runs local-staging only in that
  case; real sync needs Syncthing.
