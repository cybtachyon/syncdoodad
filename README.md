# Sync Doodad

Sync Doodad is a fast, native app that makes it easy to sync save games
between your devices — World of Warcraft first — through
[Syncthing](https://github.com/syncthing/syncthing).

It never syncs a live game folder. Add-ons and game settings are copied
out of the game into an internal staging directory after the game exits,
Syncthing syncs only that staging directory, and data is injected back
into the game only while the game is stopped. See
[docs/architecture.md](docs/architecture.md) for the design and its
current status, and [docs/wow-plugin.md](docs/wow-plugin.md) for how the
WoW plugin works.

## Status (0.1.0)

Implemented and tested:

- **World of Warcraft plugin** — every installed flavor and every
  installed add-on (discovered from `Interface/AddOns/*/*.toc`, never a
  hard-coded list), including Auctionator. Class A latest-wins
  databases, Class B machine-specific UI/layout merging, and plain
  file sync, all through staging with `.meta.json` sidecars.
- **Headless CLI / worker** — `doctor`, `detect`, `extract`, `inject`,
  `sync-once`, and `watch` (the watchdog/supervisor loop), runnable
  today without the GUI.
- **NSH desktop host (0.10.1)** — tray/status window listing plugins
  and Syncthing status, plus an on-demand WoW settings view. Closing
  the window hides it; quitting happens only from the tray menu or the
  Quit button.
- **Syncthing sidecar** — spawned on an ephemeral loopback port,
  driven over the REST API (`/rest/events`), with pause-on-launch /
  unpause-after-extract and orphan-safe shutdown.
- **Release pipeline** — unsigned Windows NSH native zip + Inno Setup 6
  installer (x64 and arm64) with `SHA256SUMS`; see
  [Releasing](#releasing).

Not shipped in 0.1.0 (roadmap, not features):

- Other games, including Dark Souls I–III.
- Cloud sync links (Google Drive, OneDrive, ProtonDrive).
- Heroic Games Launcher integration.
- Ed25519 `.nshpkg` signing — 0.1.0 releases are unsigned.
- Syncthing bundling — off by default; the release requires Syncthing
  on `PATH`. Bundling was only an option of the dropped headless
  archive (`scripts/build-release.ts --bundle-syncthing` /
  `BUNDLE_SYNTCHING=1`, which downloads the pinned Syncthing release
  and verifies its SHA-256 before extracting); no release uses it and
  no release artifact bundles Syncthing.
- A live Rust `nshm:*` host binding — the Rust modules in `ext/` are
  implemented and tested as a standalone crate, but the
  feature-gated NSH binding is still an unverified stub. The shipped
  worker uses the TypeScript reference implementations.

## Quick Start (from source)

Requires Node.js ≥ 22 and pnpm 12.30.1 (see `mise.toml`). Use pnpm
only — there is no other lockfile.

```powershell
pnpm install
pnpm run tsx -- scripts/cli.ts --help
```

List the commands and flags. Then check your environment:

```powershell
pnpm run tsx -- scripts/cli.ts doctor
```

`doctor` prints the Node version, whether Syncthing was found on
`PATH`, the app-data and staging paths, your `machineId`, and the WoW
flavors/add-ons it discovered. Exit codes: `0` when at least one WoW
flavor is found, `2` when none is found (the report is still
printed), `1` for usage errors, `3` for sync errors. On a machine
without a WoW install (or without Syncthing on `PATH`) `doctor`
exits `2` with a warning — that is expected, not a crash. Point it
at an install explicitly:

```powershell
pnpm run tsx -- scripts/cli.ts doctor --wow-dir "C:\Program Files\World of Warcraft" --app-data "$env:APPDATA\SyncDoodad"
```

Other commands:

```powershell
# Print discovered installs and add-ons as JSON
pnpm run tsx -- scripts/cli.ts detect --wow-dir <path>

# Game -> staging (run after the game exits)
pnpm run tsx -- scripts/cli.ts extract --wow-dir <path> --app-data <path>

# Staging -> game, rolling .bak snapshots first (game must be stopped)
pnpm run tsx -- scripts/cli.ts inject --wow-dir <path> --app-data <path>

# One-shot extract -> (optional --local-sync peer copy) -> inject.
# Offline/testing path; the real path is Syncthing.
pnpm run tsx -- scripts/cli.ts sync-once --wow-dir <path>

# Watchdog/supervisor loop: pause the Syncthing folder while WoW runs,
# extract after the 3-second exit debounce. Ctrl+C to stop.
# Without Syncthing on PATH this warns and runs local-staging only.
pnpm run tsx -- scripts/cli.ts watch --wow-dir <path> --app-data <path>
```

Global flags: `--config <path>` (JSON: `wowDir`, `appData`,
`syncthingPath`, `debounceMs`, `settings`), `--wow-dir`, `--app-data`,
`--syncthing-path`, `--json`, `--verbose`.

## Using a release

Releases are Windows-only NSH native artifacts (see
[What is in a release](#what-is-in-a-release) and
[Releasing](#releasing)); there is no JS-bundle archive to extract:

- `syncdoodad-<version>-windows-<arch>.zip` — the native app:
  `Sync Doodad.exe` beside its `nsh/` bundle (`bundle.nshc`,
  `app.json`). Unzip and run `Sync Doodad.exe`.
- `syncdoodad-<version>-windows-<arch>-setup.exe` — the Inno Setup 6
  installer (per-user, no admin rights). Run it to install.
- `SHA256SUMS` — published alongside the zip/installer in the GitHub
  Release. Verify with `sha256sum -c SHA256SUMS` (or `Get-FileHash`
  on Windows) before installing.

Releases require Syncthing on `PATH`; it is not bundled. The
headless scripts (`scripts/compile.ts` → `dist/syncdoodad.mjs`, and
`scripts/build-release.ts`) are local-only development tools for the
Quick Start above, not release artifacts.

## What is in a release

- Windows only: `syncdoodad-<version>-windows-x64.zip` and
  `syncdoodad-<version>-windows-x64-setup.exe` (from `windows-latest`),
  plus the same pair for `arm64` (from `windows-11-arm`), and one merged
  `SHA256SUMS`. The zip contains the native `Sync Doodad.exe` beside its
  `nsh/` bundle; the `-setup.exe` is the Inno Setup 6 installer.
- Built by `scripts/generate.ts` → `scripts/package-windows.ts`
  (`nsh package --target windows`) and published by
  `.github/workflows/release.yml` on a `v*` tag (or by manual
  `workflow_dispatch` for an existing tag). The headless JS-bundle
  archives (`scripts/compile.ts` → `scripts/build-release.ts`) are no
  longer built by the release workflow, and Linux/macOS binary
  packaging is deferred — there are no Linux/macOS artifacts yet. All
  artifacts are **unsigned**; `.nshpkg` signing is deferred until a
  maintainer key exists. Releases require Syncthing on `PATH`; it is
  not bundled.

## Releasing

Releases are Windows-only and unsigned. The version is combinatorial:
major and minor come from `package.json`, and the patch is automatic.
Only a maintainer pushes a release tag.

### Prerequisites

- Windows, with `pnpm install` done.
- NSH 0.10.1 (pinned in `mise.toml`; CI installs it via
  `native-shell/setup-nsh@v1`).
- Inno Setup 6, pinned to 6.7.3:

  ```powershell
  winget install --exact --id JRSoftware.InnoSetup --version 6.7.3
  ```

- A Windows runner for the dry run below; in CI the build jobs run on
  `windows-latest` (x64) and `windows-11-arm` (arm64).

### How versioning works

Bump **major/minor only** in `package.json` (and `nsh.json`
`version`/`build` if they diverge). `scripts/generate.ts` copies the
`package.json` version into `dist/release.json`, and
`scripts/package-windows.ts` derives the rest:

- **patch** = `git rev-list --count HEAD` (the commit count) — never
  hand-edit a patch number.
- Effective `--app-version` = `<major>.<minor>.<commitCount>`.
- `--build` = `((major * 100) + minor) * 10000 + patch`; the patch must
  stay below 10000.

Example: `package.json` `0.2.0` at commit count 42 → release `0.2.42`.

### Local dry run

```powershell
pnpm run tsx -- scripts/generate.ts
pnpm run tsx -- scripts/package-windows.ts --arch x64
```

This writes `release/syncdoodad-<version>-windows-x64.zip`,
`release/syncdoodad-<version>-windows-x64-setup.exe`, and
`release/SHA256SUMS`. Verify the checksums from inside `release/`
(`sha256sum -c SHA256SUMS`, or compare with `Get-FileHash` on
Windows) before publishing.

### Publishing

1. Commit and push `main`.
2. Compute the commit count first, then create an annotated tag named
   exactly `v<major>.<minor>.<commitCount>` — the tag name must match
   the combinatorial version:

   ```powershell
   git rev-list --count HEAD
   git tag -a v0.2.42 -m "Release 0.2.42"
   git push origin v0.2.42
   ```

   (Example only: use the actual major/minor and the count from step 2.)

   Pushing a `v*` tag triggers `.github/workflows/release.yml`. As an
   alternative, run the workflow manually (`workflow_dispatch`) and
   enter an existing tag — the tag must already exist.

What the workflow publishes: a `verify` job (`scripts/verify.ts
--strict`), then per-arch Windows builds (`scripts/generate.ts`, Inno
Setup 6 pinned in `.github/workflows/release.yml`,
`scripts/package-windows.ts --arch x64|arm64`), then a
`publish` job only that verifies and merges every `SHA256SUMS` and
creates the GitHub Release with the Windows x64 and arm64 zips and
`-setup.exe` installers plus the merged `SHA256SUMS`. Artifacts are
unsigned (no `.nshpkg`, no signing); Linux/macOS binary packaging is
deferred, so no Linux/macOS artifacts are published.

## Development

```powershell
pnpm install --frozen-lockfile
pnpm run check      # tsc --noEmit
pnpm test           # node:test via tsx (fixture WoW trees, stub Syncthing)
pnpm run lint       # eslint .
prek run --all-files
cargo test --manifest-path ext/Cargo.toml   # Rust ext/ crate, offline-safe
nsh test                                      # NSH host tests (needs nsh 0.10.1)
nsh test plugins/wow/settings.test.tsx        # plugin settings view tests
```

See [docs/testing.md](docs/testing.md) for how the test layers map
together and the manual two-machine checklist, and `AGENTS.md` for
project conventions. [CHANGELOG.md](CHANGELOG.md) records what
shipped in each release.
