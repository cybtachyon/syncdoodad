# TASK-009 — Final verification and handoff check

## Objective
Confirm the whole turn is green on the Windows dev host and report
honestly what was and was not proven.

## Work
- Run the full gate set: `pnpm install --frozen-lockfile`,
  `pnpm run check`, `pnpm test`, `pnpm run lint`,
  `prek run --all-files`, `cargo test --manifest-path ext/Cargo.toml`
  (only if any `ext/**` file was touched — otherwise note it was not
  touched).
- `git status --short`: only intended files changed; no
  `package-lock.json`, no stray `.nsh/out` or `release/` artifacts,
  no planning files left behind except the ones the parent agent is
  about to clean up.
- Spot-check: `nsh package --help` still reports the pinned 0.10.1
  formats used; `scripts/package-linux.ts --help` and
  `scripts/package-windows.ts --help` print; `release.yml` parses.
- Record in the handoff: Linux `nsh package` / AppImage / Flatpak /
  deb / RPM / Arch builds were NOT executed on this Windows host —
  they are proven by fake-`nsh` tests here and by the
  `ubuntu-24.04` / `ubuntu-24.04-arm` CI jobs on push. Do not claim
  a real Linux build, GUI launch, or store submission happened.

## Definition of Done
- All gates above pass (or a failure is fixed and re-run).
- `git status` is clean apart from the turn's intended commits.
- Handoff states the CI-only status of real Linux builds plainly.
