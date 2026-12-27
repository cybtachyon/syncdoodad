# TASK-003 — Add `scripts/package-macos.ts`

## Objective
Mirror `scripts/package-windows.ts` / `scripts/package-linux.ts` for
the native macOS app, using the pinned NSH 0.10.1 model verified from
`nsh package --help` and the v0.10.1 packaging docs:

```
nsh package --target macos -o <nsh-out> --arch <arm64|x86_64|universal>
  --app-version <v> --build <n> [--sign <identity|->] [--entry <entry>]
```

writes `<Name>.app/` (`Contents/Info.plist`, `Contents/MacOS/<Name>`,
`Contents/Resources/nsh/bundle.nshc`, `Contents/Resources/nsh/app.json`,
`Contents/Resources/AppIcon.icns` when `nsh.json` names an icon).
Unsigned without `--sign`; `--sign -` is ad hoc; a certificate
identity adds Hardened Runtime + timestamp. There is no dmg/zip
format in 0.10.1, so the downloadable archive is produced afterwards
with `ditto -c -k --keepParent <Name>.app` (preserves signature and
extended attributes — do not use PowerShell/Node zip).

## Design (follow existing packagers exactly)
- darwin-only gate: `deps.platform ?? process.platform !== "darwin"`
  throws before running anything (injectable for tests, as Linux does).
- Combinatorial versioning via `derivePackageVersion(rootDir, gitRun)`
  + `readAppIdentity(rootDir)` from `scripts/versioning.ts`; no
  `--version`/`--build` flags. `--arch` default: host (`arm64` on
  Apple silicon, `x86_64` on Intel); validate `arm64|x86_64|universal`.
  **Questionnaire decision: CI uses `--arch universal`; the script's
  local default stays host-native.**
- `--sign` passthrough (string, may be `-`); default unsigned — never
  invent an identity, never read secrets. **Questionnaire decision:
  CI is unsigned (no `--sign`, no secrets).** `--format pkg` /
  Mac App Store packaging is explicitly out of scope (deferred:
  needs Developer ID + provisioning profile + installer cert).
- After `nsh package`: validate the `.app` — `Contents/Info.plist`,
  `Contents/MacOS/<Name>`, `Contents/Resources/nsh/bundle.nshc`,
  `Contents/Resources/nsh/app.json` present, `AppIcon.icns` present
  when `nsh.json` has an `icon`; parse `Info.plist` (XML) and check
  `CFBundleIdentifier` == `nsh.json` `id`, `CFBundleShortVersionString`
  == derived version, `CFBundleVersion` == derived build. Fail loudly
  on any mismatch — never ship a wrong-arch/wrong-version bundle.
  Also sanity-check the executable is a file (and, via injected
  runner, optionally `file`/`lipo -info` if the script wants an
  arch check — keep it simple and testable; the `.app` validation
  above is the required gate).
- Zip: `ditto -c -k --keepParent <Name>.app` from the nsh-out dir to
  `syncdoodad-<version>-macos-<arch>.zip` in `release/` — **zip only**
  (questionnaire decision; no `.tar.gz` updater archive). Arch token
  in the file name is the `--arch` value (`arm64`/`x86_64`/`universal`).
- Clean stale same-arch `syncdoodad-*-macos-<arch>.zip` from the out
  dir first; publish only after all validation passes; write
  `release/SHA256SUMS` via `writeSha256sums` from `build-release.ts`;
  remove nsh-out unless `--keep-nsh-out`.
- Exported pure helpers + `packageMacos(options, deps)` with
  `run`/`gitRun`/`platform` injection; `main()` CLI parsing via
  `forEachFlag` from `cli-args.js`, same conventions as the other
  packagers. No `any`. Header comment documents prerequisites
  (macOS 14+ host, Xcode CLT for `sips`/`codesign`/`ditto`, NSH
  0.10.1 on PATH, `scripts/generate.ts` first), unsigned-by-default,
  and that signing/notarisation are maintainer steps on a Mac with
  credentials — not done by this script or CI.
- Do NOT touch `release.yml`, docs, or tests in this task (TASK-004/006).

## Definition of Done
- `scripts/package-macos.ts` implements the above; `pnpm run check`
  and `pnpm run lint` pass (tests arrive in TASK-004, but the script
  must typecheck/lint clean now).
- Commit. (Real macOS execution is impossible on the Windows dev
  machine — TASK-004 fake-runner tests + macOS CI are the gates.)
