//! Host fingerprint for machine-specific sync decisions (`nshm:machine`).
//!
//! Mirrors `src/core/machine.ts` exactly:
//!
//! - `machine_id` is the first 16 hex chars of the SHA-256 of
//!   `hostname|platform|arch|SYNC_DOODAD_MACHINE_ID`, except that a
//!   non-empty (after trimming) `SYNC_DOODAD_MACHINE_ID` wins verbatim
//!   (the trimmed value). A blank override falls back to the hash, and
//!   the hash material uses the *raw* (untrimmed) override value, as in
//!   the TS reference.
//! - Platform/arch strings use Node's vocabulary (`win32`, `darwin`,
//!   `linux`; `x64`, `arm64`, ...) so a fingerprint computed by the TS
//!   worker and by this crate agree on the same host.
//! - Display characteristics come from `SYNC_DOODAD_MONITORS`,
//!   `SYNC_DOODAD_RESOLUTION`, and `SYNC_DOODAD_UI_SCALE` when valid,
//!   with platform fallbacks otherwise. Construction never panics:
//!   malformed env values fall back silently.
//!
//! SHA-256 is implemented here (FIPS 180-4) because the crate is
//! std-only; it is tested against published test vectors.

/// SHA-256 round constants (first 32 bits of the fractional parts of
/// the cube roots of the first 64 primes).
const K: [u32; 64] = [
    0x428a_2f98,
    0x7137_4491,
    0xb5c0_fbcf,
    0xe9b5_dba5,
    0x3956_c25b,
    0x59f1_11f1,
    0x923f_82a4,
    0xab1c_5ed5,
    0xd807_aa98,
    0x1283_5b01,
    0x2431_85be,
    0x550c_7dc3,
    0x72be_5d74,
    0x80de_b1fe,
    0x9bdc_06a7,
    0xc19b_f174,
    0xe49b_69c1,
    0xefbe_4786,
    0x0fc1_9dc6,
    0x240c_a1cc,
    0x2de9_2c6f,
    0x4a74_84aa,
    0x5cb0_a9dc,
    0x76f9_88da,
    0x983e_5152,
    0xa831_c66d,
    0xb003_27c8,
    0xbf59_7fc7,
    0xc6e0_0bf3,
    0xd5a7_9147,
    0x06ca_6351,
    0x1429_2967,
    0x27b7_0a85,
    0x2e1b_2138,
    0x4d2c_6dfc,
    0x5338_0d13,
    0x650a_7354,
    0x766a_0abb,
    0x81c2_c92e,
    0x9272_2c85,
    0xa2bf_e8a1,
    0xa81a_664b,
    0xc24b_8b70,
    0xc76c_51a3,
    0xd192_e819,
    0xd699_0624,
    0xf40e_3585,
    0x106a_a070,
    0x19a4_c116,
    0x1e37_6c08,
    0x2748_774c,
    0x34b0_bcb5,
    0x391c_0cb3,
    0x4ed8_aa4a,
    0x5b9c_ca4f,
    0x682e_6ff3,
    0x748f_82ee,
    0x78a5_636f,
    0x84c8_7814,
    0x8cc7_0208,
    0x90be_fffa,
    0xa450_6ceb,
    0xbef9_a3f7,
    0xc671_78f2,
];

const INITIAL: [u32; 8] = [
    0x6a09_e667,
    0xbb67_ae85,
    0x3c6e_f372,
    0xa54f_f53a,
    0x510e_527f,
    0x9b05_688c,
    0x1f83_d9ab,
    0x5be0_cd19,
];

fn compress(state: &mut [u32; 8], block: &[u8]) {
    debug_assert_eq!(block.len(), 64);
    let mut w = [0u32; 64];
    for (i, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
        w[i] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }
    let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h) = (
        state[0], state[1], state[2], state[3], state[4], state[5], state[6], state[7],
    );
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

