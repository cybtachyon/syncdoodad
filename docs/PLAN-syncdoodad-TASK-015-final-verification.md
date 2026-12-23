# TASK-015 — Final verification & GitHub release attempt

## Objective
Prove the definition of done as far as this environment allows, then
attempt the real GitHub release.

## Work
1. Clean tree: `prek run --all-files`, `npm run check`, `npm test`,
   `npm run lint`, `cargo test`, `scripts/verify.ts --strict` (if cargo
   and prek are installed locally; otherwise CI-only gates are reported
   as such).
2. Fresh release build: `npm run tsx -- scripts/generate.ts`,
   `compile.ts`, `build-release.ts` → `release/` artifacts + SHA256SUMS;
   verify checksums; smoke-test the built bundle on fixture trees
   (doctor → extract → inject round-trip).
3. Commit everything; push `main`.
4. Create and push tag `v0.1.0` (only if the questionnaire answer permits
   it) and watch the release workflow: poll the Actions API / `gh` if
   available, otherwise open the workflow run URL and report its state.
   A green `publish` job with uploaded assets is the only acceptable
   "release generated" claim. If push/auth/network fails, stop, report
   the exact error, and do NOT claim a release exists.
5. If the workflow fails: fix, commit, and re-run (prefer re-dispatch via
   `workflow_dispatch` with the same tag only if the workflow supports
   re-creation; otherwise bump the patch tag and document why).

## Definition of Done
All local gates green; release artifact verified locally; `main` pushed;
either a green GitHub Release for `v0.1.0` is observed (report its URL)
or a concrete, diagnosed blocker is reported. Committed.
