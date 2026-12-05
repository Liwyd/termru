//! SFTP over the connection of a live session.
//!
//! The file pane does not log in again. [`Session::open_sftp`] asks the
//! session's actor to open one more channel on the connection it already
//! has — the same authentication, the same jump route and, above all, the
//! host key that was verified when the session started — and starts the
//! `sftp` subsystem on it. Nothing here dials, authenticates or looks at
//! `known_hosts`.
//!
//! [`SftpClient`] is a thin, typed layer over `russh-sftp`:
//!
//! * listing, stat, mkdir, rename and delete with errors a person can act on
//!   ([`SftpError`] carries a stable [`SftpError::code`] for the UI);
//! * uploads and downloads that stream in [`CHUNK_SIZE`] pieces — a file is
//!   never held in memory — report progress through a callback, can be
//!   cancelled at any moment and write to a temporary sibling that replaces
//!   the target only when the transfer is complete, so a cancelled or failed
//!   transfer never leaves half a file under the real name;
//! * nothing is overwritten unless the caller says so.
//!
//! Remote paths are POSIX strings (`/`-separated) whatever the local
//! platform is; local paths are [`Path`]s. The pure path helpers at the top
//! are the only place that decides what a valid name or path is.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use russh::ChannelMsg;
use russh::client::Handle;
use russh_sftp::client::SftpSession;
use russh_sftp::client::error::Error as ProtoError;
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags, StatusCode};
use serde::Serialize;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;

use crate::error::SshError;
use crate::session::ClientHandler;

/// The size of the pieces a transfer moves: the only buffer a transfer holds.
pub const CHUNK_SIZE: usize = 256 * 1024;

/// Progress is reported at most this often (about ten times a second).
pub const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

/// How many entries of one folder are returned; the rest is reported as
/// `truncated`, never dropped silently.
pub const MAX_LIST_ENTRIES: usize = 10_000;

/// The longest remote path accepted (the limit of most systems).
pub const MAX_PATH_BYTES: usize = 4096;

/// The longest single name accepted.
pub const MAX_NAME_BYTES: usize = 255;

/// Symlinks of one listing whose target is looked up (kind and path).
const MAX_LINK_LOOKUPS: usize = 200;

/// How deep and how wide a recursive delete may go before it gives up.
const MAX_DELETE_DEPTH: usize = 64;
const MAX_DELETE_ENTRIES: usize = 200_000;

/// How long opening the subsystem may take.
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);

// ---------------------------------------------------------------------------
// Errors

/// Why an SFTP operation failed. Messages are written for the person who
/// sees them; [`SftpError::code`] is what the UI branches on.
#[derive(Debug, Error)]
pub enum SftpError {
    /// The target exists. `is_dir`: it is a folder (never replaced).
    #[error("{path} already exists")]
    Exists { path: String, is_dir: bool },

    #[error("No such file or directory: {path}")]
    NotFound { path: String },

    #[error("Permission denied: {path}")]
    PermissionDenied { path: String },

    #[error("The folder is not empty: {path}")]
    NotEmpty { path: String },

    #[error("The transfer was cancelled")]
    Cancelled,

    #[error("The connection to the server was lost")]
    ConnectionLost,

    /// The server refused the `sftp` subsystem (or has none).
    #[error("This server does not offer SFTP")]
    Unavailable,

    /// A folder where a file was expected: transfers move files only.
    #[error("{name} is a folder; only files can be transferred")]
    IsFolder { name: String },

    /// A path or a name that cannot be used (the text says why).
    #[error("{0}")]
    InvalidPath(String),

    /// A problem on this computer (a local file could not be read or written).
    #[error("{what}: {source}")]
    Local {
        what: String,
        #[source]
        source: io::Error,
    },

    /// Anything else the server said.
    #[error("{0}")]
    Remote(String),

    /// The connection itself could not provide a channel.
    #[error(transparent)]
    Ssh(#[from] SshError),
}

impl SftpError {
    /// A stable, machine-readable name of the failure.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Exists { is_dir: false, .. } => "exists",
            Self::Exists { is_dir: true, .. } => "exists_dir",
            Self::NotFound { .. } => "not_found",
            Self::PermissionDenied { .. } => "permission_denied",
            Self::NotEmpty { .. } => "not_empty",
            Self::Cancelled => "cancelled",
            Self::ConnectionLost => "connection_lost",
            Self::Unavailable => "unavailable",
            Self::IsFolder { .. } => "is_folder",
            Self::InvalidPath(_) => "invalid_path",
            Self::Local { .. } => "local",
            Self::Remote(_) => "remote",
            Self::Ssh(_) => "connection_lost",
        }
    }

    /// True when the SFTP channel itself is gone (the caller opens a new one).
    pub fn is_connection_lost(&self) -> bool {
        matches!(self, Self::ConnectionLost | Self::Ssh(_))
    }

    fn local(what: impl Into<String>, source: io::Error) -> Self {
        Self::Local {
            what: what.into(),
            source,
        }
    }
}

