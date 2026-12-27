# TASK-002 — Tests for `scripts/package-windows.ts`

## Objective

Cover the new packaging script with `node:test` tests in
`test/pipeline-package-windows.test.ts`, using injected fake runners
and fixture files — never a real `nsh`, `ISCC.exe`, or network, in the
pattern of `test/pipeline-build-release.test.ts`.

## Cases required

1. `parsePackageWindowsArgs`: defaults, `--arch`/`--out-dir`/
   `--nsh-out`/`--iscc` parsing, rejects bad arch, unknown flags,
   missing values. (No `--version`/`--build` flags exist — the
   version is always derived combinatorially.)
2. `findIscc`: `ISCC` env var wins; `PATH` probe next; then the
   Inno Setup 6 default path (`%LOCALAPPDATA%\Programs\Inno Setup
   6\ISCC.exe`); returns `undefined` when absent.
3. Happy path A: fake `nsh` writes `<Name>.zip` + `<Name>.iss` +
   `<Name>-setup.exe` → script copies/renames all three canonical
   names, writes a `SHA256SUMS` entry per artifact, and validates the
   zip entry list.
4. Happy path B: fake `nsh` writes only zip + `.iss` (the real
   Inno-Setup-6-absent behaviour) → script invokes the fake `ISCC.exe`
   on the `.iss` and renames its output to the canonical `-setup.exe`.
5. Failure: no `ISCC.exe` anywhere and `nsh` produced no installer →
   rejects with an error naming `JRSoftware.InnoSetup` (6.7.3).
6. Failure: zip missing `nsh/bundle.nshc` → rejects.
7. Failure: `.iss` with `ArchitecturesAllowed=x64compatible` for
   `--arch arm64` → rejects (and vice versa for `arm64`).
8. `computeCombinatorialVersion`: `0.1` + commit count 19 →
   version `0.1.19`, build `10019`; `1.2` + 5 → `1.2.5`, build
   `1020005`; patch 10000 and negative/non-integer inputs reject.
   End-to-end fake run derives version/build from a fixture
   `dist/release.json` (major/minor `0.1`) and an injected git runner
   returning `19`, and asserts `nsh` was invoked with
   `--app-version 0.1.19 --build 10019`.

Fixtures: build zips with the existing `createZip` from
`build-release.ts`; fake `.iss` text with the relevant `ArchitecturesAllowed`
line; fake `nsh`/`ISCC` via the injected runner writing files into a
`mkdtemp` root.

## Definition of Done

- [ ] All cases above pass; `pnpm test` (full suite) green.
- [ ] `pnpm run check` and `pnpm run lint` pass.
- [ ] No test shells out to a real `nsh`/`ISCC.exe` or the network.
- [ ] Committed (task checkbox checked in `PLAN-windows-nsh.md`).
