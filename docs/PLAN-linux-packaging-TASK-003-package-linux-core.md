# TASK-003 — Implement `scripts/package-linux.ts` (tar.gz / AppImage / Flatpak / deb / RPM)

## Objective
A Linux-only CLI script mirroring `scripts/package-windows.ts` that
runs `nsh package --target linux` for each NSH format and publishes
canonical `release/` artifacts with `SHA256SUMS`.

## Context
- Docs: https://nsh.dev/docs/linux/#packaging,
  https://nsh.dev/docs/packaging/#linux,
  `#appimage-and-flatpak`, `#debian-and-rpm-packages`, `#distribute`.
- `nsh 0.10.1` help (verified): `--format appimage|flatpak|deb|rpm`;
  each `--format` run also writes the directory and `.tar.gz`.
  AppImage needs `appimagetool` (`NSH_APPIMAGETOOL`); Flatpak writes
  `.nsh/out/flatpak/<id>.yml` always and `.flatpak` only with
  `flatpak-builder` installed.
- Native output names are not stable enough to hard-code: AppImage is
  `<Name>-<arch>.AppImage`, deb is `<name>_<version>_<arch>.deb`,
  RPM is `<name>-<version>-1.<arch>.rpm` (docs). Discover each by
  scanning the per-format `-o` dir for exactly one file with the
  expected extension; fail if zero or more than one.
- Base (`--format` omitted) output: `<Name>/` dir containing
  `<Name>` executable, `nsh/bundle.nshc`, `nsh/app.json`, `<id>.desktop`
  (and `<id>.png` / `<id>.metainfo.xml` when an icon/store listing
  produces them) plus `<Name>.tar.gz`. Validate the required trio
  (executable, `nsh/bundle.nshc`, `nsh/app.json`) and the tar.gz.
- `scripts/package-windows.ts` is the structural template: arg parsing
  via `scripts/cli-args.ts` (`forEachFlag`), injectable
  `CommandRunner` / `gitRun` / `platform` / `which` / `exists` deps,
  `defaultCommandRunner` via `spawnSync`, stale same-arch cleanup,
  `writeSha256sums` from `./build-release.js`, main-guard via
  `import.meta.url === pathToFileURL(process.argv[1]).href`.
- Version derivation comes from `scripts/versioning.ts` (TASK-002).

## Work
Create `scripts/package-linux.ts` exporting, at minimum:
- `PackageLinuxArch = "x86_64" | "aarch64"`,
  `isPackageLinuxArch`, `defaultPackageLinuxArch()` (from
  `process.arch`: x64 → x86_64, arm64 → aarch64, else throw).
- `parsePackageLinuxArgs(argv)`: `--arch`, `--formats` (repeatable or
  comma-separated; values `tar.gz|appimage|flatpak|deb|rpm|arch` —
  `arch` is handled by TASK-004, accept it now and no-op until then
  ONLY if TASK-004 lands in the same change set; otherwise omit `arch`
  from the accepted set and add it in TASK-004),
  `--out-dir` (default `release`), `--nsh-out` (default `.nsh/out`),
  `--entry`, `--keep-nsh-out`, `--help`/`-h`. Reject unknown flags
  and `--version`/`--build` (version is always derived), missing
  values, bad arch/format.
- `packageLinux(options, deps)`: Linux-only guard (throw
  `package-linux.ts is Linux-only (host platform: …)` when
  `deps.platform ?? process.platform !== "linux"`); derive version;
  read app `name` and `id` from `nsh.json`; for each requested NSH
  format run `nsh package --target linux -o <nshOut>/linux-<format>
  --app-version <v> --build <n>` (base format: no `--format`) with
  optional positional entry; validate + rename to canonical names:
  - tar.gz → `syncdoodad-<version>-linux-<arch>.tar.gz`
  - AppImage → `syncdoodad-<version>-linux-<arch>.AppImage`
  - Flatpak → `syncdoodad-<version>-linux-<arch>.flatpak`. Q5
    decision: if no `.flatpak` is produced (no `flatpak-builder`),
    FAIL the whole run with an actionable error naming
    `flatpak-builder`. No manifest-only fallback, no
    `--flatpak-manifest-ok` flag. The `.yml` manifest is not
    published.
  - deb → KEEP NSH's native name (`syncdoodad_<version>_<arch>.deb`,
    e.g. `syncdoodad_0.1.19_amd64.deb`); copy it as written.
  - rpm → KEEP NSH's native name
    (`syncdoodad-<version>-1.<arch>.rpm`); copy it as written.
- Clean stale same-arch artifacts in `outDir` before publishing
  (same pattern as `cleanStaleWindowsArtifacts`); publish all found
  artifacts and call `writeSha256sums` once over them. Stale-cleanup
  must recognise both naming families for the arch being built:
  canonical `syncdoodad-*-linux-<arch>.*` plus native deb arch tokens
  `amd64` (x86_64) / `arm64` (aarch64) and native RPM arch tokens
  `x86_64` / `aarch64`. Other-arch artifacts stay.
- Return a result object with version/build/major/minor/patch/arch/
  appName, the per-format artifact paths actually produced, and
  `sha256sumsPath`. `main()` prints one `format: path` line per
  artifact plus version/build/arch, exit code 0/1 like the Windows
  script.
- `--formats` default: all six (`tar.gz,appimage,flatpak,deb,rpm,arch`)
  once TASK-004 exists; before that, all five NSH formats.

## Definition of Done
- Script compiles under `pnpm run check`; `pnpm run lint` passes.
- Pure helpers (arg parsing, canonical naming, artifact discovery
  from a directory listing) are exported for tests.
- No real `nsh` run is attempted on Windows by the test suite
  (deps-injected fakes only).
