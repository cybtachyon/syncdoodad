# TASK-012 — Pipeline scripts (standalone TypeScript in `./scripts`)

## Objective
Every release-pipeline step as a standalone TS script runnable with
`npm run tsx -- scripts/<name>.ts`; the workflow (TASK-013) calls only
these plus trivial one-liners.

## Work
- `scripts/generate.ts`: reads `package.json` version + `git describe`
  (fallback: package version), writes `dist/release.json`
  `{ version, tag, commit, builtAt, platform, arch, license: "MPL-2.0" }`
  and `dist/RELEASE-NOTES.md` from `CHANGELOG.md` (section for the version
  or `Unreleased`, else "See CHANGELOG.md"). `--version` / `--tag`
  overrides; fails if CHANGELOG has no matching section and `--allow-no-notes`
  not given.
- `scripts/compile.ts`: runs `tsc -p tsconfig.build.json` (child process,
  propagate exit code), then bundles `src/cli.ts` + `plugins/wow` worker
  into a single `dist/syncdoodad.mjs` using Node's built-in
  `node:module`? NO — use `esbuild` as a dev dependency (single-file,
  platform-neutral, QuickJS-compatible subset is not required for the
  Node worker) OR plain tsc emit + a launcher. Prefer esbuild and state
  the choice; assert the bundle runs (`node dist/syncdoodad.mjs --help`).
  Also emits `plugins/wow/manifest.json` from the manifest module.
- `scripts/build-release.ts`: assembles `release/syncdoodad-<version>-<os>-<arch>/`
  containing the compiled worker, plugin manifest, `README.txt` (install
  + first-run instructions), `release.json`, LICENSE. Creates
  `.zip` (Windows) / `.tar.gz` (others) via a small cross-platform
  archiver implemented with Node built-ins where possible
  (`node:zlib` + manual tar writer; zip via `fflate` dev dep if manual zip
  is disproportionate — pick one, justify). Writes `release/SHA256SUMS`
  covering every artifact. Options: `--os --arch --out-dir
  --bundle-syncthing` (when set, download the official Syncthing release
  for that os/arch, verify against upstream `.sha256` BEFORE extracting,
  place under `syncthing/`; fail the build on checksum mismatch, never
  ship unverified binaries).
- `scripts/verify.ts`: preflight for CI/local: node ≥22, git, tsc check,
  test suite, `cargo test` if `ext/` present and cargo available (warn,
  not fail, if cargo missing locally; CI always has it), `prek run
  --all-files` if prek available. `--strict` turns warnings into failures
  (CI uses `--strict`).
- `scripts/syncthing-fetch.ts`: the download/verify logic extracted from
  build-release so it is unit-tested with a local HTTP fixture server.
- Unit tests for generate (CHANGELOG parsing), build-release (artifact
  layout + SHA256SUMS), syncthing-fetch (checksum mismatch rejects).

## Definition of Done
`npm run tsx -- scripts/generate.ts`, `compile.ts`, `build-release.ts`,
`verify.ts` all succeed locally and produce a real release zip/tar.gz in
`release/` with matching SHA256SUMS. Tests pass. Committed.
