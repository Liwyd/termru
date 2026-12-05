//! File commands: the SFTP pane of a session.
//!
//! Every command names the session whose connection it uses; nothing here
//! opens a connection (see `state::sftp`). Remote paths are POSIX strings,
//! local paths are absolute paths the user picked in a dialog or dropped on
//! the window. Failures carry a stable `code` next to the message
//! (`CommandError::code`): `exists` is a question for the user, not an error.

#[cfg(not(target_os = "android"))]
use std::path::PathBuf;

use serde::Serialize;
use tauri::State;
#[cfg(not(target_os = "android"))]
use tauri::ipc::Channel;
use termru_ssh::{Listing, SftpEntry};

use crate::app_error::CommandError;
use crate::state::AppState;
#[cfg(not(target_os = "android"))]
use crate::state::{Direction, TransferRequest, TransferUpdate};

/// What `sftp_delete` removed.
#[derive(Debug, Clone, Serialize)]
pub struct Deleted {
    /// Files, links and folders that are gone (a folder counts once).
    pub removed: usize,
}

/// Lists a folder (`""` and `~` are the home folder). The answer carries the
/// canonical path, so the caller shows where it really is.
#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<Listing, CommandError> {
    let listing = state
        .sftp
        .run(&state.sessions, &session_id, true, |client| {
            let path = path.clone();
            async move { client.list(&path).await }
        })
        .await?;
    Ok(listing)
}

/// One entry, without following a link.
#[tauri::command]
pub async fn sftp_stat(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpEntry, CommandError> {
    let entry = state
        .sftp
        .run(&state.sessions, &session_id, true, |client| {
            let path = path.clone();
            async move { client.stat(&path).await }
        })
        .await?;
    Ok(entry)
}

/// Creates a folder. A name that is taken is `code: "exists"`.
#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), CommandError> {
    state
        .sftp
        .run(&state.sessions, &session_id, false, |client| {
            let path = path.clone();
            async move { client.mkdir(&path).await }
        })
        .await?;
    Ok(())
}

/// Renames or moves an entry. A target that exists is `code: "exists"`
/// unless `overwrite`; a folder is never replaced.
#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    from: String,
    to: String,
    overwrite: bool,
) -> Result<(), CommandError> {
    state
        .sftp
        .run(&state.sessions, &session_id, false, |client| {
            let (from, to) = (from.clone(), to.clone());
            async move { client.rename(&from, &to, overwrite).await }
        })
        .await?;
    Ok(())
}

/// Deletes a file or a link, or a folder: an empty one, or with `recursive`
/// everything in it (the window asks before it sets that flag). A folder that
/// still has entries without the flag is `code: "not_empty"`.
#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    recursive: bool,
) -> Result<Deleted, CommandError> {
    let removed = state
        .sftp
        .run(&state.sessions, &session_id, false, |client| {
            let path = path.clone();
            async move { client.remove(&path, recursive).await }
        })
        .await?;
    Ok(Deleted { removed })
}

/// Starts uploading a local file. Returns the transfer id at once; progress
/// and the end come on `channel`. A target that exists is `code: "exists"`
/// unless `overwrite`.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn sftp_upload(
    state: State<'_, AppState>,
    session_id: String,
    local_path: String,
    remote_path: String,
    overwrite: bool,
    channel: Channel<TransferUpdate>,
) -> Result<String, CommandError> {
    state
        .sftp
        .start_transfer(
            &state.sessions,
            TransferRequest {
                session_id,
                direction: Direction::Upload,
                local: PathBuf::from(local_path),
                remote: remote_path,
                overwrite,
            },
            channel,
        )
        .await
}

/// Starts downloading a remote file to `local_path`. An existing local file
/// is replaced only with `overwrite` (the save dialog already asked).
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn sftp_download(
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    local_path: String,
    overwrite: bool,
    channel: Channel<TransferUpdate>,
) -> Result<String, CommandError> {
    state
        .sftp
        .start_transfer(
            &state.sessions,
            TransferRequest {
                session_id,
                direction: Direction::Download,
                local: PathBuf::from(local_path),
                remote: remote_path,
                overwrite,
            },
            channel,
        )
        .await
}

/// Stops a transfer. False when it is not running any more.
#[tauri::command]
pub fn sftp_cancel(state: State<'_, AppState>, transfer_id: String) -> Result<bool, CommandError> {
    Ok(state.sftp.cancel(&transfer_id))
}
