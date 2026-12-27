# TASK-004 — Tests for `scripts/package-macos.ts`

## Objective
Prove the macOS packager's behaviour without a Mac, exactly as
`test/pipeline-package-linux.test.ts` / `pipeline-package-windows.test.ts`
do with fake runners.

## Work
Add `test/pipeline-package-macos.test.ts` covering:
1. Arg parsing: defaults (host arch, out/nsh-out dirs), `--arch`
   arm64/x86_64/universal, `--sign` (including `-`), `--entry`,
   `--keep-nsh-out`, `--flag=value` forms; rejects bad arch, unknown
   flags, `--version`/`--build`, missing values.
2. Version derivation: fixture `dist/release.json` `0.1.0` + git
   count `19` → `--app-version 0.1.19 --build 10019`, one `nsh`
   invocation with `--target macos` and the right `-o`/`--arch`.
3. Happy path (fake `nsh` writes a plausible `.app` tree, fake
   `ditto` writes the zip): canonical
   `syncdoodad-0.1.19-macos-<arch>.zip`, `SHA256SUMS` hashes match
   file contents, nsh-out cleaned by default / kept with
   `--keep-nsh-out`, `--sign` forwarded only when given.
4. Validation failures: missing `Contents/MacOS/<Name>`,
   missing `bundle.nshc`/`app.json`, missing `AppIcon.icns` (when
   `nsh.json` has an icon), `Info.plist` with wrong
   `CFBundleIdentifier` / version / build → throws, nothing published.
5. Platform gate: `platform: "win32"` (and `"linux"`) rejects before
   any command runs.
6. Stale cleanup: a previous same-arch zip is removed; other-arch
   zips are kept.

Use a fixture root with `dist/release.json` + `nsh.json`
(`name: "Sync Doodad"`, `id: com.cybtachyon.syncdoodad`, with an
`icon` field for the icns case). Fake runners must record calls.

## Definition of Done
- New test file passes; full `pnpm test`, `pnpm run check`,
  `pnpm run lint`, `prek run --all-files` pass. Commit.
