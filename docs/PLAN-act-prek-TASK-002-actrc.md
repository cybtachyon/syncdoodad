# TASK-002 — Commit a repo `.actrc`

## Objective

Commit a root `.actrc` so `act` runs from the repo root use
Docker-containerisable `ubuntu-*` runner images by default, without
requiring per-invocation `-P` flags. act reads `.actrc` from the
invocation directory (one argument per line, no comments).

## Scope

- New root `.actrc` only. Do not map `windows-latest`/`macos-latest`
  to `-self-hosted`: the dev host is Windows, but `ci.yml`'s Windows
  leg needs a GitHub runner or a real self-hosted runner, and forcing
  self-hosted would silently mis-validate. The documented local path
  is the `ubuntu-latest` matrix leg via Docker.
- Platform mappings must be verified against the installed act's
  defaults (`act --help`, docs at nektosact.com/usage/runners) —
  e.g. `ubuntu-latest` → `catthehacker/ubuntu:act-latest` (medium)
  and `ubuntu-24.04`/`ubuntu-24.04-arm` → the matching 24.04 image.
  Only add mappings that differ from / pin down act's defaults.

## Definition of Done

- [ ] `.actrc` exists at the repo root, one argument per line, no
      comments, containing only verified flags.
- [ ] `act --list` (or `act -n -l`) from the repo root loads the
      config without error (if Docker is unavailable, record that the
      load was verified only up to the Docker boundary and do not
      claim a run).
- [ ] `.actrc` is committed.

## Dependencies

- TASK-001 (act installed at the pinned version).
