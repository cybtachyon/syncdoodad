# Sync Doodad — Implementation Plan

Objective: Implement Sync Doodad per `docs/architecture.md` and the claims in
`README.md`, as far as this turn's scope allows: a working World of Warcraft
plugin (all installed add-ons including Auctionator) syncing only through an
internal staging directory via Syncthing, a TS core + Rust `ext/` modules, prek
linting, a standalone-TypeScript release pipeline, and a GitHub Actions
workflow that generates a release. Cloud plugins (Google Drive/Git/OneDrive/
ProtonDrive) and Dark Souls I–III are deferred to future turns and must not be
stubbed as if finished.

## Reality constraints discovered during planning

- Repo is empty except `docs/architecture.md`, `README.md`, `AGENTS.md`,
  `mise.toml` (node 26.15.1, nsh 0.10.1, pnpm), and `.gitignore`.
- No WoW install exists on this machine, no Syncthing, no `gh`. Rust was
  installed during planning (rustup, 1.100); the NSH 0.10.1 download 404'd
  (retry with `v0.10.1`). Therefore "working" is proven against realistic
  fixture WoW trees + stub Syncthing, and NSH host tests run in CI where
  `native-shell/setup-nsh` installs the CLI.
- Per https://nsh.dev/docs/nshpkg/ Rust in `ext/` ships with the host app build
  and cannot be carried in a `.nshpkg`; per https://nsh.dev/docs/testing-and-trace/
  `nsh test` is the headless QuickJS test runner. Per
  https://nsh.dev/docs/sandbox-and-capabilities/ plugins get only declared
  capabilities; no raw `fs`/`child_process` in QuickJS workers.
- Architecture decisions to honour where feasible, with documented
  substitutions where the environment forces them (see task files):
  staging-only sync; 3 s exit debounce; pause on launch / unpause after
  extract; per-plugin mutex on inject; rolling `.bak` snapshots; atomic
  write-to-temp + rename; path-jailed `nshm:saves`; `nshm:lua` table surgeon
  with `extractKeys`/`patchKeys`; `nshm:machine` fingerprint; Class A
  latest-wins with `exportedAt` sidecar meta; Class B `machineIgnorePaths`
  merge; single-instance lock; Syncthing sidecar on `127.0.0.1:0` with
  process-group/Job-Object orphan prevention; MPL-2.0.

## Verification guidelines

- Every task: `npm run check` (tsc), `npm test` (node:test via tsx) and
  `npm run lint` pass locally before commit; Rust tasks also `cargo test`
  (std-only crate, offline-safe). NSH tasks: `nsh test` in CI (and locally
  if the CLI installs).
- WoW behaviour is proven only by fixture trees built by tests — never by
  claiming a real WoW install. Syncthing behaviour by an in-process stub
  HTTP server implementing the REST surface used.
- A task is done only when its Definition of Done in its task file is met
  and the work is committed. Do not mark `[x]` otherwise.
- Pipeline scripts are standalone TypeScript under `./scripts`, runnable as
  `npm run tsx -- scripts/<name>.ts` (the `tsx` npm script must invoke the
  `tsx` binary). No Python/Bash logic in the pipeline except trivial
  one-liners in the workflow itself.

## Open questions (answered in Step 4, answers recorded below)

1. Local WoW install path for manual verification? (Recommended: none — use
   fixture trees; the CLI `detect` command auto-discovers common install
   roots and `--wow-dir` overrides.)
2. Release signing / Syncthing bundling? (Recommended: unsigned `v0.1.0`
   first release; pipeline downloads and SHA-256-verifies the official
   Syncthing binary per platform when `BUNDLE_SYNTCHING=1`, otherwise ships
   the worker + plugin and requires Syncthing on PATH; Ed25519 `.nshpkg`
   signing deferred until a key exists — manifest declares the key id.)
3. Push a `v0.1.0` tag to trigger the real GitHub release from this session?
   (Recommended: yes, after all local gates pass; if push/auth fails, stop
   and report — do not fake a release.)
4. Package manager for CI? (Recommended: pnpm, per `mise.toml`; `npm run tsx`
   scripts must work under both npm and pnpm-installed `tsx`.)

## Answers (recorded during questionnaire)

- WoW path: user selected "Yes — I will provide the path" but no custom
  path was supplied in the answer. Proceed with fixture trees +
  auto-discovery of common install roots and `--wow-dir` override; if a
  path is supplied later, smoke-test `doctor`/`detect` against it.
- Release signing: unsigned v0.1.0, Syncthing on PATH by default;
  `BUNDLE_SYNTCHING=1` opts into verified bundling; Ed25519 `.nshpkg`
  signing deferred until a key exists.
- Push/tag: yes — push `main` and tag `v0.1.0` after all local gates
  pass (TASK-015), then verify the workflow's publish job.

## Tasks

### Phase 0 — Foundations

- [x] [TASK-001-scaffold](./docs/PLAN-syncdoodad-TASK-001-scaffold.md)
- [x] [TASK-002-prek-agents-license](./docs/PLAN-syncdoodad-TASK-002-prek-agents-license.md)
- [x] [TASK-003-core-primitives](./docs/PLAN-syncdoodad-TASK-003-core-primitives.md)

### Phase 1 — Sync engine

- [x] [TASK-004-lua-surgeon](./docs/PLAN-syncdoodad-TASK-004-lua-surgeon.md)
- [x] [TASK-005-rust-ext](./docs/PLAN-syncdoodad-TASK-005-rust-ext.md)
- [x] [TASK-006-syncthing-sidecar](./docs/PLAN-syncdoodad-TASK-006-syncthing-sidecar.md)
- [x] [TASK-007-watchdog-supervisor](./docs/PLAN-syncdoodad-TASK-007-watchdog-supervisor.md)
- [x] [TASK-008-refactor-review](./docs/PLAN-syncdoodad-TASK-008-refactor-review.md)

### Phase 2 — WoW plugin

- [x] [TASK-009-wow-plugin](./docs/PLAN-syncdoodad-TASK-009-wow-plugin.md)
- [ ] [TASK-010-nsh-host-settings](./docs/PLAN-syncdoodad-TASK-010-nsh-host-settings.md)
- [ ] [TASK-011-cli-worker](./docs/PLAN-syncdoodad-TASK-011-cli-worker.md)

### Phase 3 — Pipeline & release

- [ ] [TASK-012-pipeline-scripts](./docs/PLAN-syncdoodad-TASK-012-pipeline-scripts.md)
- [ ] [TASK-013-github-actions](./docs/PLAN-syncdoodad-TASK-013-github-actions.md)
- [ ] [TASK-014-docs-changelog](./docs/PLAN-syncdoodad-TASK-014-docs-changelog.md)
- [ ] [TASK-015-final-verification](./docs/PLAN-syncdoodad-TASK-015-final-verification.md)

## Dependencies

- 001 → all. 002 after 001. 003 before 004/006/007/009. 004 before 009 and
  005 (golden fixtures shared). 005 independent after 004 fixtures. 006
  before 007. 007 before 009/011. 009 before 010/011. 008 after 007
  (reviews tasks 001–007). 012 after 011. 013 after 012. 014 after 013.
  015 last (depends on all).
