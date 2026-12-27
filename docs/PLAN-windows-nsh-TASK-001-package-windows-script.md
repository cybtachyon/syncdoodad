# TASK-001 — `scripts/package-windows.ts`: `nsh package` + Inno Setup 6

## Objective

Add the Windows-native packaging step as a standalone TypeScript pipeline
script (the pattern of `scripts/generate.ts`, `compile.ts`,
`build-release.ts`), driving the Rust `nsh` CLI:

```
nsh package --target windows -o <nsh-out> --app-version <v> --build <n>
```

from the repo root (entry defaults from `nsh.json` `"entry"`). It must
produce, under `release/`:

- `syncdoodad-<version>-windows-<arch>.zip` — the NSH zip renamed from
  the generated `<Name>.zip`, containing `<Name>.exe` + `nsh/bundle.nshc`
  + `nsh/app.json` (validate by listing the zip with the existing
  `zipEntryNames` helper from `build-release.ts`; reuse it, do not
  duplicate the zip parser).
- `syncdoodad-<version>-windows-<arch>-setup.exe` — the Inno Setup 6
  installer. If `nsh package` already produced `<Name>-setup.exe`
  (Inno Setup 6 found), use it. Otherwise locate `ISCC.exe` and compile
  the generated `<Name>.iss` explicitly: search order `ISCC` env var →
  `PATH` (`where`/`which`) → `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`
  (last resort). Compile with `ISCC.exe <iss>` in the `.nsh/out` directory and
  rename the result to the canonical name. Missing `ISCC.exe` fails with
  an actionable error naming `winget install --exact --id JRSoftware.InnoSetup --version 6.7.3`.
- `release/SHA256SUMS` updated for both new artifacts (reuse/extend the
  merge behaviour of `writeSha256sums` in `build-release.ts` — factor
  only if it avoids duplication without breaking its tests).

## Behaviour / contracts

- Export pure helpers for unit tests: `parsePackageWindowsArgs`
  (`--arch x64|arm64`, `--out-dir`,
  `--nsh-out`, `--entry` (optional, forwarded as the positional entry),
  `--iscc`, `--keep-nsh-out`, `--help`), `computeCombinatorialVersion`
  (pure: `{major, minor, commitCount}` → `{version, build}`), `findIscc`
  (injectable `which`/`exists` probes), `expectedZipEntries` / zip
  validation, `validateIssArch` (parse `ArchitecturesAllowed` from the
  `.iss`: `x64` requires `x64compatible`, `arm64` requires `arm64`;
  mismatch = hard error, never ship a wrong-arch installer).
- **Combinatorial versioning:** major/minor from `dist/release.json`
  (written by `generate.ts` from `package.json`; fail clearly if
  absent — run `generate.ts` first). Patch = commit count from
  `git rev-list --count HEAD` via an injectable git runner. Effective
  `--app-version` = `major.minor.<patch>`; `--build` =
  `((major * 100) + minor) * 10000 + patch`. Patch >= 10000 (or
  major/minor not integers) fails. No `--version`/`--build` flags —
  the version is always derived, never hand-passed.
- The `nsh` / `ISCC` runner must be injectable (`deps.run` /
  `deps.spawnSync`-style, following `verify.ts`/`compile.ts` patterns)
  so tests never invoke a real `nsh` or `ISCC.exe`.
- Windows only: `--arch` defaults to host arch. Non-Windows host:
  fail clearly (the script is Windows-only).
- The generated `.iss` is the single source of truth for installer
  metadata (AppId, per-user `PrivilegesRequired=lowest`, version) —
  do not hand-write a second `.iss` template.
- Unsigned: do not add signing flags. Keep `nsh` version pinning in the
  workflow (TASK-004), not hardcoded here beyond the `nsh` executable
  name.
- No `any` (eslint errors), LF line endings, header comment documenting
  usage, prerequisites, combinatorial versioning, and the Inno Setup 6
  auto-compile / `ISCC.exe` fallback behaviour.

## Definition of Done

- [ ] `scripts/package-windows.ts` implements the contract above and
      runs standalone: `pnpm run tsx -- scripts/package-windows.ts --help`
      prints usage and exits non-zero (matching existing scripts).
- [ ] Zip validation rejects a zip missing `<Name>.exe`, `nsh/bundle.nshc`
      or `nsh/app.json`; `.iss` arch validation rejects a mismatched arch.
- [ ] `computeCombinatorialVersion(0, 1, 19)` returns version `0.1.19`
      and build `10019` (i.e. `(0*100+1)*10000+19`); patch >= 10000 fails.
- [ ] `pnpm run check` and `pnpm run lint` pass.
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
