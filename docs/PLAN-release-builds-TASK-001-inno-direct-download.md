# TASK-001 — Windows: install Inno Setup by direct pinned download, not winget

## Context

Run 52200778622: x64 `Install Inno Setup 6 (pinned)` (winget) succeeded
but `Verify ISCC.exe` failed; ARM64 install failed outright. The winget
manifest for `JRSoftware.InnoSetup` 6.7.3 (verified from winget-pkgs)
has only **x86** installers: machine scope (`/ALLUSERS` →
`C:\Program Files (x86)\Inno Setup 6`) and user scope (`/CURRENTUSER`
→ `%LOCALAPPDATA%\Programs\Inno Setup 6`), URL
`https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe`,
SHA-256
`9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732`.
Winget picked machine scope on x64, and cannot install the x86-only
package on ARM64. The x86 compiler runs under emulation on Windows 11
ARM64 and the generated `.iss` already targets `arm64`.

## Task

In `.github/workflows/release.yml` `build` job only:

- Replace the `winget install ...` step with a pwsh step that:
  downloads `innosetup-${INNO_SETUP_VERSION}.exe` from the jrsoftware
  GitHub release (`is-6_7_3` tag form: `is-${version with dots → _}`),
  verifies its SHA-256 against the pinned digest above with
  `Get-FileHash`, and installs silently per-user
  (`Start-Process -Wait -PassThru` with `/SILENT /VERYSILENT
  /CURRENTUSER`, failing the step on non-zero exit). Keep the pin in
  the job `env: INNO_SETUP_VERSION: "6.7.3"`.
- Replace the single-path `Verify ISCC.exe` step with a probe of, in
  order: `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`,
  `${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe`,
  `$env:ProgramFiles\Inno Setup 6\ISCC.exe`; on the first hit, export
  `ISCC=<path>` via `$env:GITHUB_ENV` (so `package-windows.ts` finds it
  deterministically); on no hit, throw listing every path searched.
- Update the workflow comments above these steps to record why winget
  was dropped (x86-only manifest; scope ambiguity; ARM64).

## Definition of Done

- No `winget` reference remains in the `build` job.
- Download URL, tag form, and SHA-256 match the winget manifest values
  above (re-verify against winget-pkgs before committing).
- Verify step exports `ISCC` and fails with the searched-path list.
- Task checked `[x]` in `PLAN-release-builds.md` index and committed.
