# TASK-007 — Sync docs with Windows + Linux + macOS reality

## Objective
Remove every stale "Windows-only" / "Linux packaging is deferred" /
"macOS binary packaging is deferred" claim, now that Linux formats
ship (previous turn) and macOS packaging lands in this turn. Source
of truth: what the code + `release.yml` actually do after TASK-006.

## Work
- `AGENTS.md`: intro ("releases now Windows-only" → Windows + Linux
  + macOS, unsigned NSH native artifacts); "What Sync Doodad is"
  release-artifact sentence (Windows zips/Inno + Linux six formats
  + macOS `.app` zip, unsigned; signing/notarisation deferred);
  CI/release flow section (add `build-linux` and `build-macos`
  jobs, `package-linux.ts`/`package-macos.ts`, `publish` needs all
  three, drop "Linux/macOS binary packaging is deferred"); keep
  deferred items that remain true (Ed25519 `.nshpkg` signing, Apple
  Developer ID signing/notarisation, Mac App Store `.pkg`,
  Syncthing bundling, cloud, Dark Souls, Heroic, Rust `nshm`
  binding). Mention the app icon (`assets/icon.png` via
  `nsh.json` `"icon"`) where release/icon behaviour is described.
- `docs/architecture.md`: Status table "Release artifacts" row —
  Implemented (unsigned): Windows x64/arm64 zip + Inno Setup,
  Linux six formats x86_64/aarch64, macOS `<Name>.app` zipped
  (`--arch universal` from `macos-latest`, unsigned, no update
  archive); headless JS-bundle archives dropped; no `.nshpkg`.
  Trust & Signing Policy section: release artifacts are unsigned
  Windows/Linux/macOS (Apple signing/notarisation deferred, needs
  a Developer ID identity). Any other macOS-deferred phrasing:
  fix only if it actually describes release packaging.
- `README.md` (**approved**): Status bullet,
  "Using a release" (add macOS section: download
  `syncdoodad-<version>-macos-<arch>.zip`, unzip, drag `.app` to
  Applications; unsigned → Gatekeeper right-click/Open or
  System Settings exception on first launch; requires Syncthing on
  PATH), "What is in a release", Releasing (prerequisites: macOS,
  Xcode CLT; local dry run `scripts/package-macos.ts`), Publishing
  summary. Fix the Linux tar.gz icon caveat (icon now ships).
- `CHANGELOG.md` [Unreleased] (**approved**): one entry covering
  macOS packaging + app icon + `.idea` ignore. Note the macOS build
  is a menu-bar (`accessory`) app.
- Grep afterwards: `Windows-only`, `Linux/macOS binary packaging is
  deferred`, `macOS binary packaging — deferred`, `no macOS
  artifacts` must have zero hits in `AGENTS.md`,
  `docs/architecture.md`, `README.md`, `release.yml` (except
  explicit deferred-signing/notarisation wording).

## Definition of Done
- No stale Windows-only / packaging-deferred claims remain in the
  four files above; every statement matches `release.yml` +
  `scripts/package-{windows,linux,macos}.ts`.
- `prek run --all-files` passes. Commit.
