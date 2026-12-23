# TASK-014 — Docs & changelog bring-up-to-date

## Objective
Docs must describe what actually shipped, not the aspirational design.

## Work
- `docs/architecture.md`: add a "Status" section marking each subsystem
  Implemented / Partial / Deferred (cloud plugins, Dark Souls, NSH tray
  window-close interception, Rust `nshm` binding, Job Object enforcement
  in the Rust host, Ed25519 signing). Correct any claim the code does not
  honour (e.g. if `nshm:lua` is TS-reference + Rust mirror rather than a
  live QuickJS binding, say so). Keep the original design text intact
  where it still describes intent.
- `README.md`: keep the "fast, native app… sync save games" claim, but
  mark features accurately: WoW (implemented, incl. Auctionator), other
  games + Google Drive/OneDrive/ProtonDrive as Roadmap/Deferred, add
  Quick Start (`pnpm install`, `npm run tsx -- scripts/cli.ts doctor`,
  `watch`), development/test commands, and a "What is in a release"
  section. Do not claim Dark Souls or cloud support.
- `docs/wow-plugin.md` (new): flavors, add-on discovery, Class A/B rules
  with concrete examples (Auctionator, ElvUI, Bartender4, VuhDo,
  Config.wtf `gx*`), machine overrides, staging layout, troubleshooting
  (`.sync-conflict-*`, stale drops).
- `docs/testing.md` (new): how tests map to the NSH testing docs
  (`nsh test` headless for TSX, `cargo test` for ext, node:test for the
  worker), how to run each gate, fixture approach, and the manual
  two-machine verification checklist the user will perform (install
  release on two machines, Auctionator scan, UI tweaks, exit, check sync).
- `CHANGELOG.md`: `0.1.0` entry listing what shipped + deferred.

## Definition of Done
No doc claims an unimplemented feature as shipped; README quick start
actually works when followed. Committed.
