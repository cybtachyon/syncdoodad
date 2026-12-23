# Testing

Every gate must pass before a task is committed. Use **pnpm only**
(`pnpm-lock.yaml` is the one lockfile).

```powershell
pnpm install --frozen-lockfile
pnpm run check      # tsc --noEmit
pnpm test           # node:test via tsx: tsx --test "test/**/*.test.ts"
pnpm run lint       # eslint .
prek run --all-files
cargo test --manifest-path ext/Cargo.toml   # Rust ext/ crate
nsh test                                    # NSH host tests (needs nsh 0.10.1)
nsh test plugins/wow/settings.test.tsx      # plugin settings view tests
```

`pnpm run tsx -- scripts/verify.ts --strict` runs the preflight
(Node ≥ 22, git, `tsc`, the test suite, `cargo test` when cargo is
present, `prek`) and turns warnings into failures — the CI release
`verify` job uses it.

## How the layers map

| Layer | Runner | What it proves | How |
| --- | --- | --- | --- |
| Headless worker | `pnpm test` (`node:test` via `tsx`) | Core primitives, Lua surgeon, Syncthing client/supervisor, watchdog/supervisor engine, WoW plugin, CLI, pipeline scripts | Fixture WoW trees in `tmpdir`, in-process stub Syncthing HTTP server (`test/helpers/syncthing-stub.ts`), fake clocks and fake process sources. No real WoW install, no real Syncthing binary. |
| CLI integration | `pnpm test` (`test/cli.integration.test.ts`) | The real CLI entry point, spawned as a child process via `tsx`: fixture tree A → `extract` → staging copy → inject into fixture tree B (newer Auctionator applied, local ElvDB movers kept) | Subprocess spawn; same fixture helpers. |
| Rust `ext/` | `cargo test` (std-only, offline-safe) | `nshm:saves` path jail + atomic writes, `nshm:lua` table surgeon, `nshm:machine` fingerprint | Unit tests plus shared golden fixtures from `test/fixtures/lua/` via `include_str!` — the same fixtures the TS Lua tests use, so the two implementations cannot silently drift. |
| NSH host UI | `nsh test` (headless QuickJS, NSH 0.10.1) | `app/App.test.tsx`: plugin list / Syncthing status / last sync, flavor toggle, window close hides without quitting. `plugins/wow/settings.test.tsx`: Class A/B badges, machine-ignore summaries, flavor/add-on/Config.wtf toggles | `import { expect, open, test } from "nsh/test"`. Bare `nsh test` discovers only `app/**`; the plugin test must be run explicitly (CI runs both, unguarded — a failure fails CI). |

`nsh test` is the headless QuickJS test runner, not a GUI launch.
NSH 0.10.1 was installed and `nsh test` (3 app + 4 settings tests)
passed locally during TASK-010; CI installs it via
`native-shell/setup-nsh@v1` on every push/PR. If the CLI is not on
`PATH` in a local shell, run the other gates and let CI be the
`nsh test` gate — do not claim a local `nsh test` pass you did not
run.

## Fixture approach

- **WoW** — `test/helpers/wow-fixture.ts` builds realistic install
  trees in `tmpdir()`: flavors, `WTF/Account/*/SavedVariables`
  (account-wide and per-character), `Interface/AddOns/*/*.toc`
  (Auctionator, ElvUI, Bartender4, VuhDo, plain and `X-SyncDoodad-Class`
  add-ons), `Config.wtf`, plus decoys (`Cache/`, `Logs/`, add-on
  code) that must never be staged. Tests never claim a real WoW
  install.
- **Syncthing** — an in-process `node:http` stub implementing the
  REST surface used (`/rest/system/status`, `/rest/config`,
  `/rest/config/folders/<id>`, `/rest/events`). Supervisor spawn
  tests use an injected spawner, never a real binary.
- **Engine** — fake `ProcessSource` and fake clocks; no wall-clock
  or real-process reads inside engine modules.
- **Pipeline** — `test/pipeline-*.test.ts` build real archives
  into temp dirs and verify layout, `SHA256SUMS`, and
  checksum-before-extract rejection for Syncthing bundling (local
  HTTP fixture server).

One test is conditionally skipped by design: the symlink-escape
test in `test/paths.test.ts` skips when the host does not permit
symlink creation (observed on Windows). It is a skip, not a failure.

## Manual two-machine verification checklist

Not automated and not run by CI — the maintainer performs this
against a real release. It is the only proof of end-to-end
Syncthing behaviour.

1. Build or download the release on both machines (unsigned
   `syncdoodad-0.1.0-<os>-<arch>.zip` / `.tar.gz`); verify
   `SHA256SUMS`; confirm Node.js ≥ 22 and Syncthing on `PATH`
   (or a `BUNDLE_SYNTCHING=1` build with `syncthing/` present).
2. On each machine, run `node syncdoodad.mjs doctor --wow-dir <path>`
   and confirm the installed flavors and add-ons are listed and
   `machineId` differs between machines.
3. Pair the two machines' Syncthing devices and share the staging
   folder (`<app_data>/staging/wow`, folder id `wow`). Confirm the
   live `WTF/` folders are **not** Syncthing folders.
4. Start `node syncdoodad.mjs watch` on both machines. Confirm the
   single-instance lock refuses a second `watch` on the same
   machine.
5. On machine A: quit WoW, run an Auctionator scan, quit WoW.
   Confirm `watch` extracts after ~3 s and the staging folder
   syncs to B.
6. On machine B: confirm the newer `Auctionator.lua` is injected
   (check `watch` output / `inject` counts) and that an older
   re-sync is silently dropped (`staleDropped`), not applied.
7. Move a UI element / change monitor layout on B (ElvUI mover),
   sync from A, and confirm B keeps its local mover while other
   ElvDB values update. Repeat with `Config.wtf` `gxResolution`:
   B keeps its own resolution.
8. Induce a conflict (edit the same file on both machines while
   both are offline) and confirm `.sync-conflict-*` artifacts are
   cleaned up after the Class A inject resolves.
9. Kill the `watch` process hard (task manager / `kill -9`).
   Confirm no orphaned `syncthing` process survives holding locks.
10. Stop WoW while a sync is in flight, then start WoW: confirm
    the folder pauses immediately on launch.

Record the result (date, OSes, Syncthing version) in the release
notes or a follow-up issue; until then, two-machine sync is
**unverified** even though every layer above is tested.
