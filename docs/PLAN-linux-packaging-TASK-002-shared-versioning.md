# TASK-002 — Extract shared combinatorial versioning into `scripts/versioning.ts`

## Objective
Remove the duplication risk between `package-windows.ts` and the new
`package-linux.ts` by moving the shared versioning helpers out of
`package-windows.ts` into one module both scripts import.

## Context
`scripts/package-windows.ts` exports `computeCombinatorialVersion`,
`parseReleaseVersion`, `BUILD_MAJOR_MINOR_STRIDE`,
`MAX_PATCH_EXCLUSIVE` and (unexported) `readMajorMinor` /
`derivePackageVersion` / `readJsonObject` / `requireStringField`.
`test/pipeline-package-windows.test.ts` imports
`computeCombinatorialVersion` and `parseReleaseVersion` from
`../scripts/package-windows.js`. The Linux script needs the same
derivation: major/minor from `dist/release.json`, patch =
`git rev-list --count HEAD`, `--app-version` = `major.minor.<patch>`,
`--build` = `((major * 100) + minor) * 10000 + patch`.

## Work
- Create `scripts/versioning.ts` containing, moved verbatim where
  possible: `CombinatorialVersion`, `computeCombinatorialVersion`,
  `parseReleaseVersion`, `BUILD_MAJOR_MINOR_STRIDE`,
  `MAX_PATCH_EXCLUSIVE`, `readJsonObject`, `requireStringField`,
  `readMajorMinor`, `readAppName`, `derivePackageVersion` (and a
  `derivePackageVersion` result type), plus `GitRunner` re-export or
  import from `generate.ts` exactly as `package-windows.ts` does today.
  Export everything `package-windows.ts` and `package-linux.ts` need.
- Refactor `scripts/package-windows.ts` to import from
  `./versioning.js` and delete the moved code. Re-export
  `computeCombinatorialVersion` / `parseReleaseVersion` from
  `package-windows.ts` (thin `export { ... } from "./versioning.js"`)
  ONLY if that keeps the existing test file untouched; otherwise update
  the test import — prefer keeping the test file untouched.
- No behaviour change: same error messages, same bounds, same math.

## Definition of Done
- `pnpm run check` and `pnpm test` pass (Windows test suite unchanged
  in behaviour).
- `grep` shows exactly one definition of `computeCombinatorialVersion`
  in `scripts/`.
- `pnpm run lint` passes.