/// Compute the SHA-256 digest of `data` (FIPS 180-4).
pub fn sha256_digest(data: &[u8]) -> [u8; 32] {
    let mut state = INITIAL;
    // Padding: 0x80, then zeros, then the message length in bits as a
    // 64-bit big-endian integer, to a multiple of 64 bytes.
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());
    for block in padded.as_chunks::<64>().0.iter() {
        compress(&mut state, block);
    }
    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

/// Lowercase hex encoding of a byte string.
pub fn hex_encode(data: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(data.len() * 2);
    for &byte in data {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

/// Hex-encoded SHA-256 of `data`.
pub fn sha256_hex(data: &[u8]) -> String {
    hex_encode(&sha256_digest(data))
}

/// Primary display resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PrimaryResolution {
    pub width: u32,
    pub height: u32,
}

impl Default for PrimaryResolution {
    fn default() -> Self {
        Self {
            width: FALLBACK_RESOLUTION_WIDTH,
            height: FALLBACK_RESOLUTION_HEIGHT,
        }
    }
}

/// Read-only host fingerprint, mirroring the TS `MachineInfo`.
#[derive(Debug, Clone, PartialEq)]
pub struct MachineInfo {
    pub machine_id: String,
    pub monitor_count: u32,
    pub primary_resolution: PrimaryResolution,
    pub ui_scale: f64,
}

const FALLBACK_MONITORS: u32 = 1;
const FALLBACK_UI_SCALE: f64 = 1.0;
const FALLBACK_RESOLUTION_WIDTH: u32 = 1920;
const FALLBACK_RESOLUTION_HEIGHT: u32 = 1080;
/// Hex chars of the SHA-256 digest used as `machineId`.
pub const MACHINE_ID_HEX_LENGTH: usize = 16;

/// The machineId for `hostname`/`platform`/`arch` given the raw value
/// of `SYNC_DOODAD_MACHINE_ID` (`None` when unset). A non-empty
/// trimmed override wins verbatim (trimmed); otherwise the first 16
/// hex chars of `SHA-256(hostname|platform|arch|<raw override>)`.
pub fn machine_id(
    hostname: &str,
    platform: &str,
    arch: &str,
    override_raw: Option<&str>,
) -> String {
    let raw = override_raw.unwrap_or("");
    if let Some(trimmed) = override_raw.map(str::trim) {
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let material = format!("{hostname}|{platform}|{arch}|{raw}");
    sha256_hex(material.as_bytes())[..MACHINE_ID_HEX_LENGTH].to_string()
}

fn parse_positive_int(raw: Option<&str>, fallback: u32) -> u32 {
    let Some(raw) = raw else {
        return fallback;
    };
    match raw.trim().parse::<f64>() {
        Ok(value)
            if value.is_finite()
                && value.fract() == 0.0
                && value > 0.0
                && value <= u32::MAX as f64 =>
        {
            value as u32
        }
        _ => fallback,
    }
}

fn parse_resolution(raw: Option<&str>) -> PrimaryResolution {
    let Some(raw) = raw.map(str::trim) else {
        return PrimaryResolution::default();
    };
    // ^(\d+)\s*[xX]\s*(\d+)$ — no regex in a std-only crate.
    let bytes: Vec<char> = raw.chars().collect();
    let mut i = 0;
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return PrimaryResolution::default();
    }
    let width: u32 = match bytes[start..i].iter().collect::<String>().parse() {
        Ok(w) if w > 0 => w,
        _ => return PrimaryResolution::default(),
    };
    while i < bytes.len() && bytes[i].is_whitespace() {
        i += 1;
    }
    if i >= bytes.len() || (bytes[i] != 'x' && bytes[i] != 'X') {
        return PrimaryResolution::default();
    }
    i += 1;
    while i < bytes.len() && bytes[i].is_whitespace() {
        i += 1;
    }
    let start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == start || i != bytes.len() {
        return PrimaryResolution::default();
    }
    let height: u32 = match bytes[start..i].iter().collect::<String>().parse() {
        Ok(h) if h > 0 => h,
        _ => return PrimaryResolution::default(),
    };
    PrimaryResolution { width, height }
}

fn parse_ui_scale(raw: Option<&str>) -> f64 {
    match raw.and_then(|raw| raw.trim().parse::<f64>().ok()) {
        Some(value) if value.is_finite() && value > 0.0 => value,
        _ => FALLBACK_UI_SCALE,
    }
}

/// Build a [`MachineInfo`] from an injectable environment lookup and
/// host facts. `env` returns `Some(value)` for a set variable, `None`
/// for an unset one (matching `std::env::var` success/failure).
pub fn machine_context_with(
    env: &dyn Fn(&str) -> Option<String>,
    hostname: &str,
    platform: &str,
    arch: &str,
) -> MachineInfo {
    MachineInfo {
        machine_id: machine_id(
            hostname,
            platform,
            arch,
            env("SYNC_DOODAD_MACHINE_ID").as_deref(),
        ),
        monitor_count: parse_positive_int(
            env("SYNC_DOODAD_MONITORS").as_deref(),
            FALLBACK_MONITORS,
        ),
        primary_resolution: parse_resolution(env("SYNC_DOODAD_RESOLUTION").as_deref()),
        ui_scale: parse_ui_scale(env("SYNC_DOODAD_UI_SCALE").as_deref()),
    }
}

/// Map `std::env::consts` values to Node's `process.platform` /
/// `process.arch` vocabulary.
pub fn node_platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    }
}

