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
  installer (x64 and arm64), plus six Linux formats (tar.gz, AppImage,
  Flatpak, deb, RPM, Arch) for x86_64 and aarch64, with a merged
  `SHA256SUMS`; see [Releasing](#releasing).

Not shipped in 0.1.0 (roadmap, not features):

- Other games, including Dark Souls I–III.
- Cloud sync links (Google Drive, OneDrive, ProtonDrive).
- Heroic Games Launcher integration.
- macOS binary packaging — deferred; there are no macOS artifacts yet.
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

Releases are NSH native artifacts for Windows and Linux; macOS is
deferred (see
[What is in a release](#what-is-in-a-release) and
[Releasing](#releasing)). There is no JS-bundle archive to extract.
Every release requires Syncthing on `PATH`; it is not bundled.

### Windows

- `syncdoodad-<version>-windows-<arch>.zip` — the native app:
  `Sync Doodad.exe` beside its `nsh/` bundle (`bundle.nshc`,
  `app.json`). Unzip and run `Sync Doodad.exe`.
- `syncdoodad-<version>-windows-<arch>-setup.exe` — the Inno Setup 6
  installer (per-user, no admin rights). Run it to install.
- `SHA256SUMS` — published alongside the zip/installer in the GitHub
  Release. Verify with `sha256sum -c SHA256SUMS` (or `Get-FileHash`
  on Windows) before installing.

### Linux

Pick the build for your processor: `x86_64` or `aarch64`. All six
formats require Syncthing on `PATH`.

The tar.gz and AppImage need GTK 4 (4.14 or later), Pango, and
WebKitGTK 6.0 at runtime. The deb and RPM declare those dependencies
and the package manager installs them; the Flatpak brings its own
GNOME runtime; the Arch package's `.PKGINFO` declares `gtk4` and
`webkitgtk-6.0`.

| Distribution | Runtime install |
| --- | --- |
| Debian, Ubuntu | `sudo apt install libgtk-4-1 libwebkitgtk-6.0-4` |
| Fedora | `sudo dnf install gtk4 webkitgtk6.0` |
| Arch | `sudo pacman -S gtk4 webkitgtk-6.0` |

- `syncdoodad-<version>-linux-<arch>.tar.gz` — standalone archive:
  extract it, put the executable on `PATH`, and copy the desktop entry
  where desktops find it:

  ```bash
  mkdir -p ~/.local/opt ~/.local/bin ~/.local/share/applications ~/.local/share/icons/hicolor/256x256/apps
  tar -xzf syncdoodad-<version>-linux-<arch>.tar.gz -C ~/.local/opt
  ln -sf ~/.local/opt/"Sync Doodad"/"Sync Doodad" ~/.local/bin/"Sync Doodad"
  cp ~/.local/opt/"Sync Doodad"/com.cybtachyon.syncdoodad.desktop ~/.local/share/applications/
  # Only if the archive contains com.cybtachyon.syncdoodad.png — nsh.json
  # currently sets no icon, so a build may not include one:
  # cp ~/.local/opt/"Sync Doodad"/com.cybtachyon.syncdoodad.png ~/.local/share/icons/hicolor/256x256/apps/
  ```

  Make sure `~/.local/bin` is on your `PATH`. The executable finds its
  `nsh/` directory through the link.
- `syncdoodad-<version>-linux-<arch>.AppImage`:

  ```bash
  chmod +x syncdoodad-<version>-linux-<arch>.AppImage
  ./syncdoodad-<version>-linux-<arch>.AppImage
  ```

  Set `APPIMAGE_EXTRACT_AND_RUN=1` when FUSE is unavailable.
- `syncdoodad-<version>-linux-<arch>.flatpak`:

  ```bash
  flatpak install --user ./syncdoodad-<version>-linux-<arch>.flatpak
  flatpak run com.cybtachyon.syncdoodad
  ```
- `syncdoodad_<version>_<amd64|arm64>.deb` (Debian/Ubuntu; `amd64` is
  the x86_64 build, `arm64` the aarch64 build):

  ```bash
  sudo apt install ./syncdoodad_<version>_<amd64|arm64>.deb
  ```
- `syncdoodad-<version>-1.<arch>.rpm` (Fedora/openSUSE):

  ```bash
  sudo dnf install ./syncdoodad-<version>-1.<arch>.rpm
  ```
- `syncdoodad-<version>-1-<arch>.pkg.tar.zst` (Arch):

  ```bash
  sudo pacman -U ./syncdoodad-<version>-1-<arch>.pkg.tar.zst
  ```

Verify `SHA256SUMS` from the directory containing the downloaded
files (`sha256sum -c SHA256SUMS`) before installing.

The headless scripts (`scripts/compile.ts` → `dist/syncdoodad.mjs`, and
`scripts/build-release.ts`) are local-only development tools for the
Quick Start above, not release artifacts.

## What is in a release

- Windows: `syncdoodad-<version>-windows-x64.zip` and
  `syncdoodad-<version>-windows-x64-setup.exe` (from `windows-latest`),
  plus the same pair for `arm64` (from `windows-11-arm`). The zip
  contains the native `Sync Doodad.exe` beside its `nsh/` bundle; the
  `-setup.exe` is the Inno Setup 6 installer.
- Linux, six formats per arch — `x86_64` (from `ubuntu-24.04`) and
  `aarch64` (from `ubuntu-24.04-arm`):
  `syncdoodad-<version>-linux-<arch>.tar.gz`,
  `syncdoodad-<version>-linux-<arch>.AppImage`, and
  `syncdoodad-<version>-linux-<arch>.flatpak`, plus the native-named
  `syncdoodad_<version>_<amd64|arm64>.deb`,
  `syncdoodad-<version>-1.<arch>.rpm`, and
  `syncdoodad-<version>-1-<arch>.pkg.tar.zst`.
- One merged `SHA256SUMS` covering every artifact.
- Built by `scripts/generate.ts` → `scripts/package-windows.ts`
  (`nsh package --target windows`) and `scripts/package-linux.ts`
  (`nsh package --target linux`), and published by
  `.github/workflows/release.yml` on a `v*` tag (or by manual
  `workflow_dispatch` for an existing tag). The headless JS-bundle
  archives (`scripts/compile.ts` → `scripts/build-release.ts`) are no
  longer built by the release workflow. All artifacts are
  **unsigned**; `.nshpkg` signing is deferred until a maintainer key
  exists. macOS binary packaging is deferred — there are no macOS
  artifacts yet. Releases require Syncthing on `PATH`; it is not
  bundled.

## Releasing

Releases are Windows and Linux, and unsigned. macOS binary packaging
is deferred. The version is combinatorial: major and minor come from
`package.json`, and the patch is automatic. Only a maintainer pushes
a release tag.

### Prerequisites

#### Windows

- Windows, with `pnpm install` done.
- NSH 0.10.1 (pinned in `mise.toml`; CI installs it via
  `native-shell/setup-nsh@v1`).
- Inno Setup 6, pinned to 6.7.3:

  ```powershell
  winget install --exact --id JRSoftware.InnoSetup --version 6.7.3
  ```

- A Windows runner for the dry run below; in CI the build jobs run on
  `windows-latest` (x64) and `windows-11-arm` (arm64).

#### Linux

Linux packaging must run on Linux — WSL2 (Ubuntu 24.04) or a native
Linux machine/container. `package-linux.ts` refuses other platforms,
and `nsh package` builds for the host processor and glibc, so package
on Ubuntu 24.04 (the recommended base), not a newer distribution.

- Node ≥ 22 and pnpm 12.30.1 (via `mise`; `mise.toml` pins Node
  26.15.1), NSH 0.10.1, and git, with `pnpm install` done.
- GTK/WebKit build dependencies:

  ```bash
  sudo apt-get update
  sudo apt-get install -y libgtk-4-dev libwebkitgtk-6.0-dev clang pkg-config zstd
  ```

- `appimagetool` 1.9.1 (the version CI pins) on `PATH`, or via
  `NSH_APPIMAGETOOL`, with `APPIMAGE_EXTRACT_AND_RUN=1` where FUSE is
  unavailable.
- `flatpak` and `flatpak-builder`, plus the Flathub remote, for a real
  `.flatpak` bundle:

  ```bash
  sudo apt-get install -y flatpak flatpak-builder
  flatpak remote-add --user --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo
  ```

  Without `flatpak-builder` the run fails naming it — there is no
  manifest-only fallback.

### How versioning works

Bump **major/minor only** in `package.json` (and `nsh.json`
`version`/`build` if they diverge). `scripts/generate.ts` copies the
`package.json` version into `dist/release.json`, and
`scripts/package-windows.ts` / `scripts/package-linux.ts` derive the
rest:

- **patch** = `git rev-list --count HEAD` (the commit count) — never
  hand-edit a patch number.
- Effective `--app-version` = `<major>.<minor>.<commitCount>`.
- `--build` = `((major * 100) + minor) * 10000 + patch`; the patch must
  stay below 10000.

Example: `package.json` `0.2.0` at commit count 42 → release `0.2.42`.

### Local dry run

#### Windows

```powershell
pnpm run tsx -- scripts/generate.ts
pnpm run tsx -- scripts/package-windows.ts --arch x64
```

This writes `release/syncdoodad-<version>-windows-x64.zip`,
`release/syncdoodad-<version>-windows-x64-setup.exe`, and
`release/SHA256SUMS`. Verify the checksums from inside `release/`
(`sha256sum -c SHA256SUMS`, or compare with `Get-FileHash` on
Windows) before publishing.

#### Linux

```bash
pnpm run tsx -- scripts/generate.ts
pnpm run tsx -- scripts/package-linux.ts --arch x86_64
```

Use `--arch aarch64` on an ARM host; when `--arch` is omitted the
script defaults from the host processor. `--formats` (comma-separated
`tar.gz,appimage,flatpak,deb,rpm,arch`) builds a subset instead of
all six. This writes to `release/`:

| Format | File |
| --- | --- |
| tar.gz | `syncdoodad-<version>-linux-<arch>.tar.gz` |
| AppImage | `syncdoodad-<version>-linux-<arch>.AppImage` |
| Flatpak | `syncdoodad-<version>-linux-<arch>.flatpak` |
| deb | `syncdoodad_<version>_<amd64\|arm64>.deb` |
| RPM | `syncdoodad-<version>-1.<arch>.rpm` |
| Arch | `syncdoodad-<version>-1-<arch>.pkg.tar.zst` |
| Checksums | `SHA256SUMS` |

`<arch>` is `x86_64` or `aarch64` — except the deb row, which uses
the native `amd64` / `arm64` tokens. Validate from inside `release/`:

```bash
sha256sum -c SHA256SUMS
file *
tar -tzf syncdoodad-<version>-linux-<arch>.tar.gz
dpkg-deb -I syncdoodad_<version>_<amd64|arm64>.deb
rpm -qip syncdoodad-<version>-1.<arch>.rpm
tar --zstd -tf syncdoodad-<version>-1-<arch>.pkg.tar.zst | grep -qx '.PKGINFO'
flatpak install --user --from-type=file --from syncdoodad-<version>-linux-<arch>.flatpak
flatpak run com.cybtachyon.syncdoodad
chmod +x syncdoodad-<version>-linux-<arch>.AppImage
./syncdoodad-<version>-linux-<arch>.AppImage --appimage-version
```

The `rpm` checks need the `rpm` package installed. A GUI launch needs
a desktop session: on a headless WSL2/CI host, validate structure and
checksums only (the AppImage `--appimage-version` check above instead
of launching it) and say so.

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
`scripts/package-windows.ts --arch x64|arm64`) and per-arch Linux
builds (`scripts/generate.ts`, `appimagetool` pinned to 1.9.1,
`scripts/package-linux.ts --arch x86_64|aarch64` on `ubuntu-24.04` /
`ubuntu-24.04-arm`), then a
`publish` job only that verifies and merges every `SHA256SUMS` and
creates the GitHub Release with the Windows x64 and arm64 zips and
`-setup.exe` installers, the Linux six formats for x86_64 and
aarch64, and the merged `SHA256SUMS`. Artifacts are unsigned (no
`.nshpkg`, no signing); macOS binary packaging is deferred, so no
macOS artifacts are published.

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
