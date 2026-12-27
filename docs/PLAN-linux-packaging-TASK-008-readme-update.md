# TASK-008 — Update `README.md` for Windows + Linux local packaging

## Objective
A developer on Windows or Linux can, from the README alone, package
and locally release-test Sync Doodad and validate the artifacts
before pushing a tag to GitHub. macOS is still next turn.

## Context
`README.md` currently says releases are Windows-only and Linux/macOS
packaging is deferred. The scripts/workflow from TASK-001..006 make
that false. Keep the README's existing voice (concise, command-first,
honest about deferred/unsigned status).

## Work
Update, at minimum:
- Status / release-pipeline bullets and "Using a release": add the
  six Linux artifacts and their install commands
  (`tar -xzf` + PATH/desktop/icon steps from the docs' Distribute
  section; `chmod +x …AppImage`; `flatpak install --user …flatpak`;
  `sudo apt install ./….deb`; `sudo dnf install ./….rpm`;
  `sudo pacman -U ./….pkg.tar.zst`), each requiring Syncthing on PATH.
- "What is in a release": Windows pair per arch + Linux six per arch
  (x86_64 and aarch64, if Q1 chose both), merged `SHA256SUMS`,
  unsigned, built by `package-windows.ts` / `package-linux.ts` and
  published by `release.yml` on a `v*` tag or `workflow_dispatch`.
- "Releasing" → split prerequisites / local dry run by OS:
  - Windows (existing): Inno Setup 6 pin, `generate.ts` +
    `package-windows.ts --arch x64|arm64`, verify `SHA256SUMS`.
  - Linux: must run on Linux (WSL2 Ubuntu 24.04 or a native Linux
    machine/container — `package-linux.ts` refuses other platforms,
    and `nsh package` builds for the host processor/glibc, so use
    Ubuntu 24.04, the docs' recommended base). Install Node ≥ 22 +
    pnpm 12.30.1 (mise), NSH 0.10.1, GTK/WebKit dev packages
    (`libgtk-4-dev libwebkitgtk-6.0-dev clang pkg-config zstd`),
    `appimagetool` on `PATH` / `NSH_APPIMAGETOOL` with
    `APPIMAGE_EXTRACT_AND_RUN=1`, and `flatpak` + `flatpak-builder`
    (+ Flathub remote) for a real `.flatpak`. Then:
    `pnpm run tsx -- scripts/generate.ts` and
    `pnpm run tsx -- scripts/package-linux.ts --arch x86_64`
    (or `aarch64` on an ARM host; the script defaults from the host).
    Expected `release/` contents table (all six + `SHA256SUMS`):
  canonical `syncdoodad-<version>-linux-<arch>.tar.gz`,
  `…AppImage`, `…flatpak`; native-named deb
  (`syncdoodad_<version>_<arch>.deb`), RPM
  (`syncdoodad-<version>-1.<arch>.rpm`), and Arch
  (`syncdoodad-<version>-1-<arch>.pkg.tar.zst`).
    Validation commands: `sha256sum -c SHA256SUMS` inside `release/`,
    `file`, `tar -tzf`, `dpkg-deb -I`, `rpm -qip`, `tar --zstd -tf`
    (`.PKGINFO`), `flatpak install --user --from-type=file --from
    …flatpak` / `flatpak run com.cybtachyon.syncdoodad`, AppImage
    `chmod +x` smoke run. Note: a GUI launch needs a desktop session;
    on a headless WSL2/CI host, validate structure + checksums only
    and say so.
- Runtime requirements table (Debian/Ubuntu/Fedora/Arch) from the
  docs' Distribute section; Arch package depends on `gtk4` +
  `webkitgtk-6.0`.
- Keep the combinatorial versioning explanation (shared by both OSes);
  keep "Only a maintainer pushes a release tag" and the tag format.
- Remove every stale claim: "Windows-only", "Linux/macOS binary
  packaging is deferred", "there are no Linux/macOS artifacts yet".
  macOS remains explicitly deferred to the next turn.

## Definition of Done
- No stale Linux-deferred claim remains in `README.md`.
- Every command in the Linux section matches the actual CLI flags of
  `scripts/package-linux.ts` (re-read its `--help` output first).
- `prek run --all-files` passes (trailing whitespace / EOF).
