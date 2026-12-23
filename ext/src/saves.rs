//! Path-jailed I/O and atomic writes (`nshm:saves`).
//!
//! Mirrors `src/core/paths.ts` + `src/core/atomic.ts`:
//!
//! - Plugins address *logical roots* (`wow_wtf`, `staging`,
//!   `app_data`) plus a relative path. They never see raw root paths.
//! - [`resolve_within`] rejects absolute paths (POSIX, Windows drive,
//!   drive-relative `C:foo`, and UNC forms), NUL bytes, and `..`
//!   escapes lexically, then canonicalizes the nearest existing
//!   ancestor so a symlinked directory inside the root cannot smuggle
//!   a write outside it (even when the final file does not exist yet).
//! - [`atomic_write_file`] writes to a temp file in the *same*
//!   directory, fsyncs it, then renames over the target. Readers only
//!   ever see the old or the new contents. On failure the temp file
//!   is removed.
//!
//! Error codes mirror the TS `SyncDoodadError` codes
//! (`ERR_PATH_ESCAPE`, `ERR_UNKNOWN_ROOT`, `ERR_ATOMIC_WRITE`).

use std::collections::HashMap;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Errors raised by the path jail and atomic writes.
#[derive(Debug)]
pub enum SavesError {
    /// A path escaped its root, was absolute, or contained a NUL byte.
    PathEscape(String),
    /// A logical root name was not registered.
    UnknownRoot(String),
    /// An atomic write failed; the temp file was cleaned up.
    AtomicWrite(String),
    /// An underlying I/O error.
    Io(io::Error),
}

impl SavesError {
    /// Stable machine-readable code, mirroring the TS error codes.
    pub fn code(&self) -> &'static str {
        match self {
            SavesError::PathEscape(_) => "ERR_PATH_ESCAPE",
            SavesError::UnknownRoot(_) => "ERR_UNKNOWN_ROOT",
            SavesError::AtomicWrite(_) => "ERR_ATOMIC_WRITE",
            SavesError::Io(_) => "ERR_IO",
        }
    }
}

impl fmt::Display for SavesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SavesError::PathEscape(message) => write!(f, "path escape: {message}"),
            SavesError::UnknownRoot(name) => write!(f, "unknown logical root: {name:?}"),
            SavesError::AtomicWrite(message) => write!(f, "atomic write failed: {message}"),
            SavesError::Io(error) => write!(f, "io error: {error}"),
        }
    }
}

impl std::error::Error for SavesError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            SavesError::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for SavesError {
    fn from(error: io::Error) -> Self {
        SavesError::Io(error)
    }
}

fn escape(message: impl Into<String>) -> SavesError {
    SavesError::PathEscape(message.into())
}

/// Strip the Windows verbatim prefix (`\\?\C:\...` -> `C:\...`,
/// `\\?\UNC\server\share` -> `\\server\share`) so canonicalized
/// paths compare and serialize like the TS `fs.realpath` results.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        // Only strip for a drive path (`C:\...`); other verbatim forms
        // keep their prefix.
        let bytes: Vec<char> = rest.chars().collect();
        if bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == ':' {
            return PathBuf::from(rest);
        }
    }
    path
}

