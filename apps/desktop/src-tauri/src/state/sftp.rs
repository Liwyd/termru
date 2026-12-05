//! The files of a session: one SFTP channel per session, opened on the
//! session's own connection, and the transfers that run on it.
//!
//! Nothing here connects to anything. [`SftpManager::client`] asks the
//! session (`Session::open_sftp`) for one more channel on the connection it
//! already has, so the login, the jump route and the host-key decision are
//! the session's. The channel is kept for as long as that connection lives;
//! after a reconnect (a new connection) the next call opens a new one.
//!
//! Transfers run in the background and report on the [`Channel`] the
//! window passed in. A window that goes away (its channel can no longer
//! send) cancels its transfers; a session that ends cancels its own.

use std::collections::HashMap;
#[cfg(not(target_os = "android"))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "android"))]
use tauri::ipc::Channel;
use termru_ssh::{Session, SftpClient, SftpError};
use tokio::sync::{Mutex as AsyncMutex, watch};

use super::sessions::SessionManager;
#[cfg(not(target_os = "android"))]
use crate::app_error::CommandError;

/// What a transfer tells the window that started it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TransferUpdate {
    /// About ten times a second while bytes move.
    Progress { done: u64, total: u64 },
    /// The last update of a transfer that finished.
    Done { bytes: u64 },
    /// The last update of a transfer that failed; `code` is `SftpError::code`.
    Failed { code: String, message: String },
    /// The last update of a transfer that was cancelled.
    Cancelled,
}

impl TransferUpdate {
    /// Only the desktop transfer path and the tests build a failure from an
    /// [`SftpError`]; Android reports failures from its own document errors.
    #[cfg(any(test, not(target_os = "android")))]
    pub(crate) fn failed(error: &SftpError) -> Self {
        match error {
            SftpError::Cancelled => Self::Cancelled,
            other => Self::Failed {
                code: other.code().to_string(),
                message: other.to_string(),
            },
        }
    }
}

/// The SFTP channel of a session, with the connection it belongs to.
struct Cached {
    connection: Session,
    client: SftpClient,
}

struct Transfer {
    session_id: String,
    cancel: Arc<watch::Sender<bool>>,
}

#[derive(Default)]
pub struct SftpManager {
    /// One slot per session; the slot's lock keeps two callers from opening
    /// two channels at once.
    clients: Mutex<HashMap<String, Arc<AsyncMutex<Option<Cached>>>>>,
    transfers: Mutex<HashMap<String, Transfer>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Which way a file moves.
#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Upload,
    Download,
}

/// What a transfer moves: a local file to or from a remote path.
#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone)]
pub struct TransferRequest {
    pub session_id: String,
    pub direction: Direction,
    pub local: PathBuf,
    pub remote: String,
    /// The caller agreed to replace what is at the target.
    pub overwrite: bool,
}

