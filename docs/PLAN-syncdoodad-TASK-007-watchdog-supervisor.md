# TASK-007 — Game process watchdog + supervisor engine

## Objective
The state machine that keeps live game folders out of Syncthing: pause on
launch, extract + unpause after a 3 s exit debounce, and inject incoming
syncs only while the game is stopped, serialized per plugin.

## Work (under `src/engine/`)
- `process-source.ts`: `ProcessSource` interface
  (`listProcesses(): Promise<ProcessInfo[]>`); `SysinfoProcessSource` via
  `ps`/`tasklist`? Prefer a dependency-free implementation: parse
  `ps -eo pid,comm,args` (Unix) and `tasklist /FO CSV` (Windows) through an
  injectable runner; a `FakeProcessSource` for tests. Match by executable
  basename (case-insensitive on Windows) and by configured patterns
  (`Wow.exe`, `WowClassic.exe`, `wine64-preloader`, `proton`/`steam` child
  heuristic: a `wine64-preloader` whose args contain the game path counts).
  Explicitly list matched PIDs in the result — no fuzzy substring matches
  on full command lines.
- `watchdog.ts`: polls (injectable interval/clock) a plugin's executable
  list; transitions `stopped → running` (pause folder immediately, via
  injected `pauseFolder`) and `running → stopped` (start 3 s debounce;
  if the process reappears within the window, cancel). On debounce expiry:
  run plugin `extract()`, then unpause. Debounce duration is a named
  constant `EXIT_DEBOUNCE_MS = 3000`, configurable in tests.
- `supervisor.ts`: owns plugins + Syncthing client; on `FolderCompletion` /
  `ItemFinished` for a staging folder while the game is NOT running:
  acquire per-plugin `Mutex`, snapshot target files to rolling `.bak`
  (keep last N=3, naming `<file>.bak` + timestamped archive? — define:
  `<file>.bak` newest + `<file>.bak.1..2` older, prune >3), run plugin
  `inject()`, release lock. If the game IS running, defer (re-check on next
  event / on exit). Per-plugin failure isolation: one plugin's error is
  logged and reported via an `onError` hook, never crashes others.
  `start()`/`stop()` cleanly stop timers and the Syncthing supervisor.
- `snapshot.ts`: `snapshotFile(path, maxBackups)` — copy via temp+rename,
  rotate `.bak.1/.bak.2`, no-op if source missing.

## Definition of Done
Tests with fake clock + fake processes: launch pauses immediately; exit
waits 3 s; re-launch inside debounce cancels extract; extract failure
leaves folder paused (no unpause); incoming event while running is
deferred, injected after exit; concurrent injects serialize; snapshot
rotation keeps ≤3. Gates pass. Committed.
