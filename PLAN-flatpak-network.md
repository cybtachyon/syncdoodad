# Fix Flatpak `--network` build failure

Objective: Diagnose and resolve the Linux Flatpak build failure
`error: Unknown option --network`.

## Diagnosis (preliminary)

- `nsh.json` `linux.flatpak.finishArgs` contains bare `"--network"`.
- NSH 0.10.1 copies `finishArgs` verbatim into the generated Flatpak
  manifest `finish-args` (docs: `linux.flatpak.finishArgs` "Replaces
  the sandbox permissions. Default: Wayland with X11 fallback, IPC,
  the GPU and the network"). `flatpak build-finish` / `flatpak-builder`
  rejects unknown options.
- Flatpak's network permission is `--share=network`, not `--network`.
  The other entries (`--share=ipc`, `--socket=wayland`,
  `--socket=fallback-x11`, `--device=dri`,
  `--talk-name=org.kde.StatusNotifierWatcher`) are valid finish-args.
- No other code passes `--network`: `scripts/package-linux.ts` only
  runs `nsh package --target linux --format flatpak`; the bad string
  originates solely in `nsh.json` (added in 8af5580).

## Verification guidelines

- `pnpm run check` (tsc --noEmit) if TypeScript is touched.
- `pnpm test` (node:test via tsx) — at minimum the nsh.json test file.
- `pnpm run lint` if TypeScript is touched.
- `nsh.json` remains valid JSON; no other finish-arg changes.
- A real `nsh package --format flatpak` cannot run on this Windows dev
  machine (Linux + flatpak-builder only); do not claim it ran.

## Open questions

1. Preserve explicit `finishArgs` with `--share=network`, or drop
   `finishArgs` entirely and rely on NSH defaults + tray talk-name?
   Answer: Replace `--network` with `--share=network` (preserve
   explicit list).
2. Add a regression test asserting valid finish-args in
   `test/nsh-identity.test.ts`? Answer: Yes.

## Tasks

Dependencies: TASK-001 -> TASK-002 -> TASK-003. Questionnaire first.

- [x] TASK-001 Fix `nsh.json`: replace `"--network"` with
  `"--share=network"` in `linux.flatpak.finishArgs`.
  Done when: grep shows no bare `--network` in `nsh.json` and
  `--share=network` present; JSON parses.
- [x] TASK-002 Add regression test for Flatpak finishArgs validity in
  `test/nsh-identity.test.ts` (must include `--share=network`, must
  not include bare `--network`, entries use known finish-arg forms).
  Done when: new test passes and fails on the old value.
- [x] TASK-003 Verify: run relevant test file, `pnpm run check`, and
  `pnpm run lint` (if applicable). Done when: all exit 0 and diff is
  only the fix + test.
