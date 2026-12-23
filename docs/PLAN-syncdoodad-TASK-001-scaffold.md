# TASK-001 — Scaffold

## Objective
Create the TypeScript project skeleton everything else builds on: package,
strict TS config, test runner, lint config, gitignore additions.

## Work
- `package.json`: name `syncdoodad`, version `0.1.0`, `type: "module"`,
  `license: "MPL-2.0"`, `engines.node >= 22`. Scripts (exact names used by
  later tasks/CI):
  - `"tsx": "tsx"` (so `npm run tsx -- scripts/x.ts` works)
  - `"test": "tsx --test \"test/**/*.test.ts\""` (node:test; verify quoting
    works on Windows pwsh — fall back to a glob-free runner script if not)
  - `"check": "tsc --noEmit"`, `"lint": "eslint ."`, `"build": "tsc -p tsconfig.build.json"`
  - `"dev": "tsx scripts/dev.ts"` placeholder only if trivial; otherwise omit.
- Dev deps: `tsx`, `typescript`, `eslint` + `@eslint/js`,
  `typescript-eslint`, `globals` (pin versions, generate `pnpm-lock.yaml`
  AND keep `package-lock.json` consistent — pick ONE lockfile: pnpm, since
  `mise.toml` pins pnpm; delete any npm lockfile generated accidentally).
- `tsconfig.json` (strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`,
  `module: NodeNext`, `target: ES2022`) and `tsconfig.build.json` excluding
  tests/scripts? Scripts must also type-check: include `src`, `scripts`,
  `plugins`, `test` in the main check; build emits only `src`+`plugins`.
- `eslint.config.js` flat config, strict-ish, no `any` in src except where
  justified with a comment.
- `.gitignore`: append `node_modules/`, `dist/`, `release/`, `.nsh/`,
  `target/`, `*.nshpkg`, `.env*`, `keys/`, `.prek/` — do NOT un-ignore
  `Cargo.lock` (Rust crate is an application, keep it ignored? No: keep
  Cargo.lock committed for reproducible ext builds — remove the `Cargo.lock`
  line from .gitignore and commit it in TASK-005).
- `src/index.ts` barrel exporting version; `scripts/.gitkeep` not needed —
  scripts arrive in TASK-012.
- `mise.toml`: add `rust = "stable"` and `prek = "latest"` (pin a real
  version after checking `prek --version` availability; if unresolvable,
  leave prek out of mise and document `pip/uv` install in AGENTS.md).

## Definition of Done
`npm install` (via pnpm) succeeds; `npm run check`, `npm run lint`,
`npm test` all exit 0 with at least one passing smoke test
(`test/smoke.test.ts` asserting version string). Committed.
