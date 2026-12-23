# TASK-006 — Syncthing sidecar supervisor + REST client

## Objective
Isolated Syncthing child process on an ephemeral loopback port, driven by
REST (not `config.xml` polling) with event-stream state, and orphan-safe
shutdown.

## Work (under `src/syncthing/`)
- `client.ts`: `SyncthingClient` over injectable `fetch`:
  `getConfig()`, `setFolderPaused(folderId, paused)` via
  `PATCH /rest/config/folders/<id>`, `getEvents(since, timeout)` long-poll
  on `/rest/events`, `getSystemStatus()`. Base URL + `X-API-Key` header
  from parsed config. Errors typed (`SyncthingHttpError` with status).
  Event normalization: `FolderCompletion`, `ItemFinished`, `ConfigSaved`,
  `FolderSummary` → internal `SyncEvent` union; unknown types passed
  through as `{ type: "unknown", raw }`, never dropped silently.
- `config-parse.ts`: parse `config.xml` (`<gui><address>127.0.0.1:PORT</
  address><apikey>…` and `<folder id=…>`) — first-boot fallback only;
  runtime state comes from events, per architecture.
- `supervisor.ts`: spawn `syncthing --no-browser
  --home=<appData>/syncthing --gui-address=127.0.0.1:0` via injectable
  spawner; wait for `config.xml` to appear, parse port+key, health-check
  `/rest/system/status`. Orphan prevention: Unix `detached: true` +
  `process.kill(-pid, "SIGKILL")` on shutdown; Windows spawn with
  `CREATE_NEW_PROCESS_GROUP` and `taskkill /T /F` fallback, with a code
  comment that the Rust host enforces a Win32 Job Object with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (cannot be done from Node) — the TS
  supervisor must still attempt tree kill. `stop()` idempotent.
  `ensureFolder(id, path, label)` — idempotent config folder creation via
  REST `PUT /rest/config` merge (read-modify-write, preserve other
  folders/devices).
- Tests: in-process `node:http` stub implementing status/config/events;
  spawn tests use a fake `syncthing` script (Node) writing a config.xml
  and serving HTTP, or an injected spawner — never a real Syncthing binary.

## Definition of Done
Tests: pause/unpause PATCH shape, event normalization, config.xml parsing
(ephemeral port + apikey), supervisor start→health→stop kills child,
idempotent `ensureFolder`. No test requires a real Syncthing binary.
Gates pass. Committed.