pub fn node_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    }
}

/// Best-effort hostname from the environment (`COMPUTERNAME` on
/// Windows, `HOSTNAME` elsewhere), falling back to `"unknown"`.
/// std has no hostname API; this mirrors the TS fallback behaviour
/// (which catches provider errors and uses `"unknown"`).
pub fn host_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "unknown".to_string()
}

/// The real host fingerprint, reading the process environment and
/// `std::env::consts`. Never panics on malformed env values.
pub fn machine_context() -> MachineInfo {
    machine_context_with(
        &|key| std::env::var(key).ok(),
        &host_name(),
        node_platform(),
        node_arch(),
    )
}

/// The real `machineId`, reading `SYNC_DOODAD_MACHINE_ID` from the
/// process environment. Used as the default stamp by
/// [`crate::lua::extract_keys`].
pub fn machine_id_from_env() -> String {
    machine_context_with(
        &|key| std::env::var(key).ok(),
        &host_name(),
        node_platform(),
        node_arch(),
    )
    .machine_id
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed_env(values: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let owned: Vec<(String, String)> = values
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |key: &str| owned.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    }

    #[test]
    fn sha256_empty_matches_known_vector() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn sha256_abc_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha256_56_byte_message_spans_two_blocks() {
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn sha256_quick_brown_fox() {
        assert_eq!(
            sha256_hex(b"The quick brown fox jumps over the lazy dog"),
            "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592"
        );
    }

    #[test]
    fn sha256_million_a() {
        let input = vec![b'a'; 1_000_000];
        assert_eq!(
            sha256_hex(&input),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }

    #[test]
    fn machine_id_is_first_16_hex_of_sha256_of_joined_facts() {
        let id = machine_id("DESKTOP-1", "win32", "x64", None);
        assert_eq!(id.len(), 16);
        assert!(id
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_eq!(id, sha256_hex(b"DESKTOP-1|win32|x64|")[..16]);
    }

    #[test]
    fn machine_id_changes_with_host_facts() {
        assert_ne!(
            machine_id("DESKTOP-1", "win32", "x64", None),
            machine_id("OTHER", "win32", "x64", None)
        );
    }

    #[test]
    fn machine_id_override_wins_verbatim_trimmed() {
        assert_eq!(
            machine_id("DESKTOP-1", "win32", "x64", Some("test-machine-42")),
            "test-machine-42"
        );
        assert_eq!(
            machine_id("DESKTOP-1", "win32", "x64", Some("  padded  ")),
            "padded"
        );
    }

    #[test]
    fn machine_id_blank_override_falls_back_using_raw_value() {
        // Blank (whitespace) override hashes with the raw value in the
        // material, exactly as the TS reference does.
        assert_eq!(
            machine_id("DESKTOP-1", "win32", "x64", Some("   ")),
            sha256_hex(b"DESKTOP-1|win32|x64|   ")[..16]
        );
    }

    #[test]
    fn context_reads_env_overrides_and_facts() {
        let ctx = machine_context_with(
            &fixed_env(&[
                ("SYNC_DOODAD_MACHINE_ID", "m-1"),
                ("SYNC_DOODAD_MONITORS", "3"),
                ("SYNC_DOODAD_RESOLUTION", "2560x1440"),
                ("SYNC_DOODAD_UI_SCALE", "1.25"),
            ]),
            "DESKTOP-1",
            "win32",
            "x64",
        );
        assert_eq!(ctx.machine_id, "m-1");
        assert_eq!(ctx.monitor_count, 3);
        assert_eq!(
            ctx.primary_resolution,
            PrimaryResolution {
                width: 2560,
                height: 1440
            }
        );
        assert_eq!(ctx.ui_scale, 1.25);
    }

    #[test]
    fn context_falls_back_on_malformed_env() {
        let ctx = machine_context_with(
            &fixed_env(&[
                ("SYNC_DOODAD_MONITORS", "banana"),
                ("SYNC_DOODAD_RESOLUTION", "not-a-resolution"),
                ("SYNC_DOODAD_UI_SCALE", "-2"),
            ]),
            "DESKTOP-1",
            "win32",
            "x64",
        );
        assert_eq!(ctx.monitor_count, 1);
        assert_eq!(
            ctx.primary_resolution,
            PrimaryResolution {
                width: 1920,
                height: 1080
            }
        );
        assert_eq!(ctx.ui_scale, 1.0);
        assert_eq!(ctx.machine_id, sha256_hex(b"DESKTOP-1|win32|x64|")[..16]);
    }

    #[test]
    fn context_falls_back_on_zero_and_fractional_counts() {
        let ctx = machine_context_with(
            &fixed_env(&[
                ("SYNC_DOODAD_MONITORS", "0"),
                ("SYNC_DOODAD_RESOLUTION", "0x1080"),
            ]),
            "DESKTOP-1",
            "win32",
            "x64",
        );
        assert_eq!(ctx.monitor_count, 1);
        assert_eq!(ctx.primary_resolution, PrimaryResolution::default());
        // "3.0" is an integer in TS Number() terms.
        let ctx = machine_context_with(
            &fixed_env(&[("SYNC_DOODAD_MONITORS", "3.0")]),
            "H",
            "linux",
            "x64",
        );
        assert_eq!(ctx.monitor_count, 3);
        // "3.5" is not.
        let ctx = machine_context_with(
            &fixed_env(&[("SYNC_DOODAD_MONITORS", "3.5")]),
            "H",
            "linux",
            "x64",
        );
        assert_eq!(ctx.monitor_count, 1);
    }

    #[test]
    fn context_resolution_accepts_spaces_and_uppercase_x() {
        let ctx = machine_context_with(
            &fixed_env(&[("SYNC_DOODAD_RESOLUTION", " 1280 X 720 ")]),
            "H",
            "linux",
            "x64",
        );
        assert_eq!(
            ctx.primary_resolution,
            PrimaryResolution {
                width: 1280,
                height: 720
            }
        );
    }

    #[test]
    fn real_machine_context_is_well_formed() {
        let ctx = machine_context();
        assert!(!ctx.machine_id.is_empty());
        assert!(ctx.monitor_count >= 1);
        assert!(ctx.primary_resolution.width > 0);
        assert!(ctx.primary_resolution.height > 0);
        assert!(ctx.ui_scale > 0.0 && ctx.ui_scale.is_finite());
    }
}
