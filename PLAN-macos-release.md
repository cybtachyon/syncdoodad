# macOS native packaging, app icon, and doc sync

Objective: make the release story truthful and complete — sync
`AGENTS.md` and `docs/architecture.md` (and `README.md`) with the
already-shipped Windows + Linux packaging, add a real app icon so
Linux formats ship a launcher icon (and macOS/Windows get one too),
gitignore the pre-existing untracked `.idea/*.xml` files, and add
native macOS build/packaging (`scripts/package-macos.ts` + a
`build-macos` job in `.github/workflows/release.yml`) following the
pinned NSH 0.10.1 `nsh package --target macos` model researched
from https://nsh.dev/docs/macos/ and
https://nsh.dev/docs/packaging/#macos (0.10.1 versions).

Key facts established during planning: NSH pinned at 0.10.1;
`nsh package --target macos` writes `<Name>.app` (unsigned without
`--sign`; `--sign -` ad hoc; certificate identity adds Hardened
Runtime + timestamp), `--arch arm64|x86_64|universal`; no dmg/zip
format in 0.10.1, so the downloadable archive is made afterwards
with `ditto -c -k --keepParent <Name>.app`; macOS minimum 14.0;
`nsh.json` `"icon"` (square PNG, ideally 1024×1024) becomes
`AppIcon.icns` and Linux `<id>.png`. The app is a TSX app, so macOS
packaging needs no Rust toolchain; a real macOS build cannot run on
the Windows dev machine — macOS CI is the gate. Mirror
`scripts/package-windows.ts` / `scripts/package-linux.ts` (injected
platform/runner, `scripts/versioning.ts`, `writeSha256sums`).
`nsh.json` currently has no `"icon"` / `"macos"` section.
Untracked pre-existing files: `.idea/jsLibraryMappings.xml` and
`.idea/jsonSchemas.xml`. Python 3.13 + PIL is available locally for
one-off icon rasterisation; do not commit a Python/Bash pipeline
script for it.

## Verification guidelines

- Every task's Definition of Done is met and committed before the
  next task starts; never claim a subsystem is implemented until its
  tests pass and the commit lands.
- Gates before each commit (as applicable): `pnpm run check`,
  `pnpm test`, `pnpm run lint`, `prek run --all-files`. Rust tasks:
  `cargo test`; NSH host tasks: `nsh test` (local Windows run is
  valid for host tests; it is NOT a macOS package build).
- macOS packaging logic is verified on Windows only via fake
  `CommandRunner`/`gitRun`/`platform: "darwin"` injection, exactly
  like the Linux/Windows packagers. Record honestly that no real
  `nsh package --target macos` ran on this machine; the macOS CI job
  is the real-build gate.
- No `any` in shipped `scripts/` code; LF line endings; no secrets,
  no Developer ID / notarisation credentials in the repo or workflow.
- Do not push a `v*` tag or publish a release as part of this work.

## Answers (recorded 2026-12-27)

1. macOS architecture: **`universal`** — single `macos-latest` job,
   `--arch universal`.
2. Signing in CI: **unsigned** — no `--sign`, no secrets; script
   still supports `--sign` for local signed builds; Gatekeeper
   warning on other Macs documented; notarisation deferred.
3. Published macOS artifact: **zip of the .app only**
   (`syncdoodad-<version>-macos-universal.zip` via `ditto`); no
   `.tar.gz` updater archive (0.10.1 unsigned builds have none).
4. `macos.activationPolicy`: **set `"accessory"`** in `nsh.json`
   (menu-bar/tray app, `LSUIElement`, no Dock icon).
5. Doc scope: **yes** — `README.md` and `CHANGELOG.md` [Unreleased]
   in addition to `AGENTS.md` / `docs/architecture.md`.

## Tasks

### Phase 1 — Foundations: icon and ignore hygiene

 - [x] [TASK-001-app-icon](./docs/PLAN-macos-release-TASK-001-app-icon.md)
 - [x] [TASK-002-idea-gitignore](./docs/PLAN-macos-release-TASK-002-idea-gitignore.md)

### Phase 2 — macOS packaging script

 - [ ] [TASK-003-package-macos-script](./docs/PLAN-macos-release-TASK-003-package-macos-script.md)
 - [ ] [TASK-004-package-macos-tests](./docs/PLAN-macos-release-TASK-004-package-macos-tests.md)
 - [ ] [TASK-005-refactor-packaging](./docs/PLAN-macos-release-TASK-005-refactor-packaging.md)

### Phase 3 — CI and documentation

 - [ ] [TASK-006-release-workflow-macos](./docs/PLAN-macos-release-TASK-006-release-workflow-macos.md)
 - [ ] [TASK-007-doc-sync](./docs/PLAN-macos-release-TASK-007-doc-sync.md)
 - [ ] [TASK-008-final-verification](./docs/PLAN-macos-release-TASK-008-final-verification.md)

Dependencies: TASK-001 before TASK-003 (icon validation) and
TASK-007; TASK-002 independent; TASK-003 before TASK-004 and
TASK-005; TASK-004 before TASK-005; TASK-005 before TASK-006;
TASK-006 before TASK-007; TASK-007 before TASK-008. TASK-001 and
TASK-002 may run in either order relative to each other.
