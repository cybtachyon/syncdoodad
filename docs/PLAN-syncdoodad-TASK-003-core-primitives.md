# TASK-003 — Core primitives

## Objective
The small, heavily-tested primitives every later module depends on.

## Work (under `src/core/`)
- `paths.ts` — `JailedFs`-style path jail: `resolveWithin(root, relative)`
  rejects absolute paths, `..` escapes, NUL bytes; `canonicalize` via
  `fs.realpath` when the target exists (symlink-escape rejection); throws
  `PathEscapeError` (code `ERR_PATH_ESCAPE`). Roots are logical names
  (`wow_wtf`, `staging`, `app_data`) mapped in a `RootRegistry`.
- `atomic.ts` — `atomicWriteFile(path, data)`: write to
  `<path>.tmp-<pid>-<rand>` in the SAME directory, fsync file, `rename`
  over target, cleanup temp on failure. Also `atomicWriteJson`.
- `lock.ts` — `SingleInstanceLock`: exclusive-create lock file containing
  `{pid, startedAt, hostname}`; stale detection by pid liveness
  (`process.kill(pid, 0)`) and age; `acquire()` throws `AlreadyRunningError`
  if live. `Mutex` (async, FIFO queue) for per-plugin inject serialization.
- `machine.ts` — `MachineContext`: `machineId` = SHA-256 hex (first 16
  chars) of `hostname|platform|arch|SYNC_DOODAD_MACHINE_ID` (env override
  wins, for tests/devices sharing a host); `monitorCount`, `primaryResolution`,
  `uiScale` read from env (`SYNC_DOODAD_MONITORS`, `SYNC_DOODAD_RESOLUTION`,
  `SYNC_DOODAD_UI_SCALE`) with platform fallbacks; never throws.
- `time.ts` — injectable `Clock` (`now()`, `setTimeout`/`sleep` with
  fake-clock support), `debounce(fn, ms, clock)` used by the watchdog's
  3 s exit debounce.
- `errors.ts` — shared error classes with stable `code` strings.

All take injectable dependencies (fs functions / clock) where tests need
determinism; no module-level singletons that tests cannot reset.

## Definition of Done
Unit tests cover: `..` and symlink escape rejection, absolute-path
rejection, atomic write leaves no temp files on success/failure, lock
stale-vs-live, mutex FIFO ordering, machineId determinism + env override,
debounce coalescing on fake clock. `npm run check && npm test && npm run
lint` pass. Committed.
