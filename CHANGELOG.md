# Changelog

All notable changes to Sync Doodad are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Native macOS packaging (TASK-003, TASK-006): `scripts/package-macos.ts`
  plus a `build-macos` job in `.github/workflows/release.yml` build a
  universal `Sync Doodad.app` (`nsh package --target macos --arch universal`
  on `macos-latest`), validate its `Info.plist` and bundle contents,
  and archive it with `ditto` as
  `syncdoodad-<version>-macos-universal.zip`. The build is unsigned —
  no `--sign`, no Apple credentials, so Gatekeeper warns on first
  launch; Developer ID signing and notarisation are deferred. The
  app runs as a menu-bar (accessory) app (`macos.activationPolicy` in
  `nsh.json`), with no Dock icon.
- App icon (TASK-001): `assets/icon.png` (1024×1024), wired through
  `nsh.json` `"icon"`, so macOS ships `AppIcon.icns`, Linux ships
  `<id>.png`, and Windows embeds the icon in the executable.
- `.idea/*.xml` (TASK-002): gitignored the pre-existing untracked
  IntelliJ settings files (`jsLibraryMappings.xml`, `jsonSchemas.xml`).

## [0.1.0] - 2026-12-22

First release. World of Warcraft only, staging-only via Syncthing,
unsigned. Release artifacts are single-file JS-bundle
`syncdoodad-0.1.0-<os>-<arch>.zip` (Windows) / `.tar.gz` (Linux,
macOS) archives with `SHA256SUMS`; no `.nshpkg` or desktop
installer is built.

### Added

- World of Warcraft plugin (TASK-009): flavor discovery
  (`_retail_`, `_classic_`, `_forever_`, `_ptr_`, `_classic_ptr_`,
  `_classic_era_`), add-on discovery from installed
  `Interface/AddOns/*/*.toc` files, `extract()`/`inject()` through
  `<app_data>/staging/wow/` with `.meta.json` sidecars
  (monotonic `exportedAt` + `machineId`), Class A latest-wins
  databases (Auctionator, TradeSkillMaster/TSM, `X-SyncDoodad-Class: A`
  opt-in) with `.sync-conflict-*` cleanup, Class B machine-specific
  merging (ElvUI, Bartender4, VuhDo, `Config.wtf` `gx*`) with
  `machine-overrides`, and plain-file latest-wins fallback.
- NSH host shell + WoW settings view (TASK-010, NSH 0.10.1):
  `nsh.json`, tray/status window (`app/App.tsx`) — window close
  hides, quit only via tray/Quit button — and an on-demand settings
  view with flavor toggles, add-on include/exclude, Class A/B
  badges, and machine-ignore summaries. Headless `nsh test`
  coverage: 3 app tests + 4 settings tests.
- CLI + headless worker (TASK-011): `doctor`, `detect`, `extract`,
  `inject`, `sync-once`, `watch` via `scripts/cli.ts`
  (`pnpm run tsx -- scripts/cli.ts …`), with `--config` / `--json`
  support and exit codes 0/1/2/3. `watch` runs the watchdog /
  supervisor loop under a single-instance lock and falls back to
  local-staging-only when Syncthing is not on `PATH`.
- Game watchdog + supervisor engine (TASK-007): pause Syncthing
  folder on game launch, 3-second exit debounce before `extract()`,
  per-plugin mutex on inject, rolling `.bak` snapshots (max 3),
  failure isolation via `onError`.
- Syncthing sidecar supervisor + REST client (TASK-006):
  isolated child on `127.0.0.1:0` (`--home=<app_data>/syncthing`),
  `config.xml` parsed once at startup, runtime state from
  `/rest/events`, pause/unpause via
  `PATCH /rest/config/folders/<id>`, process-group / `taskkill`
  orphan prevention.
- Lua SavedVariables surgeon, TypeScript reference (TASK-004):
  lexer/parser/serializer, `extractKeys` / `patchKeys` table
  surgery, and a `Config.wtf` parser.
- Rust `ext/` modules (TASK-005): std-only, offline-safe
  `nshm:saves` (path-jailed I/O, atomic writes), `nshm:lua`
  (SavedVariables surgeon mirroring the TS reference against shared
  golden fixtures), and `nshm:machine` (fingerprint). `cargo test`
  passes; the NSH binding is a feature-gated, unverified stub and
  the shipped worker uses the TypeScript implementations.
- Core primitives (TASK-003): atomic write-to-temp + rename,
  single-instance lock, machine fingerprint, path jail, error
  types, and injectable clocks.
- Release pipeline scripts (TASK-012): `scripts/generate.ts`
  (release.json + RELEASE-NOTES from CHANGELOG), `scripts/compile.ts`
  (tsc + esbuild single-file worker bundle), `scripts/build-release.ts`
  (zip/tar.gz + SHA256SUMS, opt-in checksum-verified Syncthing
  bundling, pinned default `v1.28.0`), `scripts/verify.ts`
  (preflight), and `scripts/syncthing-fetch.ts`
  (checksum-before-extract download).
- GitHub Actions CI and release workflows (TASK-013):
  `.github/workflows/ci.yml` (windows/ubuntu/macos matrix:
  frozen-lockfile install, `check`, `test`, `cargo test`,
  unguarded `nsh test`, `lint`, `prek run --all-files`) and
  `.github/workflows/release.yml` (`verify --strict` →
  per-OS build → publish, `SHA256SUMS`-verified).
- Documentation (TASK-014): this changelog, `docs/wow-plugin.md`,
  `docs/testing.md`, and an architecture status table matching
  what shipped.
- TypeScript project scaffold (TASK-001): strict `tsconfig`, ESLint
  flat config, `node:test` smoke test, and pnpm lockfile.
- prek lint hooks (TASK-002): standard whitespace/YAML/TOML/JSON
  checks plus local `eslint --fix`, `tsc --noEmit`, and `cargo fmt` /
  `clippy` hooks.
- `LICENSE`: full text of the Mozilla Public License 2.0 (TASK-002).

### Changed

- `AGENTS.md` rewritten with project architecture, runtime, and
  workflow guidance (TASK-002); updated in TASK-014 to record
  NSH 0.10.1 / CI / release status as shipped.

### Deferred (not in 0.1.0)

- Other games, including Dark Souls I–III.
- Cloud sync links: Google Drive, OneDrive, ProtonDrive.
- Heroic Games Launcher integration.
- Ed25519 `.nshpkg` signing (0.1.0 releases are unsigned).
- Syncthing bundling by default — opt-in only
  (`BUNDLE_SYNTCHING=1`); the default release requires Syncthing
  on `PATH`.
- Live Rust `nshm:*` host binding (`ext/` `nsh` feature remains a
  feature-gated unverified stub) and the Windows Job Object
  enforcement that depends on a Rust host.