/// Lexically normalize `path`: resolve `.` and `..` against the
/// components already accumulated, without touching the filesystem.
/// A leading `..` on a relative path is preserved (it is an escape
/// the caller must reject); on an absolute path it is dropped, as
/// the filesystem root has no parent.
fn normalize_lexical(path: &Path) -> PathBuf {
    let absolute = path.is_absolute();
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                let can_pop = matches!(out.components().next_back(), Some(Component::Normal(_)));
                if can_pop {
                    out.pop();
                } else if !absolute {
                    // Relative path with nothing to pop: keep the `..`
                    // (an escape the caller must reject).
                    out.push("..");
                }
                // Absolute path with nothing to pop: drop it, as the
                // filesystem root has no parent.
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// True when `candidate` is `root` itself or a descendant of it,
/// comparing lexically-normalized component prefixes.
pub fn is_within(root: &Path, candidate: &Path) -> bool {
    let root = normalize_lexical(root);
    let candidate = normalize_lexical(candidate);
    candidate.starts_with(&root)
}

fn make_absolute(path: &Path) -> io::Result<PathBuf> {
    if path.is_absolute() {
        return Ok(normalize_lexical(path));
    }
    Ok(normalize_lexical(&std::env::current_dir()?.join(path)))
}

/// Canonicalize `candidate`, falling back to its lexical form when
/// the path (or any ancestor up to the filesystem root) does not
/// exist yet. Returns the canonical existing prefix joined with the
/// not-yet-existing remainder, so symlinks in existing ancestors are
/// honoured. Non-`NotFound` errors propagate.
fn canonicalize_nearest_existing(candidate: &Path) -> io::Result<PathBuf> {
    let absolute = make_absolute(candidate)?;
    let mut remainder: Vec<std::ffi::OsString> = Vec::new();
    let mut current = absolute.clone();
    loop {
        match fs::canonicalize(&current) {
            Ok(canonical) => {
                let mut joined = strip_verbatim(canonical);
                for part in remainder.iter().rev() {
                    joined.push(part);
                }
                return Ok(joined);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let Some(parent) = current.parent() else {
            return Ok(absolute);
        };
        if parent == current.as_path() {
            return Ok(absolute);
        }
        remainder.push(
            current
                .file_name()
                .map(std::ffi::OsString::from)
                .unwrap_or_default(),
        );
        current = parent.to_path_buf();
    }
}

/// Reject absolute paths in both path flavours, including
/// drive-relative (`C:foo`) and UNC (`\\server\share`) forms,
/// regardless of the host platform.
fn is_absolute_form(relative: &str) -> bool {
    relative.starts_with('/')
        || relative.starts_with('\\')
        || relative.as_bytes().get(1).is_some_and(|&b| b == b':')
            && relative
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
}

/// Resolve `relative` inside `root`, rejecting escapes.
///
/// Returns the canonicalized (symlink-resolved where possible)
/// absolute path inside the root.
pub fn resolve_within(root: &Path, relative: &str) -> Result<PathBuf, SavesError> {
    if relative.contains('\0') {
        return Err(escape("relative path contains a NUL byte"));
    }
    if root.to_string_lossy().contains('\0') {
        return Err(escape("root path contains a NUL byte"));
    }
    if Path::new(relative).is_absolute() || is_absolute_form(relative) {
        return Err(escape(format!(
            "absolute paths are not allowed: {relative:?}"
        )));
    }
    if relative.is_empty() {
        return canonicalize_nearest_existing(root).map_err(SavesError::from);
    }
    let lexical_root = make_absolute(root).map_err(SavesError::from)?;
    let lexical = normalize_lexical(&lexical_root.join(relative));
    if !is_within(&lexical_root, &lexical) {
        return Err(escape(format!(
            "path escapes root {:?}: {relative:?}",
            lexical_root
        )));
    }
    let canonical_root = canonicalize_nearest_existing(&lexical_root).map_err(SavesError::from)?;
    let canonical = canonicalize_nearest_existing(&lexical).map_err(SavesError::from)?;
    if !is_within(&canonical_root, &canonical) {
        return Err(escape(format!(
            "canonicalized path escapes root {:?}: {:?}",
            canonical_root, canonical
        )));
    }
    Ok(canonical)
}

/// Registry mapping logical root names to absolute filesystem roots.
#[derive(Debug, Default)]
pub struct RootRegistry {
    roots: HashMap<String, PathBuf>,
}

impl RootRegistry {
    /// Build a registry from `(name, root)` pairs.
    pub fn new(roots: impl IntoIterator<Item = (impl Into<String>, impl AsRef<Path>)>) -> Self {
        Self {
            roots: roots
                .into_iter()
                .map(|(name, root)| (name.into(), root.as_ref().to_path_buf()))
                .collect(),
        }
    }

    pub fn has(&self, name: &str) -> bool {
        self.roots.contains_key(name)
    }

    /// Absolute filesystem root for `name`.
    /// # Errors
    /// [`SavesError::UnknownRoot`] when `name` is not registered.
    pub fn get(&self, name: &str) -> Result<&Path, SavesError> {
        self.roots
            .get(name)
            .map(PathBuf::as_path)
            .ok_or_else(|| SavesError::UnknownRoot(name.to_string()))
    }

    /// Resolve `relative` inside the named root.
    /// # Errors
    /// [`SavesError::UnknownRoot`] or [`SavesError::PathEscape`].
    pub fn resolve(&self, name: &str, relative: &str) -> Result<PathBuf, SavesError> {
        resolve_within(self.get(name)?, relative)
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Unique temp-file suffix: pid + monotonic counter + wall-clock
/// nanoseconds (the std-only analogue of the TS `randomUUID()`).
fn temp_suffix() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{}", std::process::id(), counter, nanos)
}

/// Write `data` to `file_path` atomically: create the parent
/// directory, write a temp file in the same directory, fsync it,
/// then rename over the target. On any failure the temp file is
/// removed and the error is reported as [`SavesError::AtomicWrite`].
/// # Errors
/// [`SavesError::AtomicWrite`] on any failure.
pub fn atomic_write_file(file_path: &Path, data: &[u8]) -> Result<(), SavesError> {
    let tmp_path = file_path.with_file_name(format!(
        "{}.tmp-{}",
        file_path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        temp_suffix()
    ));
    // `with_file_name` keeps the target's directory, so the temp file
    // is always on the same filesystem as the target.
    let result = (|| -> io::Result<()> {
        if let Some(parent) = file_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        {
            let mut handle = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            handle.write_all(data)?;
            handle.sync_all()?;
        }
        fs::rename(&tmp_path, file_path)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&tmp_path);
        return Err(SavesError::AtomicWrite(format!(
            "atomic write failed for {}: {error}",
            file_path.display()
        )));
    }
    Ok(())
}

/// Thin jailed-filesystem facade over a [`RootRegistry`]: plugins
/// address logical roots, never raw filesystem paths.
pub struct JailedFs {
    registry: RootRegistry,
}

impl JailedFs {
    pub fn new(registry: RootRegistry) -> Self {
        Self { registry }
    }

    pub fn registry(&self) -> &RootRegistry {
        &self.registry
    }

    /// Resolve `relative` inside the named root.
    /// # Errors
    /// [`SavesError::UnknownRoot`] or [`SavesError::PathEscape`].
    pub fn resolve(&self, root: &str, relative: &str) -> Result<PathBuf, SavesError> {
        self.registry.resolve(root, relative)
    }

    /// Alias for [`JailedFs::resolve`], matching the jail's core
    /// operation name.
    /// # Errors
    /// [`SavesError::UnknownRoot`] or [`SavesError::PathEscape`].
    pub fn resolve_within(&self, root: &str, relative: &str) -> Result<PathBuf, SavesError> {
        self.resolve(root, relative)
    }

    /// Read the jailed file `relative` inside root `root`.
    /// # Errors
    /// Jail errors, or [`SavesError::Io`] when the file cannot be read.
    pub fn read_file(&self, root: &str, relative: &str) -> Result<Vec<u8>, SavesError> {
        Ok(fs::read(self.resolve(root, relative)?)?)
    }

    /// Atomically write `data` to the jailed `relative` inside root
    /// `root`.
    /// # Errors
    /// Jail or atomic-write errors.
    pub fn write_atomic(&self, root: &str, relative: &str, data: &[u8]) -> Result<(), SavesError> {
        atomic_write_file(&self.resolve(root, relative)?, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::canonicalize;

    fn temp_root(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "syncdoodad-{prefix}-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        // `canonicalize` returns `\\?\C:\...` on Windows; strip the
        // verbatim prefix to match resolve_within's output.
        strip_verbatim(canonicalize(&dir).unwrap())
    }

    #[test]
    fn resolves_normal_nested_path() {
        let root = temp_root("paths");
        assert_eq!(
            resolve_within(&root, "sub/file.lua").unwrap(),
            root.join("sub").join("file.lua")
        );
    }

    #[test]
    fn allows_dotdot_that_stays_inside() {
        let root = temp_root("paths");
        assert_eq!(
            resolve_within(&root, "a/../b.txt").unwrap(),
            root.join("b.txt")
        );
    }

    #[test]
    fn rejects_dotdot_escapes() {
        let root = temp_root("paths");
        for bad in ["../outside.txt", "a/../../outside.txt", ".."] {
            let error = resolve_within(&root, bad).unwrap_err();
            assert!(
                matches!(error, SavesError::PathEscape(_)),
                "{bad}: {error:?}"
            );
            assert_eq!(error.code(), "ERR_PATH_ESCAPE");
        }
    }

    #[test]
    fn rejects_absolute_forms() {
        let root = temp_root("paths");
        for bad in [
            "/etc/passwd",
            r"C:\Windows\x",
            "C:/Windows/x",
            "C:foo",
            r"\\server\share",
            "\\windows\\x",
        ] {
            assert!(
                resolve_within(&root, bad).is_err(),
                "expected rejection for {bad:?}"
            );
        }
    }

    #[test]
    fn rejects_nul_bytes() {
        let root = temp_root("paths");
        assert!(matches!(
            resolve_within(&root, "a\0b"),
            Err(SavesError::PathEscape(_))
        ));
    }

    #[test]
    fn empty_relative_resolves_to_root() {
        let root = temp_root("paths");
        assert_eq!(resolve_within(&root, "").unwrap(), root);
    }

    #[test]
    fn resolves_existing_file_through_canonicalize() {
        let root = temp_root("paths");
        fs::write(root.join("real.txt"), "x").unwrap();
        assert_eq!(
            resolve_within(&root, "real.txt").unwrap(),
            root.join("real.txt")
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape_real_filesystem() {
        let root = temp_root("paths");
        let outside = temp_root("outside");
        fs::write(outside.join("secret.txt"), "secret").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("escape")).unwrap();
        assert!(matches!(
            resolve_within(&root, "escape/secret.txt"),
            Err(SavesError::PathEscape(_))
        ));
        // The escape is rejected even for a not-yet-existing target:
        // the nearest existing ancestor is the symlink.
        assert!(matches!(
            resolve_within(&root, "escape/new.txt"),
            Err(SavesError::PathEscape(_))
        ));
    }

    #[test]
    fn is_within_component_prefix() {
        assert!(is_within(Path::new("/a/b"), Path::new("/a/b")));
        assert!(is_within(Path::new("/a/b"), Path::new("/a/b/c")));
        assert!(!is_within(Path::new("/a/b"), Path::new("/a/bc")));
        assert!(!is_within(Path::new("/a/b"), Path::new("/a")));
    }

    #[test]
    fn registry_maps_and_rejects_unknown_roots() {
        let root = temp_root("registry");
        let registry = RootRegistry::new([("staging", root.clone())]);
        assert!(registry.has("staging"));
        assert!(!registry.has("wow_wtf"));
        assert_eq!(registry.get("staging").unwrap(), root.as_path());
        let error = registry.get("wow_wtf").unwrap_err();
        assert!(matches!(error, SavesError::UnknownRoot(_)));
        assert_eq!(error.code(), "ERR_UNKNOWN_ROOT");
        assert_eq!(
            registry.resolve("staging", "plugin/file.lua").unwrap(),
            root.join("plugin").join("file.lua")
        );
        assert!(matches!(
            registry.resolve("staging", "../escape"),
            Err(SavesError::PathEscape(_))
        ));
    }

    #[test]
    fn jailed_fs_round_trips_through_atomic_write() {
        let root = temp_root("jailed");
        let fs = JailedFs::new(RootRegistry::new([("staging", root.clone())]));
        fs.write_atomic("staging", "plugin/data.txt", b"hello")
            .unwrap();
        assert_eq!(
            fs.read_file("staging", "plugin/data.txt").unwrap(),
            b"hello"
        );
        // Atomic write left no temp files.
        let entries: Vec<_> = fs::read_dir(root.join("plugin"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, ["data.txt"]);
    }

    #[test]
    fn atomic_write_overwrites_and_creates_parents() {
        let root = temp_root("atomic");
        let target = root.join("a").join("b").join("c.txt");
        atomic_write_file(&target, b"first").unwrap();
        atomic_write_file(&target, b"second").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");
        let entries: Vec<_> = fs::read_dir(root.join("a").join("b"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, ["c.txt"]);
    }

    #[test]
    fn atomic_write_uses_same_directory_temp_name() {
        let root = temp_root("atomic");
        let target = root.join("t.txt");
        // A pre-existing directory at the temp-name shape is not
        // needed: verify the write lands and no `*.tmp-*` survives.
        atomic_write_file(&target, b"x").unwrap();
        assert!(fs::read_dir(&root).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains(".tmp-")));
    }
}
