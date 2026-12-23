# `ext/` — host-side Rust `nshm:*` modules

This crate (`syncdoodad-native`) implements the three
capability-sandboxed Rust modules that ship with the **host app
build**. Per the NSH docs, Rust in `ext/` cannot be carried inside a
`.nshpkg`, so this crate is deliberately **std-only, dependency-free,
and offline-safe**: it builds and tests standalone with `cargo test`,
on every CI OS, without the `nsh` CLI or a network.

```powershell
cargo test            # from ext/, or: cargo test --manifest-path ext/Cargo.toml
cargo fmt --check
cargo clippy -- -D warnings
```

## Modules

| Module | Capability | What it does |
| --- | --- | --- |
| `src/saves.rs` | `nshm:saves` | Path-jailed I/O and atomic writes. Plugins address logical roots (`wow_wtf`, `staging`, `app_data`) plus a relative path, never raw paths. `resolve_within` rejects absolute paths (POSIX / Windows drive / drive-relative / UNC), NUL bytes, and `..` escapes lexically, then canonicalizes the nearest existing ancestor so a symlinked directory inside a root cannot smuggle a write outside it. `atomic_write_file` writes a temp file in the same directory, fsyncs it, and renames over the target. |
| `src/lua.rs` | `nshm:lua` | SavedVariables table surgeon: an iterative Lua 5.1 table-constructor parser/serializer plus `extract_keys` / `patch_keys`, and the line-based `Config.wtf` parser. `patch_keys` deep-merges a staging blob into a target file, keeping local values for `ignore_key_paths` dot paths (`*` matches exactly one segment, e.g. `ElvDB.profiles.*.movers`) and never importing blob-only values at ignored paths. When the merge changes nothing, the original source is returned verbatim. |
| `src/machine.rs` | `nshm:machine` | Read-only host fingerprint: `machineId` (first 16 hex chars of SHA-256 of `hostname\|platform\|arch\|SYNC_DOODAD_MACHINE_ID`; a non-empty `SYNC_DOODAD_MACHINE_ID` wins verbatim), monitor count, primary resolution, and UI scale. SHA-256 is implemented in-file (FIPS 180-4) and tested against published vectors. |

The Lua implementation mirrors the TS reference in `src/lua/` and
agrees with it on the shared golden fixtures in
`test/fixtures/lua/` (`auctionator.lua`, `elvui.lua`, `Config.wtf`),
loaded verbatim into the Rust tests via `include_str!` relative to
`ext/src/lua.rs` (`../../test/fixtures/lua/...`). No fixture copies
are needed under `ext/`.

## How the host binds these into `nshm:*`

**Not yet wired — do not enable the `nsh` feature in a shipped
build.** The `nsh` CLI was unavailable when TASK-005 was written (the
NSH 0.10.1 download 404'd; retry with `v0.10.1`), so the binding in
`src/nsh_binding.rs` is a feature-gated, clearly-marked stub that is
**not compiled by default** and refuses to register. It documents
exactly what still needs verification:

1. The `nsh add` / Cargo dependency that provides the
   `#[native_module("syncdoodad/native")]` macro for the pinned NSH
   0.10.1, and whether this crate is built as a `cdylib`, a
   `staticlib`, or linked into the host binary.
2. The registration surface for `nshm:saves`, `nshm:lua`, and
   `nshm:machine` — capability names, argument shapes, and how
   QuickJS errors map from `SavesError` / `LuaError` (which carry
   the TS-compatible codes `ERR_PATH_ESCAPE`, `ERR_UNKNOWN_ROOT`,
   `ERR_ATOMIC_WRITE`, `ERR_LUA_PARSE`, `ERR_LUA_TOO_LARGE`,
   `ERR_INVALID_ARGUMENT`).
3. QuickJS call-time / memory budgets for `parse_lua` on large
   SavedVariables files (e.g. 50+ MB `Auctionator.lua`), and whether
   parsing should become streaming rather than whole-source. The
   64 MiB source budget (`MAX_LUA_FILE_BYTES`) is already enforced
   before tokenizing, matching the TS reference.

Until those points are verified against a real `nsh` CLI, the
binding stays a stub and the feature stays off.

## TS worker vs. Rust host

Until the host ships a verified binding, the TS worker uses the
**reference implementations** in `src/lua/` and `src/core/` (path
jail, atomic writes, machine fingerprint). This crate is the
host-side mirror, proven by `cargo test` against the same golden
fixtures, so the two implementations cannot silently drift: a
contract change must land in both, with tests, before it is
considered done. The Rust crate is never loaded by the TS worker.

## License

MPL-2.0, like the rest of Sync Doodad (see `../LICENSE`).