/// Translates what `russh-sftp` reports for `path`.
fn map_proto(error: ProtoError, path: &str) -> SftpError {
    match error {
        ProtoError::Status(status) => match status.status_code {
            StatusCode::NoSuchFile => SftpError::NotFound {
                path: path.to_string(),
            },
            StatusCode::PermissionDenied => SftpError::PermissionDenied {
                path: path.to_string(),
            },
            StatusCode::NoConnection | StatusCode::ConnectionLost => SftpError::ConnectionLost,
            StatusCode::OpUnsupported => {
                SftpError::Remote("The server does not support this operation".to_string())
            }
            other => {
                let reason = status.error_message.trim();
                if reason.is_empty() || reason.eq_ignore_ascii_case("failure") {
                    SftpError::Remote(format!("The server could not do that ({other})"))
                } else {
                    SftpError::Remote(format!("The server said: {reason}"))
                }
            }
        },
        ProtoError::Timeout => SftpError::Remote("The server did not answer in time".to_string()),
        ProtoError::IO(_) => SftpError::ConnectionLost,
        ProtoError::UnexpectedBehavior(message) if is_closed_message(&message) => {
            SftpError::ConnectionLost
        }
        other => SftpError::Remote(other.to_string()),
    }
}

/// `russh-sftp` reports a dead stream as these `UnexpectedBehavior` texts.
fn is_closed_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("session closed") || lower.contains("senderror") || lower.contains("recverror")
}

/// A failure while moving bytes through a `File` (reads and writes report
/// `io::Error`s whose text is the server's).
fn map_stream(error: io::Error, path: &str) -> SftpError {
    let text = error.to_string();
    let lower = text.to_ascii_lowercase();
    if is_closed_message(&lower)
        || matches!(
            error.kind(),
            io::ErrorKind::BrokenPipe
                | io::ErrorKind::UnexpectedEof
                | io::ErrorKind::ConnectionReset
                | io::ErrorKind::ConnectionAborted
                | io::ErrorKind::NotConnected
        )
    {
        SftpError::ConnectionLost
    } else if lower.contains("permission denied") {
        SftpError::PermissionDenied {
            path: path.to_string(),
        }
    } else if error.kind() == io::ErrorKind::TimedOut {
        SftpError::Remote("The server did not answer in time".to_string())
    } else {
        SftpError::Remote(format!("The server said: {}", text.trim()))
    }
}

// ---------------------------------------------------------------------------
// Pure helpers: paths, names, chunks

/// A remote path that can be sent: not empty, no NUL, not absurdly long.
pub fn check_path(path: &str) -> Result<(), SftpError> {
    if path.is_empty() {
        return Err(SftpError::InvalidPath("The path is empty".to_string()));
    }
    if path.contains('\0') {
        return Err(SftpError::InvalidPath(
            "A path cannot contain a NUL character".to_string(),
        ));
    }
    if path.len() > MAX_PATH_BYTES {
        return Err(SftpError::InvalidPath(format!(
            "The path is longer than {MAX_PATH_BYTES} bytes"
        )));
    }
    Ok(())
}

/// A single file or folder name: no `/`, no NUL, not `.` or `..`, not empty.
pub fn check_name(name: &str) -> Result<(), SftpError> {
    if name.is_empty() {
        return Err(SftpError::InvalidPath("The name is empty".to_string()));
    }
    if name == "." || name == ".." {
        return Err(SftpError::InvalidPath(format!(
            "“{name}” is not a usable name"
        )));
    }
    if name.contains('/') {
        return Err(SftpError::InvalidPath(
            "A name cannot contain a slash".to_string(),
        ));
    }
    if name.contains('\0') {
        return Err(SftpError::InvalidPath(
            "A name cannot contain a NUL character".to_string(),
        ));
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(SftpError::InvalidPath(format!(
            "The name is longer than {MAX_NAME_BYTES} bytes"
        )));
    }
    Ok(())
}

/// `dir` and `name` as one path (`/` + `x` = `/x`, `/a/` + `x` = `/a/x`).
pub fn join_path(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_string()
    } else if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// The folder that holds `path` (`/a/b` → `/a`, `/a` → `/`, `/` → `/`).
/// A relative path with no slash has no folder: the empty string.
pub fn parent_path(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return if path.starts_with('/') {
            "/".to_string()
        } else {
            String::new()
        };
    }
    match trimmed.rfind('/') {
        Some(0) => "/".to_string(),
        Some(index) => trimmed[..index].to_string(),
        None => String::new(),
    }
}

/// The last component of `path` (`/a/b` → `b`; `/` → the empty string).
pub fn file_name(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(index) => &trimmed[index + 1..],
        None => trimmed,
    }
}

/// The hidden name a transfer writes to before it replaces the target. It
/// never depends on the target's name, so it is valid whatever that is.
pub fn partial_name(transfer_id: &str) -> String {
    let safe: String = transfer_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(32)
        .collect();
    format!(".termru-{safe}.part")
}

/// Rate limit for progress reports: `ready` is true at most once per interval.
#[derive(Debug)]
pub struct ProgressGate {
    interval: Duration,
    last: Option<Instant>,
}

impl ProgressGate {
    pub fn new(interval: Duration) -> Self {
        Self {
            interval,
            last: None,
        }
    }

    /// Whether a report is due at `now` (and, when it is, remembers it).
    pub fn ready(&mut self, now: Instant) -> bool {
        match self.last {
            Some(last) if now.saturating_duration_since(last) < self.interval => false,
            _ => {
                self.last = Some(now);
                true
            }
        }
    }
}

/// The permission bits of an entry (`rwxr-xr-x` is `0o755`), without the type.
fn permission_bits(mode: u32) -> u32 {
    mode & 0o7777
}

// ---------------------------------------------------------------------------
// Entries

/// What an entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    File,
    Dir,
    Symlink,
    Other,
}

impl EntryKind {
    fn of(attrs: &FileAttributes) -> Self {
        match attrs.file_type() {
            FileType::File => Self::File,
            FileType::Dir => Self::Dir,
            FileType::Symlink => Self::Symlink,
            FileType::Other => Self::Other,
        }
    }
}

