# TASK-004 — Arch `.pkg.tar.zst` builder (pure TS) + integration

## Objective
Build a native Arch Linux binary package `*.pkg.tar.zst` from the
`nsh package --target linux` output directory, since NSH 0.10.1 has
no `--format arch` (verified in `nsh package --help` and the docs).

## Context
- Install layout must mirror the deb/RPM packages (docs,
  `#debian-and-rpm-packages`): app under `/usr/lib/<id>/`, executable
  linked from `/usr/bin/`, desktop entry, 256×256 icon and AppStream
  metainfo under `/usr/share/`. The executable finds its `nsh/`
  directory relative to itself, so the layout is
  `/usr/lib/<id>/<Name>` + `/usr/lib/<id>/nsh/…`, symlink
  `/usr/bin/<Name>` → `/usr/lib/<id>/<Name>`.
- A pacman package is a zstd-compressed ustar archive whose root
  contains `.PKGINFO` (and optionally `.BUILDINFO` / `.INSTALL`).
  `.PKGINFO` keys: `pkgname`, `pkgver`, `pkgrel`, `pkgdesc`, `url`,
  `builddate`, `installdate`, `packager`, `size`, `arch`,
  `license`, `depend` (one per line).
- Node 26 (the repo's pinned runtime) has `node:zlib`
  `createZstdCompress` / `createZstdDecompress` (verified locally).
  Write a minimal ustar writer in TS (reuse the approach in
  `scripts/build-release.ts` `createTarGz` for header layout, but emit
  an uncompressed tar then zstd-compress the whole stream). Set mode
  `0755` for the executable, `0644` for files, `0777` for the symlink;
  use a fixed, sorted entry order and a fixed mtime (deterministic
  rebuilds; document the choice).
- Dependencies: `gtk4`, `webkitgtk-6.0` (docs' Arch runtime packages).
  pkgname `syncdoodad`, pkgrel `1`, pkgver = combinatorial version.
- Filename (Q2 decided): native pacman form
  `syncdoodad-<version>-1-<arch>.pkg.tar.zst` (arch token is
  `x86_64` or `aarch64`, matching the `--arch` value).

## Work
- Add `scripts/arch-package.ts` (pure, dependency-free except
  `node:zlib` / `node:fs/promises`) exporting:
  `archPackageFileName(version, arch)`, `pkgInfoText(input)` /
  `buildPkgInfo(...)`, `createPkgTarZst(entries)` (in-memory tar+zstd
  from `{name, data, mode?, linkName?}` entries, sorted), and
  `buildArchPackage({nshDir, appName, id, version, arch, outPath})`
  which walks the base `nsh` output dir, stages the `/usr/lib/<id>`
  layout + symlink + share files, writes `.PKGINFO`, and writes the
  `.pkg.tar.zst`. Export a `listPkgTarZst(data)` / validation helper
  that zstd-decompresses and parses tar headers so tests can assert
  contents without pacman.
- Integrate into `scripts/package-linux.ts`: after the base format
  succeeds, when `arch` is requested (default set), build the package
  from the base `-o` dir (keep that dir until then even though other
  format dirs are cleaned), include it in the stale-cleanup and
  `writeSha256sums` set, and report it in the result.
- If `<id>.metainfo.xml` is absent from the base output, skip the
  metainfo entry (do not fail); if `<id>.png` is absent, skip the
  icon entry. Missing executable / `nsh/bundle.nshc` / `nsh/app.json`
  is a hard error.

## Definition of Done
- `pnpm run check` / `pnpm run lint` pass.
- A fixture-based test can build a package from a fake base dir and
  read it back: `.PKGINFO` fields, `/usr/lib/<id>/<Name>` mode 0755,
  `/usr/bin/<Name>` symlink, desktop entry, and `nsh/bundle.nshc`.
- `package-linux.ts` produces the Arch artifact from the base output
  when `arch` is requested and fails loudly when the base output is
  incomplete.
