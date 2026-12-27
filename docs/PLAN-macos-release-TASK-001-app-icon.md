# TASK-001 — Add app icon and wire `nsh.json`

## Objective
Give the app a real icon so every platform format ships one: Linux
formats get `<id>.png` named by the `.desktop` `Icon` key (today
`nsh.json` sets no icon, so builds may ship none — see the README
tar.gz caveat), macOS gets `AppIcon.icns` via `sips`, Windows gets an
embedded exe icon.

## Work
1. Create `assets/icon.png`: a square 1024×1024 PNG. Simple, legible
   sync motif (e.g. two curved arrows forming a cycle) on a solid /
   rounded-square background that reads at 16px and 1024px. One-off
   generation locally (Python+PIL is available on this machine, or a
   Node/zlib PNG writer); do **not** commit a generator script.
2. Add `"icon": "assets/icon.png"` to `nsh.json` (top level, relative
   to `nsh.json`). No per-platform icon object — one PNG serves all
   platforms in NSH 0.10.1. **Approved: also add
   `"macos": { "activationPolicy": "accessory" }`** (menu-bar/tray
   app, `LSUIElement`, no Dock icon; written by `nsh package` into
   `Info.plist` + `app.json`). No other `macos` keys.
3. If the questionnaire approves README/CHANGELOG scope, update the
   README tar.gz install snippet that currently says "nsh.json
   currently sets no icon" (defer detailed doc sync to TASK-007 if
   simpler; do not duplicate work — coordinate: TASK-007 owns README).

## Definition of Done
- `assets/icon.png` exists, is a valid PNG, exactly 1024×1024, and
  is visually a recognisable sync icon (spot-check by reading it).
- `nsh.json` parses, `"icon"` points at an existing file; no other
  `nsh.json` behaviour changed (except the approved
  `macos.activationPolicy: "accessory"`).
- `pnpm run check`, `pnpm test`, `pnpm run lint`, `prek run --all-files`
  all pass. Commit.