/// One entry of a remote folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SftpEntry {
    pub name: String,
    /// The full path (the folder and the name).
    pub path: String,
    pub kind: EntryKind,
    pub size: u64,
    /// Modification time, seconds since the epoch.
    pub modified: Option<i64>,
    /// Permission bits (`0o755`), when the server says.
    pub mode: Option<u32>,
    /// Where a symlink points, as the link says it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_target: Option<String>,
    /// What the symlink resolves to; `None` when it is broken (or not looked up).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_kind: Option<EntryKind>,
}

impl SftpEntry {
    fn new(dir: &str, name: &str, attrs: &FileAttributes) -> Self {
        Self {
            name: name.to_string(),
            path: join_path(dir, name),
            kind: EntryKind::of(attrs),
            size: attrs.size.unwrap_or(0),
            modified: attrs.mtime.map(i64::from),
            mode: attrs.permissions.map(permission_bits),
            link_target: None,
            link_kind: None,
        }
    }

    fn is_dir(&self) -> bool {
        self.kind == EntryKind::Dir
    }
}

/// A folder and what is in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Listing {
    /// The canonical path of the folder (what the server resolved it to).
    pub path: String,
    /// Folders first, then by name.
    pub entries: Vec<SftpEntry>,
    /// The folder holds more than [`MAX_LIST_ENTRIES`] entries; these are the first ones.
    pub truncated: bool,
    /// How many entries the folder holds in all.
    pub total: usize,
}

/// Sorts the way the list is shown: folders (and links to folders) first, then names.
fn sort_entries(entries: &mut [SftpEntry]) {
    let is_folder = |entry: &SftpEntry| {
        entry.is_dir()
            || (entry.kind == EntryKind::Symlink && entry.link_kind == Some(EntryKind::Dir))
    };
    entries.sort_by(|a, b| {
        is_folder(b)
            .cmp(&is_folder(a))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
}

// ---------------------------------------------------------------------------
// The client

/// A cancellation signal: the transfer stops when the value becomes `true`
/// (or when the sender goes away).
pub type Cancel = watch::Receiver<bool>;

/// Resolves when `cancel` says stop.
async fn cancelled(cancel: &mut Cancel) {
    loop {
        if *cancel.borrow_and_update() {
            return;
        }
        if cancel.changed().await.is_err() {
            return;
        }
    }
}

/// Runs `work` unless the transfer is cancelled first.
async fn or_cancelled<T>(
    cancel: &mut Cancel,
    work: impl std::future::Future<Output = T>,
) -> Result<T, SftpError> {
    tokio::select! {
        biased;
        () = cancelled(cancel) => Err(SftpError::Cancelled),
        value = work => Ok(value),
    }
}

/// An open SFTP subsystem on a session's connection. Cheap to clone.
#[derive(Clone)]
pub struct SftpClient {
    sftp: Arc<SftpSession>,
}

impl std::fmt::Debug for SftpClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SftpClient").finish_non_exhaustive()
    }
}

/// Opens the `sftp` subsystem on a new channel of `handle`.
pub(crate) async fn open_subsystem(
    handle: &Handle<ClientHandler>,
) -> Result<SftpClient, SftpError> {
    let work = async {
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|error| SshError::Protocol(format!("open the SFTP channel: {error}")))?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|error| SshError::Protocol(format!("request the SFTP subsystem: {error}")))?;
        // The server answers the request before the first SFTP byte: a
        // refusal must not look like a protocol that never starts.
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure | ChannelMsg::Close | ChannelMsg::Eof) | None => {
                    return Err(SftpError::Unavailable);
                }
                Some(_) => {}
            }
        }
        let sftp = SftpSession::new(channel.into_stream())
            .await
            .map_err(|error| map_proto(error, "/"))?;
        Ok(SftpClient {
            sftp: Arc::new(sftp),
        })
    };
    match tokio::time::timeout(OPEN_TIMEOUT, work).await {
        Ok(result) => result,
        Err(_) => Err(SftpError::Remote(
            "The server did not start SFTP in time".to_string(),
        )),
    }
}

impl SftpClient {
    /// Lists a folder. An empty path, `.` or `~` is the home folder; `~/x`
    /// is under it. The answer carries the canonical path.
    pub async fn list(&self, path: &str) -> Result<Listing, SftpError> {
        let canonical = self.resolve(path).await?;
        let read = self
            .sftp
            .read_dir(canonical.clone())
            .await
            .map_err(|error| map_proto(error, &canonical))?;
        let mut entries: Vec<SftpEntry> = read
            .map(|entry| SftpEntry::new(&canonical, &entry.file_name(), &entry.metadata()))
            .collect();
        let total = entries.len();
        // Link targets are looked up for the first few links only: a folder
        // of thousands of links must not cost thousands of round trips.
        for entry in entries
            .iter_mut()
            .filter(|entry| entry.kind == EntryKind::Symlink)
            .take(MAX_LINK_LOOKUPS)
        {
            self.resolve_link(entry).await;
        }
        sort_entries(&mut entries);
        let truncated = total > MAX_LIST_ENTRIES;
        entries.truncate(MAX_LIST_ENTRIES);
        Ok(Listing {
            path: canonical,
            entries,
            truncated,
            total,
        })
    }