impl SftpManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// The SFTP client of a session: the cached channel while the connection
    /// it was opened on is the one the session has now, else a new channel.
    pub async fn client(
        &self,
        sessions: &SessionManager,
        session_id: &str,
    ) -> Result<SftpClient, SftpError> {
        if sessions.local_shell(session_id).is_some() {
            // The UI does not offer files for a local shell: this only answers
            // a caller that asks anyway.
            return Err(SftpError::InvalidPath(
                "a local terminal has no files to browse over SFTP".to_string(),
            ));
        }
        let Some(session) = sessions.engine_session(session_id) else {
            // Connecting, reconnecting, or gone: there is no connection to use.
            return Err(SftpError::ConnectionLost);
        };
        let slot = lock(&self.clients)
            .entry(session_id.to_string())
            .or_default()
            .clone();
        let mut cached = slot.lock().await;
        if let Some(entry) = cached.as_ref()
            && entry.connection.same_connection(&session)
            && !session.is_closed()
        {
            return Ok(entry.client.clone());
        }
        // The old channel (if any) belonged to a connection that is gone.
        *cached = None;
        let client = session.open_sftp().await?;
        *cached = Some(Cached {
            connection: session,
            client: client.clone(),
        });
        Ok(client)
    }

    /// Forgets the channel of a session after it proved dead.
    pub async fn invalidate(&self, session_id: &str) {
        let slot = lock(&self.clients).get(session_id).cloned();
        if let Some(slot) = slot {
            *slot.lock().await = None;
        }
    }

    /// Runs `operation` on the session's client. A channel found dead is
    /// dropped; `retry` runs the operation once more on a fresh channel (for
    /// operations that are safe to repeat).
    pub async fn run<T, F, Fut>(
        &self,
        sessions: &SessionManager,
        session_id: &str,
        retry: bool,
        operation: F,
    ) -> Result<T, SftpError>
    where
        F: Fn(SftpClient) -> Fut,
        Fut: std::future::Future<Output = Result<T, SftpError>>,
    {
        let client = self.client(sessions, session_id).await?;
        match operation(client).await {
            Err(error) if error.is_connection_lost() => {
                self.invalidate(session_id).await;
                if !retry {
                    return Err(error);
                }
                let client = self.client(sessions, session_id).await?;
                let result = operation(client).await;
                if matches!(&result, Err(error) if error.is_connection_lost()) {
                    self.invalidate(session_id).await;
                }
                result
            }
            other => other,
        }
    }

    /// Starts a transfer in the background and returns its id. An existing
    /// target the caller did not agree to replace is reported here, before
    /// anything starts (`code: "exists"`), so the window can ask.
    #[cfg(not(target_os = "android"))]
    pub async fn start_transfer(
        self: &Arc<Self>,
        sessions: &SessionManager,
        request: TransferRequest,
        updates: Channel<TransferUpdate>,
    ) -> Result<String, CommandError> {
        let TransferRequest {
            session_id,
            direction,
            local,
            remote,
            overwrite,
        } = request;
        if !local.is_absolute() {
            return Err(CommandError::with_code(
                "invalid_path",
                "The local path must be a full path",
            ));
        }
        let client = self.client(sessions, &session_id).await?;
        if direction == Direction::Upload {
            // A folder (or a missing file) is refused now, with a reason,
            // instead of after a transfer notice flashed up.
            termru_ssh::sftp::check_local_source(&local).await?;
            client.check_upload_target(&remote, overwrite).await?;
        }

        let id = uuid::Uuid::new_v4().to_string();
        let (cancel, cancel_rx) = self.register_transfer(&id, session_id);

        let transfer_id = id.clone();
        let manager = self.clone();
        tauri::async_runtime::spawn(async move {
            let progress_channel = updates.clone();
            let progress_cancel = cancel.clone();
            let progress = move |done: u64, total: u64| {
                // A window that cannot hear us any more has no use for the file.
                if progress_channel
                    .send(TransferUpdate::Progress { done, total })
                    .is_err()
                {
                    let _ = progress_cancel.send(true);
                }
            };
            let result = match direction {
                Direction::Upload => {
                    client
                        .upload(
                            &local,
                            &remote,
                            overwrite,
                            &transfer_id,
                            progress,
                            cancel_rx,
                        )
                        .await
                }
                Direction::Download => {
                    client
                        .download(
                            &remote,
                            &local,
                            overwrite,
                            &transfer_id,
                            progress,
                            cancel_rx,
                        )
                        .await
                }
            };
            let last = match &result {
                Ok(bytes) => TransferUpdate::Done { bytes: *bytes },
                Err(error) => {
                    tracing::debug!(code = error.code(), "a transfer ended without finishing");
                    TransferUpdate::failed(error)
                }
            };
            let _ = updates.send(last);
            manager.finish(&transfer_id);
        });
        Ok(id)
    }

    pub(crate) fn register_transfer(
        &self,
        id: &str,
        session_id: String,
    ) -> (Arc<watch::Sender<bool>>, watch::Receiver<bool>) {
        let (sender, receiver) = watch::channel(false);
        let sender = Arc::new(sender);
        lock(&self.transfers).insert(
            id.to_string(),
            Transfer {
                session_id,
                cancel: sender.clone(),
            },
        );
        (sender, receiver)
    }

    pub(crate) fn finish(&self, transfer_id: &str) {
        lock(&self.transfers).remove(transfer_id);
    }

    /// Asks a transfer to stop. False when there is no such transfer (it
    /// already finished).
    pub fn cancel(&self, transfer_id: &str) -> bool {
        match lock(&self.transfers).get(transfer_id) {
            Some(transfer) => {
                let _ = transfer.cancel.send(true);
                true
            }
            None => false,
        }
    }

    /// The session is over: its channel is dropped and its transfers stop.
    pub fn end_session(&self, session_id: &str) {
        lock(&self.clients).remove(session_id);
        for transfer in lock(&self.transfers)
            .values()
            .filter(|transfer| transfer.session_id == session_id)
        {
            let _ = transfer.cancel.send(true);
        }
    }

    /// How many transfers run (tests).
    #[cfg(any(test, not(target_os = "android")))]
    pub fn active_transfers(&self) -> usize {
        lock(&self.transfers).len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn register(manager: &SftpManager, id: &str, session: &str) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        lock(&manager.transfers).insert(
            id.to_string(),
            Transfer {
                session_id: session.to_string(),
                cancel: Arc::new(tx),
            },
        );
        rx
    }

    /// The frontend reads `kind` and these fields.
    #[test]
    fn transfer_updates_have_the_shape_the_window_reads() {
        let json = |update: &TransferUpdate| serde_json::to_string(update).expect("json");
        assert_eq!(
            json(&TransferUpdate::Progress { done: 5, total: 10 }),
            r#"{"kind":"progress","done":5,"total":10}"#
        );
        assert_eq!(
            json(&TransferUpdate::Done { bytes: 10 }),
            r#"{"kind":"done","bytes":10}"#
        );
        assert_eq!(json(&TransferUpdate::Cancelled), r#"{"kind":"cancelled"}"#);
        assert_eq!(
            json(&TransferUpdate::failed(&SftpError::PermissionDenied {
                path: "/root".into()
            })),
            r#"{"kind":"failed","code":"permission_denied","message":"Permission denied: /root"}"#
        );
    }

    /// A cancelled transfer is a `cancelled` update, never a failure.
    #[test]
    fn a_cancellation_is_not_reported_as_a_failure() {
        assert_eq!(
            TransferUpdate::failed(&SftpError::Cancelled),
            TransferUpdate::Cancelled
        );
    }

    #[test]
    fn cancel_stops_a_transfer_and_knows_when_there_is_none() {
        let manager = SftpManager::new();
        let rx = register(&manager, "t1", "s1");
        assert!(manager.cancel("t1"));
        assert!(*rx.borrow());
        assert!(!manager.cancel("t2"));
        manager.finish("t1");
        assert!(!manager.cancel("t1"));
        assert_eq!(manager.active_transfers(), 0);
    }

    /// A session that ends takes its transfers with it, and only its own.
    #[test]
    fn ending_a_session_cancels_its_transfers_only() {
        let manager = SftpManager::new();
        let mine = register(&manager, "t1", "s1");
        let also_mine = register(&manager, "t2", "s1");
        let other = register(&manager, "t3", "s2");
        manager.end_session("s1");
        assert!(*mine.borrow());
        assert!(*also_mine.borrow());
        assert!(!*other.borrow());
    }

    /// Without a connected session there is nothing to open a channel on:
    /// the answer is a lost connection (and no channel is made up).
    #[tokio::test]
    async fn a_session_that_is_not_connected_has_no_files() {
        let manager = SftpManager::new();
        let sessions = SessionManager::new();
        let error = manager
            .client(&sessions, "s-nobody")
            .await
            .expect_err("no such session");
        assert_eq!(error.code(), "connection_lost");
    }
}
