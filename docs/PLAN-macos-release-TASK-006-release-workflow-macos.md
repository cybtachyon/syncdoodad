# TASK-006 — `build-macos` job in `.github/workflows/release.yml`

## Objective
Ship the macOS artifact on every `v*` tag / manual dispatch, exactly
like the Windows and Linux jobs.

## Work
1. Add a `build-macos` job (needs `verify`) on `macos-latest`
   (Apple silicon runner; **questionnaire decision: `--arch
   universal`**, which runs on both Apple silicon and Intel — no
   Intel runner needed). Steps mirror `build-linux`:
   checkout with `ref: ${{ inputs.tag || github.ref }}` +
   `fetch-depth: 0`, pnpm, Node 26.15.1, NSH 0.10.1
   (`native-shell/setup-nsh@v1`), `pnpm install --frozen-lockfile`,
   `scripts/generate.ts`, then
   `pnpm run tsx -- scripts/package-macos.ts --arch <arch>`
   (unsigned: no `--sign`, no secrets). Xcode CLT is preinstalled on
   GitHub macOS runners — do not install it. Note in a comment that
   `--arch universal` builds both slices with the prebuilt runtime
   for a TSX app (no Rust target needed); if the real run proves a
   Rust target is required, add `rustup target add
   x86_64-apple-darwin` then — do not pre-emptively add it.
2. Smoke-validate in the job: exactly one
   `release/syncdoodad-*-macos-<arch>.zip`; `ditto -x -k` it into a
   temp dir (or `unzip -l`) and assert `<Name>.app/Contents/Info.plist`
   + `Contents/MacOS/<Name>` + `Resources/nsh/bundle.nshc` are
   present; `file` on the extracted executable; `sha256sum -c
   SHA256SUMS` from `release/`. Keep it structural — no GUI launch.
3. Upload artifact `syncdoodad-macos-<arch>` with
   `release/syncdoodad-*-macos-<arch>.zip` + `release/SHA256SUMS`
   (`if-no-files-found: error`).
4. `publish` needs `[build, build-linux, build-macos]`; update its
   header comments and the workflow's top comment (Windows + Linux +
   macOS, unsigned; signing/notarisation/Mac App Store `.pkg`
   deferred — no Apple credentials exist in CI).
5. Validate YAML (`prek`'s `check-yaml` / `actionlint` if available
   locally — at minimum `python -c "import yaml"` or prek).

## Definition of Done
- Workflow is valid YAML; `build-macos` job + `publish` dependency
  wired; comments no longer say macOS packaging is absent.
- `prek run --all-files` passes. Commit. (Real macOS CI run happens
  on the next tag/manual dispatch — record that honestly; do not
  trigger a release.)