    /// One entry, as `lstat` sees it (a symlink is reported as a link).
    pub async fn stat(&self, path: &str) -> Result<SftpEntry, SftpError> {
        let canonical_dir = self.resolve(&parent_or_dot(path)).await?;
        let name = file_name(path);
        check_name(name)?;
        let full = join_path(&canonical_dir, name);
        let attrs = self
            .sftp
            .symlink_metadata(full.clone())
            .await
            .map_err(|error| map_proto(error, &full))?;
        let mut entry = SftpEntry::new(&canonical_dir, name, &attrs);
        if entry.kind == EntryKind::Symlink {
            self.resolve_link(&mut entry).await;
        }
        Ok(entry)
    }

    /// Creates a folder. An existing entry of that name is [`SftpError::Exists`].
    pub async fn mkdir(&self, path: &str) -> Result<(), SftpError> {
        check_path(path)?;
        check_name(file_name(path))?;
        match self.sftp.create_dir(path.to_string()).await {
            Ok(()) => Ok(()),
            Err(error) => {
                // Servers answer "failure" for both; look before blaming.
                if let Ok(attrs) = self.sftp.symlink_metadata(path.to_string()).await {
                    return Err(SftpError::Exists {
                        path: path.to_string(),
                        is_dir: attrs.is_dir(),
                    });
                }
                Err(map_proto(error, path))
            }
        }
    }

    /// Renames `from` to `to`. An existing file at `to` is replaced only with
    /// `overwrite`; a folder is never replaced.
    pub async fn rename(&self, from: &str, to: &str, overwrite: bool) -> Result<(), SftpError> {
        check_path(from)?;
        check_path(to)?;
        check_name(file_name(to))?;
        if from == to {
            return Ok(());
        }
        // `a` → `A` on a server that ignores case is the same file: the
        // server decides, not a false conflict.
        let same_name = from.eq_ignore_ascii_case(to);
        let existing = if same_name {
            None
        } else {
            self.lookup(to).await?
        };
        if let Some(existing) = &existing
            && (existing.is_dir() || !overwrite)
        {
            return Err(SftpError::Exists {
                path: to.to_string(),
                is_dir: existing.is_dir(),
            });
        }
        if existing.is_some() {
            self.replace(from, to).await
        } else {
            self.sftp
                .rename(from.to_string(), to.to_string())
                .await
                .map_err(|error| map_proto(error, from))
        }
    }

    /// Deletes a file or a link, or a folder. A folder must be empty unless
    /// `recursive`. Returns how many entries were removed.
    pub async fn remove(&self, path: &str, recursive: bool) -> Result<usize, SftpError> {
        check_path(path)?;
        if is_root(path) {
            return Err(SftpError::InvalidPath(
                "The root folder cannot be deleted".to_string(),
            ));
        }
        let attrs = self
            .sftp
            .symlink_metadata(path.to_string())
            .await
            .map_err(|error| map_proto(error, path))?;
        if !attrs.is_dir() {
            self.sftp
                .remove_file(path.to_string())
                .await
                .map_err(|error| map_proto(error, path))?;
            return Ok(1);
        }
        if recursive {
            return self.remove_tree(path).await;
        }
        match self.sftp.remove_dir(path.to_string()).await {
            Ok(()) => Ok(1),
            Err(error) => {
                // "Failure" is what servers say for a folder that still has
                // entries; check, so the person is told the real reason.
                if matches!(&error, ProtoError::Status(status) if status.status_code == StatusCode::Failure)
                    && self.is_non_empty(path).await
                {
                    return Err(SftpError::NotEmpty {
                        path: path.to_string(),
                    });
                }
                Err(map_proto(error, path))
            }
        }
    }

    /// Checks that `remote` can be written: the answer to "may I upload
    /// here?" without moving a byte. [`SftpError::Exists`] when something is
    /// there and `overwrite` is off (or it is a folder).
    pub async fn check_upload_target(
        &self,
        remote: &str,
        overwrite: bool,
    ) -> Result<(), SftpError> {
        check_path(remote)?;
        check_name(file_name(remote))?;
        match self.lookup(remote).await? {
            Some(existing) if existing.is_dir() || !overwrite => Err(SftpError::Exists {
                path: remote.to_string(),
                is_dir: existing.is_dir(),
            }),
            _ => Ok(()),
        }
    }

    /// Uploads the file at `local` to `remote`, streaming it in
    /// [`CHUNK_SIZE`] pieces. `progress(done, total)` is called at most about
    /// ten times a second. The data goes to a hidden sibling first and
    /// replaces `remote` when it is complete. Returns the bytes sent.
    pub async fn upload(
        &self,
        local: &Path,
        remote: &str,
        overwrite: bool,
        transfer_id: &str,
        mut progress: impl FnMut(u64, u64) + Send,
        mut cancel: Cancel,
    ) -> Result<u64, SftpError> {
        self.check_upload_target(remote, overwrite).await?;
        let meta = check_local_source(local).await?;
        let total = meta.len();
        let mut source = tokio::fs::File::open(local)
            .await
            .map_err(|error| SftpError::local(local_name(local), error))?;

        let partial = join_path(&parent_path(remote), &partial_name(transfer_id));
        let attrs = FileAttributes {
            permissions: local_mode(&meta),
            ..FileAttributes::empty()
        };
        let mut target = self
            .sftp
            .open_with_flags_and_attributes(
                partial.clone(),
                OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                attrs,
            )
            .await
            .map_err(|error| map_proto(error, &parent_path(remote)))?;

        let moved = async {
            let mut buffer = vec![0u8; CHUNK_SIZE];
            let mut done = 0u64;
            let mut gate = ProgressGate::new(PROGRESS_INTERVAL);
            loop {
                let read = or_cancelled(&mut cancel, source.read(&mut buffer))
                    .await?
                    .map_err(|error| SftpError::local(local_name(local), error))?;
                if read == 0 {
                    break;
                }
                or_cancelled(&mut cancel, target.write_all(&buffer[..read]))
                    .await?
                    .map_err(|error| map_stream(error, remote))?;
                done += read as u64;
                if gate.ready(Instant::now()) {
                    progress(done, total.max(done));
                }
            }
            // Close waits until the server has confirmed every write.
            or_cancelled(&mut cancel, target.shutdown())
                .await?
                .map_err(|error| map_stream(error, remote))?;
            Ok::<u64, SftpError>(done)
        }
        .await;

        let sent = match moved {
            Ok(sent) => sent,
            Err(error) => {
                // The handle goes with the file; the half file must not stay.
                drop(target);
                let _ = self.sftp.remove_file(partial).await;
                return Err(error);
            }
        };
        // The partial file replaces the target; whatever goes wrong here, it
        // must not stay behind.
        if let Err(error) = self.put_in_place(&partial, remote, overwrite).await {
            let _ = self.sftp.remove_file(partial).await;
            return Err(error);
        }
        Ok(sent)
    }

