# TASK-004 — Release workflow: Windows-only NSH native build (Inno Setup 6)

## Objective

Rewrite `.github/workflows/release.yml` to the new decision: **headless
releases dropped entirely**. The release matrix becomes Windows only
(`windows-latest` x64 + `windows-11-arm` arm64); Linux/macOS binary
packaging is deferred to a later turn. No `compile.ts` /
`build-release.ts` steps remain in the workflow (the scripts stay in
the repo, unused by releases, until the later turn).

Build job steps (Windows only):

1. Checkout with `fetch-depth: 0` (needed for `git rev-list --count`
   and `git describe`).
2. pnpm + Node 26.15.1 + `pnpm install --frozen-lockfile` (as today).
3. Set up NSH (`native-shell/setup-nsh@v1`, version `0.10.1`,
   matching `mise.toml`/`ci.yml`).
4. Install Inno Setup 6 pinned:
   `winget install --exact --id JRSoftware.InnoSetup --version 6.7.3
   --accept-package-agreements --accept-source-agreements --silent`,
   then verify `ISCC.exe` exists (check
   `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`) and fail loudly
   if not. `nsh package` auto-compiles `-setup.exe` when it finds it.
5. `pnpm run tsx -- scripts/generate.ts` (writes `dist/release.json`
   from `package.json` major/minor).
6. `pnpm run tsx -- scripts/package-windows.ts --arch <matrix.arch>`
   (exact flag names per TASK-001; derives patch/build from commit
   count, runs `nsh package --target windows`, validates zip + `.iss`
   arch, renames to canonical names, writes `release/SHA256SUMS`).
7. Upload artifact `syncdoodad-windows-<arch>` containing
   `release/syncdoodad-*-windows-<arch>.zip`,
   `release/syncdoodad-*-windows-<arch>-setup.exe`, and
   `release/SHA256SUMS`; `if-no-files-found: error` stays.

Publish job: keep the per-artifact `sha256sum -c` verify-then-merge
order, but copy `*.zip` and `*.exe` (not `*.tar.gz`); the
`softprops/action-gh-release@v2` `files:` list becomes
`release/*.zip`, `release/*.exe`, `SHA256SUMS`. Keep
`permissions: contents: write` only on publish, keep the
supply-chain pinning note.

Header comments updated: Windows-only NSH native release, headless
dropped, Linux/macOS binary packaging deferred, unsigned, no
`.nshpkg`/signing. Remove the now-dead `BUNDLE_SYNTCHING` /
`bundle_syncthing` input and env wiring (headless bundling goes with
the headless release) — do not leave dead inputs.

## Definition of Done

- [ ] `release.yml` is valid YAML (prek `check-yaml` passes); matrix
      is Windows x64 + ARM64 only; no `compile.ts`/`build-release.ts`
      steps; Inno Setup 6 6.7.3 pinned with an `ISCC.exe` existence
      check; packaging step is unguarded.
- [ ] Publish job verifies and ships only `.zip` + `.exe` +
      `SHA256SUMS`.
- [ ] No dead `bundle_syncthing` input/env remains.
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
