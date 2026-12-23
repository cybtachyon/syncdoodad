# TASK-011 — CLI + headless worker

## Objective
A runnable `syncdoodad` entry point (tsx) that works today without the NSH
GUI: discover, extract, inject, one-shot sync against staging, and a
watching supervisor loop — the same code paths the NSH host will drive.

## Work
- `src/cli.ts` + `scripts/cli.ts` thin entry (`npm run tsx -- scripts/cli.ts …`):
  - `doctor [--wow-dir <path>] [--json]`: reports node version, syncthing
    binary on PATH, discovered flavors/add-ons, app-data + staging paths,
    machineId. Exit 0 if ≥1 flavor found, 2 otherwise.
  - `detect [--wow-dir]`: print discovered installs + add-ons as JSON.
  - `extract [--wow-dir] [--app-data]`: run WoW extract into staging,
    print per-file results (written/skipped/stale).
  - `inject [--wow-dir] [--app-data]`: run WoW inject from staging
    (snapshot first), print applied/dropped/merged counts.
  - `sync-once`: extract → (optional local folder copy when Syncthing
    absent: `--local-sync <peer-staging>` copies staging trees to simulate
    a peer for testing) → inject. Explicitly a testing/offline path; the
    real path is Syncthing.
  - `watch`: acquire single-instance lock, start Syncthing supervisor if
    `syncthing` found (else warn and continue with local staging only),
    run watchdog + supervisor until SIGINT/SIGTERM; clean shutdown.
  - Global flags: `--config <path>` (JSON config: wowDir, appData,
    syncthingPath, debounceMs, settings), `--json`, `--verbose`.
  - Exit codes: 0 ok, 1 usage error, 2 not found / not running, 3 sync
    error. All errors printed to stderr as `error[<code>]: <msg>`.
- Config loading: defaults under OS app-data (`%APPDATA%/SyncDoodad` on
  Windows, `~/.local/share/syncdoodad` on Linux), never in the repo.
- Integration test `test/cli.integration.test.ts`: build fixture WoW tree
  A, extract, copy staging to a peer dir, build fixture tree B (older
  Auctionator + different ElvDB movers), inject into B, assert B got
  newer Auctionator and kept local movers. Spawn the CLI via tsx as a
  child process (injectable for tests).

## Definition of Done
All commands behave per spec on fixtures; integration test passes; help
text (`--help`) lists every command. Gates pass. Committed.