    /// Downloads the remote file to `local`, streaming it in [`CHUNK_SIZE`]
    /// pieces to a hidden sibling that replaces `local` when it is complete.
    /// An existing `local` is replaced only with `overwrite`. Returns the
    /// bytes received.
    pub async fn download(
        &self,
        remote: &str,
        local: &Path,
        overwrite: bool,
        transfer_id: &str,
        mut progress: impl FnMut(u64, u64) + Send,
        mut cancel: Cancel,
    ) -> Result<u64, SftpError> {
        check_path(remote)?;
        let attrs = self
            .sftp
            .metadata(remote.to_string())
            .await
            .map_err(|error| map_proto(error, remote))?;
        if attrs.is_dir() {
            return Err(SftpError::IsFolder {
                name: file_name(remote).to_string(),
            });
        }
        let total = attrs.size.unwrap_or(0);
        check_download_target(local, overwrite).await?;
        let partial = local
            .parent()
            .map_or_else(PathBuf::new, Path::to_path_buf)
            .join(partial_name(transfer_id));

        let mut source = self
            .sftp
            .open(remote.to_string())
            .await
            .map_err(|error| map_proto(error, remote))?;
        let mut target = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)
            .await
            .map_err(|error| SftpError::local(local_name(local), error))?;

        let moved = async {
            let mut buffer = vec![0u8; CHUNK_SIZE];
            let mut done = 0u64;
            let mut gate = ProgressGate::new(PROGRESS_INTERVAL);
            loop {
                let read = or_cancelled(&mut cancel, source.read(&mut buffer))
                    .await?
                    .map_err(|error| map_stream(error, remote))?;
                if read == 0 {
                    break;
                }
                target
                    .write_all(&buffer[..read])
                    .await
                    .map_err(|error| SftpError::local(local_name(local), error))?;
                done += read as u64;
                if gate.ready(Instant::now()) {
                    progress(done, total.max(done));
                }
            }
            target
                .flush()
                .await
                .map_err(|error| SftpError::local(local_name(local), error))?;
            Ok::<u64, SftpError>(done)
        }
        .await;
        drop(target);
        let _ = source.shutdown().await;

