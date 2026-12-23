//! Host-side Rust `ext/` modules for Sync Doodad.
//!
//! These are the capability-sandboxed `nshm:*` modules that ship with
//! the **host app build**. Per the NSH docs, Rust in `ext/` cannot be
//! carried inside a `.nshpkg`, so this crate builds and tests
//! standalone: std-only, no dependencies, offline-safe.
//!
//! Capability model: QuickJS plugins get no raw `fs` or
//! `child_process`. They request capabilities declared in their
//! manifest and address only logical roots (`wow_wtf`, `staging`,
//! `app_data`) plus relative paths. This crate canonicalizes every
//! resolved path and rejects `..` traversal and symlink escapes
//! (see [`saves`]). The three modules are:
//!
//! - [`saves`] — `nshm:saves`: path-jailed I/O and atomic writes.
//! - [`lua`] — `nshm:lua`: SavedVariables table surgeon
//!   (`extract_keys` / `patch_keys`) plus the `Config.wtf` parser.
//!   This mirrors the TS reference in `src/lua/` against the shared
//!   golden fixtures in `test/fixtures/lua/`.
//! - [`machine`] — `nshm:machine`: read-only host fingerprint
//!   (machineId hash, monitor count, primary resolution, UI scale).
//!
//! The NSH binding itself is **not** compiled by default. It lives
//! in `nsh_binding` behind the `nsh` feature (off) and is an
//! unverified stub until it can be checked against a real `nsh` CLI;
//! see `ext/README.md` for the wiring that still needs verification.
//! Until then the TS worker uses the reference implementations in
//! `src/`; this crate is the host-side mirror, proven by `cargo test`.

pub mod lua;
pub mod machine;
pub mod saves;

#[cfg(feature = "nsh")]
pub mod nsh_binding;

pub use lua::{
    extract_keys, file_equals, format_number_js, get_config_value, is_reserved_word, is_table,
    make_table, parse_config_wtf, parse_lua, patch_keys, serialize_config_wtf, serialize_lua,
    set_config_value, table_get, table_set, value_equals, ConfigLine, ConfigValue, ConfigWtfFile,
    ExtractOptions, LuaAssignment, LuaError, LuaFile, LuaFileTooLargeError, LuaKey, LuaParseError,
    LuaTable, LuaValue, PatchResult, StagingBlob, LUA_BLOB_FORMAT, MAX_LUA_FILE_BYTES,
};
pub use machine::{
    hex_encode, host_name, machine_context, machine_context_with, machine_id, machine_id_from_env,
    node_arch, node_platform, sha256_digest, sha256_hex, MachineInfo, PrimaryResolution,
    MACHINE_ID_HEX_LENGTH,
};
pub use saves::{atomic_write_file, is_within, resolve_within, JailedFs, RootRegistry, SavesError};
