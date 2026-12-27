# TASK-001 — Add `store` + `linux.flatpak` metadata to `nsh.json`

## Objective
Give `nsh package --target linux` the metadata its deb/RPM/AppImage/Flatpak
formats read (description, homepage, license, maintainer/developer,
categories, archive URL) and the tray finish-arg Flatpak needs.

## Context
- `nsh.json` currently has no `icon`, `store`, or `linux` section.
- Per https://nsh.dev/docs/packaging/#debian-and-rpm-packages the deb/RPM
  description, homepage, license and maintainer come from the `store`
  section; per https://nsh.dev/docs/publish/#publish-to-flathub the
  Flathub listing uses `store.locales.en-US.subtitle` (≤ 35 chars, no
  trailing period), `description`, `keywords`, and `store.linux`
  (`license`, `developer`, `categories`, `screenshots`, `archiveUrl`).
- A tray app needs `--talk-name=org.kde.StatusNotifierWatcher` in
  `linux.flatpak.finishArgs` (docs example for tray icons).
- No icon file exists in the repo: do NOT fabricate one. Leave `icon`
  unset and note the default-icon behaviour in the README task (TASK-008).

## Answers from questionnaire
- Developer `Derek Reese`, homepage
  `https://github.com/cybtachyon/syncdoodad`, license `MPL-2.0`,
  categories `["Utility"]`, `archiveUrl`
  `https://github.com/cybtachyon/syncdoodad/releases/download/v{version}/Sync%20Doodad.tar.gz`.

## Work
Edit only `nsh.json`, preserving all existing keys/order as far as
possible. Add:
- `store.locales["en-US"]`: `name` ("Sync Doodad"), `subtitle`
  (≤ 35 chars, no trailing period, e.g. "Sync game saves via Syncthing"),
  `description` (a few sentences, staging-only / WoW-first / Syncthing),
  `keywords` (comma-separated string), `marketingUrl` (homepage).
- `store.linux`: `license: "MPL-2.0"`, `developer`, `categories:
  ["Utility"]`, `archiveUrl` using the `{version}` placeholder and the
  GitHub Release URL from Q6. Do not invent a `screenshots` URL — none
  exists; if `nsh package --format flatpak` needs one it will warn, and
  that is recorded, not papered over with a fake URL.
- `linux.flatpak.finishArgs`: include
  `["--share=ipc", "--socket=wayland", "--socket=fallback-x11",
  "--device=dri", "--talk-name=org.kde.StatusNotifierWatcher"]`
  (network is in the docs' default finishArgs; check the docs' default
  list and do not drop anything the app needs for loopback Syncthing
  REST — if in doubt, keep the documented default set plus the
  StatusNotifierWatcher talk-name).

## Definition of Done
- `nsh.json` parses as JSON; all pre-existing keys unchanged.
- Subtitle length ≤ 35, no trailing period; license is `MPL-2.0`.
- `pnpm run check` passes.