        let received = match moved {
            Ok(received) => received,
            Err(error) => {
                let _ = tokio::fs::remove_file(&partial).await;
                return Err(error);
            }
        };
        if let Err(error) = tokio::fs::rename(&partial, local).await {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err(SftpError::local(local_name(local), error));
        }
        Ok(received)
    }

    // --- internals ---------------------------------------------------------

    /// The canonical path of `path`: `~` and relative paths resolve from the
    /// home folder the server starts in.
    async fn resolve(&self, path: &str) -> Result<String, SftpError> {
        let requested = if path.is_empty() { "." } else { path };
        check_path(requested)?;
        let target = if requested == "~" {
            ".".to_string()
        } else if let Some(rest) = requested.strip_prefix("~/") {
            let home = self.canonical(".").await?;
            join_path(&home, rest)
        } else {
            requested.to_string()
        };
        self.canonical(&target).await
    }

    async fn canonical(&self, path: &str) -> Result<String, SftpError> {
        self.sftp
            .canonicalize(path.to_string())
            .await
            .map_err(|error| map_proto(error, path))
    }

    /// `lstat`: `None` when there is nothing at `path`.
    async fn lookup(&self, path: &str) -> Result<Option<SftpEntry>, SftpError> {
        match self.sftp.symlink_metadata(path.to_string()).await {
            Ok(attrs) => Ok(Some(SftpEntry::new(
                &parent_path(path),
                file_name(path),
                &attrs,
            ))),
            Err(ProtoError::Status(status)) if status.status_code == StatusCode::NoSuchFile => {
                Ok(None)
            }
            Err(error) => Err(map_proto(error, path)),
        }
    }

    /// Fills in where a symlink points and what it points at.
    async fn resolve_link(&self, entry: &mut SftpEntry) {
        entry.link_target = self.sftp.read_link(entry.path.clone()).await.ok();
        entry.link_kind = self
            .sftp
            .metadata(entry.path.clone())
            .await
            .ok()
            .map(|attrs| EntryKind::of(&attrs));
    }

    /// Gives the finished partial file its real name.
    async fn put_in_place(
        &self,
        partial: &str,
        remote: &str,
        overwrite: bool,
    ) -> Result<(), SftpError> {
        if overwrite && self.lookup(remote).await?.is_some() {
            return self.replace(partial, remote).await;
        }
        self.sftp
            .rename(partial.to_string(), remote.to_string())
            .await
            .map_err(|error| map_proto(error, remote))
    }

    /// Replaces an existing file only if the server can do it atomically.
    /// Unlinking the target first can lose it if the subsequent rename fails.
    async fn replace(&self, from: &str, to: &str) -> Result<(), SftpError> {
        match self
            .sftp
            .posix_rename(from.to_string(), to.to_string())
            .await
        {
            Ok(true) => Ok(()),
            Ok(false) => Err(SftpError::Remote(
                "The server cannot safely replace an existing file. Choose a different name."
                    .into(),
            )),
            Err(error) => Err(map_proto(error, to)),
        }
    }

    async fn is_non_empty(&self, path: &str) -> bool {
        match self.sftp.read_dir(path.to_string()).await {
            Ok(mut entries) => entries.next().is_some(),
            Err(_) => false,
        }
    }

    /// Deletes a folder and everything in it, children first. Links are
    /// removed, never followed.
    async fn remove_tree(&self, root: &str) -> Result<usize, SftpError> {
        let mut folders = vec![(root.to_string(), 0usize)];
        let mut visited = Vec::new();
        let mut removed = 0usize;
        while let Some((folder, depth)) = folders.pop() {
            if depth > MAX_DELETE_DEPTH {
                return Err(SftpError::InvalidPath(format!(
                    "The folder is nested deeper than {MAX_DELETE_DEPTH} levels"
                )));
            }
            let entries = self
                .sftp
                .read_dir(folder.clone())
                .await
                .map_err(|error| map_proto(error, &folder))?;
            for entry in entries {
                let name = entry.file_name();
                let path = join_path(&folder, &name);
                if entry.metadata().is_dir() {
                    folders.push((path, depth + 1));
                } else {
                    self.sftp
                        .remove_file(path.clone())
                        .await
                        .map_err(|error| map_proto(error, &path))?;
                    removed += 1;
                }
                if removed + folders.len() + visited.len() > MAX_DELETE_ENTRIES {
                    return Err(SftpError::InvalidPath(
                        "The folder holds too many entries to delete in one go".to_string(),
                    ));
                }
            }
            visited.push(folder);
        }
        // Children were pushed after their parents: removing in reverse
        // empties every folder before it is removed.
        for folder in visited.into_iter().rev() {
            self.sftp
                .remove_dir(folder.clone())
                .await
                .map_err(|error| map_proto(error, &folder))?;
            removed += 1;
        }
        Ok(removed)
    }
}

fn is_root(path: &str) -> bool {
    !path.is_empty() && path.chars().all(|c| c == '/')
}

/// The folder of `path`, or `.` when it has none (a name relative to home).
fn parent_or_dot(path: &str) -> String {
    let parent = parent_path(path);
    if parent.is_empty() {
        ".".to_string()
    } else {
        parent
    }
}

/// A local path as it is shown in an error: the file name only, so an error
/// never carries a directory layout.
fn local_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into_owned(),
    )
}

#[cfg(unix)]
fn local_mode(meta: &std::fs::Metadata) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(permission_bits(meta.permissions().mode()) & 0o777)
}

#[cfg(not(unix))]
fn local_mode(_meta: &std::fs::Metadata) -> Option<u32> {
    None
}

/// The local file an upload reads: a regular file (a folder is [`SftpError::IsFolder`]).
/// Returns its metadata, whose length is the size of the transfer.
pub async fn check_local_source(local: &Path) -> Result<std::fs::Metadata, SftpError> {
    let meta = tokio::fs::metadata(local)
        .await
        .map_err(|error| SftpError::local(local_name(local), error))?;
    if meta.is_dir() {
        return Err(SftpError::IsFolder {
            name: local_name(local),
        });
    }
    if !meta.is_file() {
        return Err(SftpError::InvalidPath(format!(
            "{} is not a regular file",
            local_name(local)
        )));
    }
    Ok(meta)
}

