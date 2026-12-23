# TASK-010 — NSH host app + WoW settings view

## Objective
The NSH host shell (tray/status UI + window lifecycle per architecture)
and the on-demand WoW settings view, with headless `nsh test` coverage
per https://nsh.dev/docs/testing-and-trace/.

## Work
- `nsh.json`: name `Sync Doodad`, id `com.cybtachyon.syncdoodad`,
  version `0.1.0`, `build: 1`, `appearance: "system"`, capabilities
  restricted to what the host needs (from the sandbox docs):
  `application: true` (tray, quit mode), `homeDir: true`, `windows`
  kinds `["normal", "panel"]` max 2, `network` only loopback Syncthing
  REST (`127.0.0.1`, `localhost`). Declare `"rust": "./ext"` ONLY if the
  ext crate actually builds as an nshm with the installed nsh — otherwise
  omit and note the host build currently links the TS worker path; do not
  declare a Rust entry that breaks `nsh check`.
- `App.tsx`: root component listing installed plugins (WoW), Syncthing
  status, last sync result; close hides window / `Application.quit()` only
  via tray menu (window-close intercept documented — if the NSH API for
  close interception is not present in 0.10.1, implement quit-mode via
  `Application.setQuitMode` and document the gap). State via `signal`s;
  headless-testable with `nsh/test` `open("./App.tsx", { platform:
  "windows" })`.
- `plugins/wow/settings.tsx`: on-demand settings view rendering
  `WowSettings` from TASK-009: flavor toggles, add-on include/exclude,
  Class A/B badges, machine-ignore summary; emits `onChange` with
  validated settings. Pure logic (no direct fs/syncthing calls) so it is
  testable headless.
- `App.test.tsx` + `plugins/wow/settings.test.tsx` using
  `import { expect, open, test } from "nsh/test"`: renders plugin list,
  toggles a flavor, excludes an add-on, checks texts. Run with
  `nsh test` in CI; locally if the CLI installs. If `nsh` cannot be
  installed in this environment, the tests must still be present,
  syntactically valid TSX, and CI must be the gate — record that status
  honestly in the commit message.
- Retry NSH install (`$env:NSH_VERSION='v0.10.1'` on Windows) and, if it
  succeeds, run `nsh check` / `nsh test` locally and fix failures.

## Definition of Done
`nsh.json` validates; `App.test.tsx` and `settings.test.tsx` present and
passing under `nsh test` (CI at minimum). No raw fs/child_process in TSX.
Committed.
