# Changelog

All notable changes to Sync Doodad are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- TypeScript project scaffold: strict `tsconfig`, ESLint flat config,
  `node:test` smoke test, and pnpm lockfile (TASK-001).
- prek lint hooks (`.pre-commit-config.yaml`): standard whitespace/YAML/TOML/JSON
  checks plus local `eslint --fix`, `tsc --noEmit`, and `cargo fmt`/`clippy`
  hooks (TASK-002).
- `LICENSE`: full text of the Mozilla Public License 2.0 (TASK-002).

### Changed

- `AGENTS.md` rewritten with project architecture, runtime, and workflow
  guidance (TASK-002).
