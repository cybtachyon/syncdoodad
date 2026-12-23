# TASK-009 — World of Warcraft plugin

## Objective
The first-party WoW plugin: discovers every flavor and every installed
add-on, extracts SavedVariables + `Config.wtf` into staging, and injects
with Class A latest-wins and Class B machine-ignore merging.

## Work (under `plugins/wow/`)
- `manifest.ts` (exported, pure data): plugin id `wow`, display name,
  capabilities `["nshm:saves", "nshm:lua", "nshm:machine"]`, executables
  (`Wow.exe`, `WowClassic.exe`, `WowTweaked.exe`, `wine64-preloader`,
  `proton`), flavors `_retail_`, `_classic_`, `_forever_`, `_ptr_`,
  `_classic_ptr_`, `_classic_era_`, `_ptr_`. Manifest is JSON-serializable
  and validated by a `parseManifest` guard (unknown capabilities rejected).
- `discover.ts`: `discoverInstalls(root)` — enumerate flavor dirs with a
  `WTF/` subdir; `enumerateAddons(flavorDir)` — parse `Interface/AddOns/*/
  *.toc` (`## Title`, `## SavedVariables`, `## SavedVariablesPerCharacter`,
  `## Interface`, `## X-Category`) so the sync set is derived from what is
  ACTUALLY installed, not a hard-coded list; `findSavedVariables(wtfDir)` —
  walk `WTF/Account/*/SavedVariables/**/*.lua` (account-wide and
  per-character files) plus `WTF/Account/*/SavedVariables/*.lua` top level,
  via the TASK-003 path jail rooted at the flavor's `WTF`.
- `classify.ts`: Class A database files — explicit set by add-on/filename:
  `Auctionator` (Auctionator.lua / AuctionatorDB), `TradeSkillMaster`,
  `TSM`, plus any add-on whose `.toc` declares `## X-SyncDoodad-Class: A`
  and any file whose top-level variable matches `*DB` AND is on the
  explicit list (no size/Heuristic guessing). Class B machine-specific:
  `ElvUI` (ElvDB, ElvDBMover, ElvUIConfig), `Bartender4` (BT4DB),
  `VuhDo` (VuhDoDB), `Config.wtf` `gx*` directives, plus `.toc`
  `X-SyncDoodad-Class: B` opt-ins. Everything else: plain file sync with
  latest-wins on file mtime+meta (documented fallback).
- `extract.ts`: for each discovered flavor/account: copy each
  SavedVariables file into `staging/wow/<flavor>/<relative path>.lua` and
  write a sidecar `<file>.meta.json` `{ exportedAt: ISO-8601 UTC monotonic
  check, machineId, pluginId, flavor, sourceRelativePath, sha256,
  class: "A" | "B" | "file", topLevelVars }`. Also stage `WTF/Config.wtf`
  per flavor. For Lua files, extract via `extractKeys` when a var list is
  known from the `.toc`; stage the FULL file bytes as the transport (merge
  happens on inject) — blob used for conflict metadata only. Skip files
  with no SavedVariables content safely; never sync `Interface/AddOns`
  code, `Cache/`, or `Logs/`.
- `inject.ts`: for each staged file + meta: compare `exportedAt` against
  local file's sidecar/meta (if absent, use local file mtime as
  `exportedAt` fallback): if incoming is older → drop silently, count as
  `stale-dropped`. Class A: replace wholesale (atomic), then delete
  `.sync-conflict-*` siblings in the target dir. Class B: `patchKeys`
  with the add-on's `machineIgnorePaths` (ElvDB: `*.movers`, `*.anchors`,
  resolution/uiScale paths; BT4DB/VuhDo anchors; Config.wtf `SET gx*`),
  preserving local machine values; if no local file exists, copy incoming.
  Machine overrides: preserve local ignored-path values in
  `appData/wow/machine-overrides/<machineId>.json` outside Syncthing.
  All writes atomic; caller (TASK-007) snapshots first.
- `settings.ts` (pure model, UI in TASK-010): `WowSettings` —
  enabled flavors, per-add-on include/exclude, Class overrides,
  debounce ms, `includeConfigWtf`; defaults sane; `validateSettings`.
- Tests with a fixture WoW tree built in `tmpdir`: two flavors, accounts,
  add-ons incl. Auctionator (large-ish fake DB with timestamps),
  ElvUI/Bartender4/VuhDo, Config.wtf; round-trip extract→inject on a
  second "device" tree; older incoming dropped; local movers preserved;
  `.sync-conflict-*` removed; missing add-on in target handled.

## Definition of Done
`detect/extract/inject` work end-to-end on fixtures; all tests pass;
manifest declares exactly the three `nshm:*` capabilities; no plugin code
imports raw `node:fs` outside the jailed layer (grep check in tests or
lint rule note). Gates pass. Committed.
