//! UNVERIFIED STUB — the NSH host binding for this crate.
//!
//! This module is only compiled with `--features nsh` (default off)
//! and is **not** a working binding. The `nsh` CLI was not available
//! on the development machine when TASK-005 was written (the NSH
//! 0.10.1 download 404'd; retry with `v0.10.1`), so no
//! `#[native_module(...)]` macro, `nsh add` wiring, or capability
//! registration below has been verified against a real host.
//!
//! What still needs verification before this can be enabled:
//!
//! 1. The exact `nsh add` / Cargo dependency that provides the
//!    `native_module` macro for the pinned NSH 0.10.1, and whether
//!    this crate is built as a cdylib, a staticlib, or linked into
//!    the host binary.
//! 2. The registration surface for `nshm:saves`, `nshm:lua`, and
//!    `nshm:machine` (capability names, argument shapes, and how
//!    QuickJS errors map from [`crate::saves::SavesError`] /
//!    [`crate::lua::LuaError`]).
//! 3. QuickJS call-time / memory budgets for `parse_lua` on large
//!    SavedVariables files, and whether parsing should be streaming
//!    rather than whole-source.
//!
//! Do not enable the `nsh` feature in a shipped build until those
//! points are verified and this stub is replaced by a real binding.
//! The pure logic below the stub marker is feature-independent and
//! is exercised by `cargo test` without the feature.

/// Status of the NSH binding: always `"unverified-stub"` until the
/// wiring above is verified against a real `nsh` CLI.
pub const BINDING_STATUS: &str = "unverified-stub";

/// Refuse to register. The host must not treat this crate as bound
/// to `nshm:*` until the stub is replaced by a verified binding.
pub fn register() -> Result<(), String> {
    Err(format!(
        "nshm binding is an unverified stub ({BINDING_STATUS}); \
         do not ship with the `nsh` feature enabled"
    ))
}
