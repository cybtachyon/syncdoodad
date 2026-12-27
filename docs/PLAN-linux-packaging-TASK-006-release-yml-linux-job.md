# TASK-006 — Linux build job in `.github/workflows/release.yml` + publish generalisation

## Objective
Release CI builds every Linux format on Ubuntu 24.04 runners (glibc
base per docs) and the publish job releases Windows + Linux artifacts
together.

## Context
Current `release.yml`: `verify` → `build` (windows-latest x64,
windows-11-arm arm64) → `publish` (copies only `*.zip`/`*.exe`,
release `files:` lists only zips/exes). Pins: `PNPM_VERSION`,
`NODE_VERSION`, `NSH_VERSION` 0.10.1 in `env:`; Inno Setup pin on the
Windows job only. Preserve all of that.

## Work
- Add a `build-linux` job (parallel to `build`, both `needs: verify`):
  matrix per Q1: `ubuntu-24.04`/`x86_64` and, if Q1 says both,
  `ubuntu-24.04-arm`/`aarch64`. Steps:
  1. checkout full history/tags at `inputs.tag || github.ref`
     (version derivation needs it, as in the Windows job).
  2. pnpm + Node (same pins), `native-shell/setup-nsh@v1` 0.10.1,
     `pnpm install --frozen-lockfile`.
  3. Install Linux build deps:
     `sudo apt-get update && sudo apt-get install -y libgtk-4-dev
     libwebkitgtk-6.0-dev clang pkg-config zstd file` (docs:
     Debian/Ubuntu development packages; `zstd`/`file` for validation).
  4. `appimagetool`: download a pinned release from
     `github.com/AppImage/appimagetool/releases`, place it on `PATH`,
     set `APPIMAGE_EXTRACT_AND_RUN=1` for the packaging step (no FUSE
     on runners). Pin the version as a job `env` and verify it with
     `--version`/`--appimage-version` if supported.
  5. Flatpak (Q4 decided: require a real bundle):
     `sudo apt-get install -y flatpak flatpak-builder`,
     `flatpak remote-add --user --if-not-exists flathub
     https://flathub.org/repo/flathub.flatpakrepo`, and let
     `nsh package --format flatpak` / `flatpak-builder` fetch the GNOME
     runtime+SDK (do not pin a runtime version the docs do not pin —
     the generated manifest names it). Q5: no manifest-only fallback
     exists, so the job must succeed in producing the `.flatpak`.
  6. `pnpm run tsx -- scripts/generate.ts`, then
     `pnpm run tsx -- scripts/package-linux.ts --arch ${{ matrix.arch }}`.
  7. Smoke-validate what can be validated headlessly: `file` on each
     artifact, `tar -tzf` on the tar.gz, `bsdtar -tf`/`tar --zstd -tf`
     listing `.PKGINFO` in the Arch package, `dpkg-deb -I` on the deb,
     `rpm -qip`/`rpm -qlp` on the RPM when available (install `rpm`
     package if needed — decide in the job and keep it conditional /
     `continue-on-error: false` only for genuinely optional checks).
  8. Upload artifact `syncdoodad-linux-${{ matrix.arch }}` with
     `release/syncdoodad-*-linux-${{ matrix.arch }}.*` and
     `release/SHA256SUMS` (`if-no-files-found: error`, 7-day retention,
     same as Windows).
- Generalise `publish`: `needs: [build, build-linux]`; the merge loop
  copies every regular file in each artifact dir except `SHA256SUMS`
  (not just `*.zip`/`*.exe`); keep per-artifact `sha256sum -c` then
  merged `SHA256SUMS` verification; `softprops/action-gh-release@v2`
  `files:` becomes `release/*` plus `SHA256SUMS` (or an explicit
  glob list covering tar.gz/AppImage/flatpak/deb/rpm/pkg.tar.zst).
  Do not change the Windows job's steps or pins.
- Update the workflow header comment: Linux + Windows, all formats,
  unsigned, no signing, no secrets.

## Definition of Done
- YAML parses (`python3 -c 'import yaml…'` or `yq`/`actionlint` if
  available; at minimum `check-yaml` via `prek run --all-files`).
- `prek run --all-files` passes.
- No step claims macOS; no secret is introduced.
- `git diff` shows the Windows `build` job unchanged except the
  `publish` `needs:` line and publish-loop generalisation.
