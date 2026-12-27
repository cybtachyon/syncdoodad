# TASK-005 — Tests for `package-linux.ts` and the Arch builder

## Objective
Prove the Linux packaging behaviour hermetically (fake `nsh`, fixture
dirs) exactly as `test/pipeline-package-windows.test.ts` proves the
Windows flow — no real `nsh`, no Linux host required.

## Context
Mirror `test/pipeline-package-windows.test.ts`: fixture root with
`dist/release.json` + `nsh.json` (`name`, `id`), a fake `CommandRunner`
that synchronously writes fixture artifacts into the `-o` dir, a
`gitRunnerReturning(count)`, `fakeDeps` with `platform: "linux"`.

## Work
- `test/pipeline-package-linux.test.ts`:
  - arg parsing: defaults, `--arch=x86_64` / `--formats` forms,
    rejects bad arch/format/unknown flag/missing value.
  - version derivation end-to-end: `dist/release.json` 0.1.0 + git
    count 19 → `--app-version 0.1.19 --build 10019`.
  - happy path (all NSH formats): fake `nsh` writes base dir + tar.gz,
    `<Name>-x86_64.AppImage`, `flatpak/<id>.yml` + `<Name>.flatpak`,
    native-named `.deb` / `.rpm`; assert canonical renames (per Q2/Q3),
    one `nsh` invocation per format with the right `--format`,
    `SHA256SUMS` covers every artifact, nsh-out cleaned up by default,
    `--keep-nsh-out` preserves it.
  - Flatpak manifest-only path (Q5 decided): fake `nsh` writes only
    `flatpak/<id>.yml` and no `.flatpak` → `packageLinux` rejects
    with an error naming `flatpak-builder`.
  - deb/RPM keep native names (Q3): assert the published paths use
    the native `syncdoodad_0.1.19_amd64.deb` /
    `syncdoodad-0.1.19-1.x86_64.rpm` names, and stale cleanup removes
    a previous native-named deb for the same arch but not the other
    arch's.
  - failures: non-linux platform guard; base dir missing
    `nsh/bundle.nshc`; zero / two `.deb` files; missing tar.gz.
  - stale same-arch cleanup leaves other-arch artifacts alone.
- `test/pipeline-arch.test.ts`:
  - `pkgInfoText` / `archPackageFileName` field and naming checks
    (pkgver, pkgrel 1, arch, depends gtk4 + webkitgtk-6.0, license).
  - round-trip: build from a fixture base dir, `listPkgTarZst` shows
    `.PKGINFO`, executable 0755, `/usr/bin/<Name>` symlink target,
    desktop/icon/metainfo entries, `nsh/bundle.nshc`; missing
    metainfo/icon skipped; incomplete base dir throws.

## Definition of Done
- `pnpm run check`, `pnpm test`, `pnpm run lint` all pass.
- Tests never spawn a real `nsh` or require a Linux host.
- No `any` in test code beyond the existing sparing-use allowance.
