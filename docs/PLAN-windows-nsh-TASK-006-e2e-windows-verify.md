# TASK-006 — End-to-end Windows verification (real `nsh` + real Inno Setup 6)

## Objective

Prove the shipped flow on this Windows machine, honestly recording
what ran:

1. Install Inno Setup 6 locally:
   `winget install --exact --id JRSoftware.InnoSetup --version 6.7.3
   --accept-package-agreements --accept-source-agreements --silent`.
   Confirm `ISCC.exe` exists.
2. Run the full pipeline: `pnpm install --frozen-lockfile`,
   `pnpm run tsx -- scripts/generate.ts`, then
   `pnpm run tsx -- scripts/package-windows.ts --arch x64`
   (the first `nsh package` runner build took ~8 min locally; the
   runner cache should make re-runs fast — do not retry blindly if
   it fails; capture the error).
3. Assert in `release/`: the combinatorially named
   `syncdoodad-<major>.<minor>.<commitCount>-windows-x64.zip` (zip
   listing contains `Sync Doodad.exe`, `nsh/bundle.nshc`,
   `nsh/app.json`) and the matching `-setup.exe` (non-empty, PE
   header, compiled by Inno Setup 6 — confirm `nsh package` built
   it, or that the script's `ISCC.exe` fallback did), and
   `SHA256SUMS` verifies against both.
4. Run the full gates: `pnpm run check`, `pnpm test`, `pnpm run lint`,
   `cargo test` in `ext/`, `prek run --all-files`, and `nsh test`
   (NSH is on PATH locally).
5. Record in the commit message / task notes: Inno Setup 6 version,
   effective version/build derived, zip/setup sizes, and any gate
   that could not run locally. Do NOT launch the GUI exe or claim an
   install unless actually done; a GUI launch is optional and must
   be reported as such.

## Definition of Done

- [ ] Real `nsh package` + Inno Setup 6 compile produced both
      canonical artifacts, or the failure is recorded verbatim with
      the step that failed and no fake artifacts are committed.
- [ ] `SHA256SUMS` verification passes over both artifacts.
- [ ] Full gate list above passes (or any exception is recorded with
      its reason, not hidden).
- [ ] Generated `release/`, `.nsh/` outputs are not committed
      (gitignored — verify with `git status`).
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
