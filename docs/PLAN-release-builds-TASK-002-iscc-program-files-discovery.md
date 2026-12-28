# TASK-002 — `package-windows.ts`: discover ISCC in Program Files too

## Context

`findIscc` in `scripts/package-windows.ts` probes, in order: `$ISCC`,
`PATH`, then only `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`. A
machine-scope Inno Setup install (the winget default on the x64
runner) lands in `Program Files (x86)` and is invisible to it, so even
a passed verify step could still fail packaging. Depends on TASK-001
(the install-location contract).

## Task

- Extend `findIscc`'s last-resort probes, after the `%LOCALAPPDATA%`
  candidate, to `${ProgramFiles(x86)}\Inno Setup 6\ISCC.exe` and
  `${ProgramFiles}\Inno Setup 6\ISCC.exe`, sourced from `env` (add
  `programFiles` / `programFilesX86` overrides to `IsccProbes` if the
  existing `localAppData` pattern needs a parallel, or read
  `env["ProgramFiles"]` / `env["ProgramFiles(x86)"]` directly — follow
  the existing probe style). Order and existence-probe semantics stay
  as-is; `$ISCC` and `PATH` keep priority.
- Update the `findIscc` doc comment and the `resolveIsccPath` error
  message to list all searched locations.
- Add/extend unit tests in `test/pipeline-package-windows.test.ts`:
  Program Files (x86) hit when LOCALAPPDATA misses, Program Files hit
  when both miss, LOCALAPPDATA still preferred over Program Files,
  and undefined when none exist. Use injected `exists`/`which` probes
  only — no real install needed.
- Harden `validateIssArch` (maintainer requirement, confirmed NSH
  0.10.1 already emits both lines): also require
  `ArchitecturesInstallIn64BitMode` to include the same token as
  `ArchitecturesAllowed` (`x64compatible` for x64, `arm64` for arm64),
  failing with the same style of message when missing or mismatched.
  Add tests: arm64 `.iss` with only `ArchitecturesAllowed=arm64` is
  rejected, both-lines `.iss` passes for each arch.

## Definition of Done

- `findIscc` finds ISCC in all three install locations, in the stated
  priority order.
- New tests pass; `pnpm run check` and `pnpm test` (windows file) pass.
- Task checked `[x]` in `PLAN-release-builds.md` index and committed.