/// The local file a download writes to: an absolute path in a folder that
/// exists, not a folder itself, and not an existing file unless `overwrite`.
async fn check_download_target(local: &Path, overwrite: bool) -> Result<(), SftpError> {
    if !local.is_absolute() {
        return Err(SftpError::InvalidPath(
            "The destination must be a full path".to_string(),
        ));
    }
    let Some(name) = local.file_name() else {
        return Err(SftpError::InvalidPath(
            "The destination has no file name".to_string(),
        ));
    };
    let parent = local.parent().unwrap_or_else(|| Path::new("/"));
    match tokio::fs::metadata(parent).await {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => {
            return Err(SftpError::InvalidPath(
                "The destination folder is not a folder".to_string(),
            ));
        }
        Err(error) => return Err(SftpError::local("The destination folder", error)),
    }
    match tokio::fs::symlink_metadata(local).await {
        Ok(meta) if meta.is_dir() => Err(SftpError::Exists {
            path: name.to_string_lossy().into_owned(),
            is_dir: true,
        }),
        Ok(_) if !overwrite => Err(SftpError::Exists {
            path: name.to_string_lossy().into_owned(),
            is_dir: false,
        }),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(SftpError::local(name.to_string_lossy(), error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_unextended_server_keeps_the_original_when_replacement_is_refused() {
        use russh_sftp::protocol::{SftpString, Status};
        use russh_sftp::server::{self, Handler};
        use std::sync::atomic::{AtomicBool, Ordering};

        struct Server(Arc<AtomicBool>);

        impl Handler for Server {
            type Error = StatusCode;

            fn unimplemented(&self) -> Self::Error {
                StatusCode::OpUnsupported
            }

            async fn remove(&mut self, id: u32, _file: SftpString) -> Result<Status, Self::Error> {
                self.0.store(true, Ordering::SeqCst);
                Ok(Status {
                    id,
                    status_code: StatusCode::Ok,
                    error_message: String::new(),
                    language_tag: "en".into(),
                })
            }
        }

        let original_removed = Arc::new(AtomicBool::new(false));
        let (local, remote) = tokio::io::duplex(4096);
        server::run(remote, Server(original_removed.clone())).await;
        let client = SftpClient {
            sftp: Arc::new(SftpSession::new(local).await.expect("SFTP negotiation")),
        };

        let error = client
            .replace("/report-new", "/report")
            .await
            .expect_err("safe failure");
        assert!(error.to_string().contains("cannot safely replace"));
        assert!(!original_removed.load(Ordering::SeqCst));
    }

    #[test]
    fn join_and_parent_are_inverse_for_absolute_paths() {
        assert_eq!(join_path("/", "etc"), "/etc");
        assert_eq!(join_path("/home/ops", "a.txt"), "/home/ops/a.txt");
        assert_eq!(join_path("/home/ops/", "a.txt"), "/home/ops/a.txt");
        assert_eq!(join_path("", "a.txt"), "a.txt");
        assert_eq!(parent_path("/home/ops/a.txt"), "/home/ops");
        assert_eq!(parent_path("/home"), "/");
        assert_eq!(parent_path("/"), "/");
        assert_eq!(parent_path("///"), "/");
        assert_eq!(parent_path("/home/ops/"), "/home");
        assert_eq!(parent_path("a.txt"), "");
        assert_eq!(parent_path("a/b"), "a");
        assert_eq!(parent_path(""), "");
    }

    #[test]
    fn file_name_is_the_last_component() {
        assert_eq!(file_name("/home/ops/a.txt"), "a.txt");
        assert_eq!(file_name("/home/ops/"), "ops");
        assert_eq!(file_name("a.txt"), "a.txt");
        assert_eq!(file_name("/"), "");
    }

    #[test]
    fn names_are_checked_without_surprises() {
        assert!(check_name("report.pdf").is_ok());
        assert!(check_name(".bashrc").is_ok());
        assert!(check_name("naïve file.txt").is_ok());
        assert!(check_name("..hidden").is_ok());
        for bad in ["", ".", "..", "a/b", "a\0b"] {
            assert!(check_name(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(check_name(&"x".repeat(MAX_NAME_BYTES)).is_ok());
        assert!(check_name(&"x".repeat(MAX_NAME_BYTES + 1)).is_err());
    }

    #[test]
    fn paths_are_checked_without_surprises() {
        assert!(check_path("/").is_ok());
        assert!(check_path("relative/path").is_ok());
        assert!(check_path("").is_err());
        assert!(check_path("/a\0b").is_err());
        assert!(check_path(&format!("/{}", "x".repeat(MAX_PATH_BYTES))).is_err());
    }

    #[test]
    fn root_is_recognized() {
        assert!(is_root("/"));
        assert!(is_root("//"));
        assert!(!is_root(""));
        assert!(!is_root("/a"));
    }

    #[test]
    fn the_partial_name_is_hidden_and_independent_of_the_target() {
        assert_eq!(partial_name("t12"), ".termru-t12.part");
        // Nothing a caller passes can add a slash or leave the folder.
        assert_eq!(partial_name("../../x"), ".termru-x.part");
        assert!(!partial_name("a/b").contains('/'));
        assert!(check_name(&partial_name(&"y".repeat(500))).is_ok());
    }

    #[test]
    fn progress_is_limited_to_one_report_per_interval() {
        let mut gate = ProgressGate::new(Duration::from_millis(100));
        let start = Instant::now();
        assert!(gate.ready(start), "the first report is due at once");
        assert!(!gate.ready(start + Duration::from_millis(40)));
        assert!(!gate.ready(start + Duration::from_millis(99)));
        assert!(gate.ready(start + Duration::from_millis(100)));
        assert!(!gate.ready(start + Duration::from_millis(150)));
        assert!(gate.ready(start + Duration::from_millis(260)));
    }

    #[test]
    fn a_thousand_chunks_report_about_ten_times_a_second() {
        // 1000 chunks arriving every millisecond for one second.
        let mut gate = ProgressGate::new(PROGRESS_INTERVAL);
        let start = Instant::now();
        let reports = (0..1000u64)
            .filter(|ms| gate.ready(start + Duration::from_millis(*ms)))
            .count();
        assert!((9..=11).contains(&reports), "{reports} reports");
    }

    #[test]
    fn the_chunk_is_small_enough_to_stream_and_large_enough_to_be_fast() {
        const _: () = assert!(CHUNK_SIZE >= 32 * 1024);
        const _: () = assert!(CHUNK_SIZE <= 4 * 1024 * 1024);
    }

    #[test]
    fn permission_bits_drop_the_file_type() {
        // A regular file with rwxr-xr-x.
        assert_eq!(permission_bits(0o100_755), 0o755);
        // A directory with the sticky bit.
        assert_eq!(permission_bits(0o041_777), 0o1777);
    }

    fn entry(name: &str, kind: EntryKind, link_kind: Option<EntryKind>) -> SftpEntry {
        SftpEntry {
            name: name.to_string(),
            path: join_path("/d", name),
            kind,
            size: 0,
            modified: None,
            mode: None,
            link_target: None,
            link_kind,
        }
    }

    #[test]
    fn folders_come_first_then_names_regardless_of_case() {
        let mut entries = vec![
            entry("b.txt", EntryKind::File, None),
            entry("Zeta", EntryKind::Dir, None),
            entry("a.txt", EntryKind::File, None),
            entry("alpha", EntryKind::Dir, None),
            entry("link-to-dir", EntryKind::Symlink, Some(EntryKind::Dir)),
            entry("link-to-file", EntryKind::Symlink, Some(EntryKind::File)),
        ];
        sort_entries(&mut entries);
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "alpha",
                "link-to-dir",
                "Zeta",
                "a.txt",
                "b.txt",
                "link-to-file"
            ]
        );
    }

    #[test]
    fn an_entry_from_attributes_keeps_what_the_server_said() {
        let attrs = FileAttributes {
            size: Some(1234),
            permissions: Some(0o100_644),
            mtime: Some(1_700_000_000),
            ..FileAttributes::empty()
        };
        let entry = SftpEntry::new("/home/ops", "notes.md", &attrs);
        assert_eq!(entry.kind, EntryKind::File);
        assert_eq!(entry.path, "/home/ops/notes.md");
        assert_eq!(entry.size, 1234);
        assert_eq!(entry.mode, Some(0o644));
        assert_eq!(entry.modified, Some(1_700_000_000));
        assert!(entry.link_target.is_none());
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(
            SftpError::Exists {
                path: "x".into(),
                is_dir: false
            }
            .code(),
            "exists"
        );
        assert_eq!(
            SftpError::Exists {
                path: "x".into(),
                is_dir: true
            }
            .code(),
            "exists_dir"
        );
        assert_eq!(SftpError::IsFolder { name: "d".into() }.code(), "is_folder");
        assert_eq!(SftpError::Cancelled.code(), "cancelled");
        assert_eq!(SftpError::ConnectionLost.code(), "connection_lost");
        assert_eq!(SftpError::Unavailable.code(), "unavailable");
        assert!(SftpError::ConnectionLost.is_connection_lost());
        assert!(!SftpError::Cancelled.is_connection_lost());
    }

    #[test]
    fn a_dead_stream_is_a_lost_connection_not_a_server_complaint() {
        let closed = map_proto(
            ProtoError::UnexpectedBehavior("session closed".into()),
            "/x",
        );
        assert!(matches!(closed, SftpError::ConnectionLost));
        let io = map_proto(ProtoError::IO("broken pipe".into()), "/x");
        assert!(matches!(io, SftpError::ConnectionLost));
        let stream = map_stream(io::Error::other("session closed"), "/x");
        assert!(matches!(stream, SftpError::ConnectionLost));
        let denied = map_stream(io::Error::other("Permission denied"), "/x");
        assert!(matches!(denied, SftpError::PermissionDenied { .. }));
    }

    #[tokio::test]
    async fn a_download_never_targets_a_folder_or_a_relative_path() {
        let dir = tempfile::tempdir().expect("temp dir");
        assert!(matches!(
            check_download_target(Path::new("relative.txt"), false).await,
            Err(SftpError::InvalidPath(_))
        ));
        assert!(matches!(
            check_download_target(dir.path(), true).await,
            Err(SftpError::Exists { is_dir: true, .. })
        ));
        let missing_parent = dir.path().join("nope").join("f.txt");
        assert!(matches!(
            check_download_target(&missing_parent, false).await,
            Err(SftpError::Local { .. })
        ));
    }

    #[tokio::test]
    async fn an_existing_download_target_needs_the_overwrite_flag() {
        let dir = tempfile::tempdir().expect("temp dir");
        let target = dir.path().join("f.txt");
        assert!(check_download_target(&target, false).await.is_ok());
        std::fs::write(&target, b"old").expect("write");
        assert!(matches!(
            check_download_target(&target, false).await,
            Err(SftpError::Exists { is_dir: false, .. })
        ));
        assert!(check_download_target(&target, true).await.is_ok());
    }

    #[tokio::test]
    async fn an_upload_source_is_a_file_and_never_a_folder() {
        let dir = tempfile::tempdir().expect("temp dir");
        let file = dir.path().join("a.txt");
        std::fs::write(&file, b"abc").expect("write");
        let meta = check_local_source(&file).await.expect("a file");
        assert_eq!(meta.len(), 3);
        assert!(matches!(
            check_local_source(dir.path()).await,
            Err(SftpError::IsFolder { .. })
        ));
        assert!(matches!(
            check_local_source(&dir.path().join("missing")).await,
            Err(SftpError::Local { .. })
        ));
    }

    #[tokio::test]
    async fn cancellation_wins_over_pending_work() {
        let (tx, mut rx) = watch::channel(false);
        let pending = or_cancelled(&mut rx, std::future::pending::<()>());
        tx.send(true).expect("receiver alive");
        assert!(matches!(pending.await, Err(SftpError::Cancelled)));
    }

    #[tokio::test]
    async fn finished_work_is_not_reported_as_cancelled() {
        let (_tx, mut rx) = watch::channel(false);
        let value = or_cancelled(&mut rx, async { 7 }).await;
        assert!(matches!(value, Ok(7)));
    }

    #[tokio::test]
    async fn a_dropped_sender_cancels() {
        let (tx, mut rx) = watch::channel(false);
        drop(tx);
        assert!(matches!(
            or_cancelled(&mut rx, std::future::pending::<()>()).await,
            Err(SftpError::Cancelled)
        ));
    }
}
