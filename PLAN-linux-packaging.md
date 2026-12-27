# Linux Packaging — PLAN-linux-packaging

Add Linux release packaging for Sync Doodad: `.tar.gz` standalone binary,
Arch `.pkg.tar.zst`, AppImage, Flatpak, Debian `.deb`, and RPM, driven by
`scripts/package-linux.ts` and a Linux build job in
`.github/workflows/release.yml`, mirroring the existing Windows NSH
release. Update `README.md` so developers can package and locally
release-test on both Windows and Linux (WSL2 / Ubuntu 24.04) before
pushing to GitHub. macOS is explicitly out of scope (next turn).

## Source of truth (fetched 2026-12-27)

- https://nsh.dev/docs/linux/ — `nsh package --target linux` writes
  `.nsh/out/<Name>/` + `<Name>.tar.gz`; needs GTK 4.14+, Pango,
  WebKitGTK 6.0 at runtime; package on the processor you publish for,
  on an older distro (Ubuntu 24.04 recommended, glibc).
- https://nsh.dev/docs/packaging/#linux and `#distribute` —
  `--format appimage|flatpak|deb|rpm`; deb installs under
  `/usr/lib/<id>` with `/usr/bin` symlink, desktop entry, 256×256 icon
  and AppStream metainfo under `/usr/share/`; description/homepage/
  license/maintainer from `nsh.json` `store` section.
- Verified locally: installed `nsh 0.10.1` (`nsh package --help`)
  supports `--format appimage|flatpak|deb|rpm` for `--target linux`
  and has **no Arch format**. Arch `.pkg.tar.zst` is therefore built
  by this repo from the `nsh package --target linux` output directory.
  The docs fetched are v0.11.1; the repo pins 0.10.1 — do not bump
  the pin without re-verifying `nsh package --help` on it.
- AppImage needs `appimagetool` on `PATH` or `NSH_APPIMAGETOOL`
  (`APPIMAGE_EXTRACT_AND_RUN=1` without FUSE). Flatpak writes
  `.nsh/out/flatpak/<id>.yml` always and `.flatpak` only when
  `flatpak-builder` is installed.
- `nsh.json` currently has no `icon`, no `store`, no `linux` section.
  Linux formats need a minimal `store` listing (subtitle ≤ 35 chars);
  no icon file exists in the repo, so do not fabricate one.

## Verification guidelines

Run before every commit: `pnpm install --frozen-lockfile`,
`pnpm run check`, `pnpm test`, `pnpm run lint`, `prek run --all-files`.
Linux packaging cannot run on the Windows dev host; its behaviour is
proven with fake-`nsh` tests mirroring
`test/pipeline-package-windows.test.ts`. Never claim a real Linux
`nsh package` build ran on Windows. CI on `ubuntu-24.04` /
`ubuntu-24.04-arm` is the real-build gate.

## Open questions

1. Linux arches: both `x86_64` + `aarch64`, or `x86_64` only?
2. Arch naming: native `syncdoodad-<version>-1-<arch>.pkg.tar.zst`
   or canonical `syncdoodad-<version>-linux-<arch>.pkg.tar.zst`?
3. deb/RPM naming: canonical `syncdoodad-<version>-linux-<arch>.deb/.rpm`
   or NSH native names?
4. Flatpak in CI: require a real `.flatpak` bundle (flatpak-builder +
   Flathub remote), or manifest (`.yml`) only?
5. Flatpak locally without `flatpak-builder`: publish manifest with a
   warning, or fail?
6. `store.linux` metadata: developer `Derek Reese`, homepage
   `https://github.com/cybtachyon/syncdoodad`, license `MPL-2.0`,
   categories `["Utility"]`, `archiveUrl` for the x86_64 Release asset?

Answers recorded below after the questionnaire.

## Tasks

### Phase 1 — Metadata & shared versioning

- [x] [TASK-001-nshjson-store-metadata](./docs/PLAN-linux-packaging-TASK-001-nshjson-store-metadata.md)
- [x] [TASK-002-shared-versioning](./docs/PLAN-linux-packaging-TASK-002-shared-versioning.md)

### Phase 2 — Linux packaging scripts

- [x] [TASK-003-package-linux-core](./docs/PLAN-linux-packaging-TASK-003-package-linux-core.md)
- [ ] [TASK-004-arch-pkg-tar-zst](./docs/PLAN-linux-packaging-TASK-004-arch-pkg-tar-zst.md)
- [ ] [TASK-005-linux-tests](./docs/PLAN-linux-packaging-TASK-005-linux-tests.md)

### Phase 3 — CI & refactor review

- [ ] [TASK-006-release-yml-linux-job](./docs/PLAN-linux-packaging-TASK-006-release-yml-linux-job.md)
- [ ] [TASK-007-refactor-review](./docs/PLAN-linux-packaging-TASK-007-refactor-review.md)

### Phase 4 — Documentation & final verification

- [ ] [TASK-008-readme-update](./docs/PLAN-linux-packaging-TASK-008-readme-update.md)
- [ ] [TASK-009-final-verification](./docs/PLAN-linux-packaging-TASK-009-final-verification.md)

## Dependencies

- TASK-002 before TASK-003, TASK-004 (shared versioning).
- TASK-001 before TASK-003, TASK-004, TASK-006 (metadata).
- TASK-003 before TASK-004 (Arch builds from its base output).
- TASK-003, TASK-004 before TASK-005.
- TASK-005 before TASK-006.
- TASK-006 before TASK-007.
- TASK-007 before TASK-008.
- TASK-008 before TASK-009.

## Answers

1. **Both arches**: `x86_64` (ubuntu-24.04) and `aarch64` (ubuntu-24.04-arm).
2. **Arch naming**: native pacman form
   `syncdoodad-<version>-1-<arch>.pkg.tar.zst`.
3. **deb/RPM naming**: keep NSH native names
   (`syncdoodad_<version>_<arch>.deb`,
   `syncdoodad-<version>-1.<arch>.rpm`) — publish them as written,
   discovered by extension in the per-format `-o` dir. Stale-cleanup
   maps `x86_64`↔`amd64` and `aarch64`↔`arm64` for debs.
4. **Flatpak in CI**: require a real `.flatpak` bundle
   (`flatpak` + `flatpak-builder` + Flathub remote).
5. **Flatpak locally**: fail the whole run when `flatpak-builder`
   is absent / no `.flatpak` is produced. No manifest-only fallback;
   no `--flatpak-manifest-ok` flag.
6. **Store metadata**: developer `Derek Reese`, homepage
   `https://github.com/cybtachyon/syncdoodad`, license `MPL-2.0`,
   categories `["Utility"]`, `archiveUrl`
   `https://github.com/cybtachyon/syncdoodad/releases/download/v{version}/Sync%20Doodad.tar.gz`.
