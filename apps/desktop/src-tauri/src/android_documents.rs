//! Bridges user-selected Android documents to the existing SFTP engine.
//! The WebView receives a one-use document reference and transfer events.
//! The bytes move through the app's private cache in bounded buffers.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, State, Wry};
use termru_ssh::SftpError;
use tokio::sync::watch;
use uuid::Uuid;

use crate::app_error::CommandError;
use crate::state::{AppState, TransferUpdate};

const STAGING_DIR: &str = "sftp-staging";

pub(crate) struct Documents {
    plugin: PluginHandle<Wry>,
    cache: PathBuf,
}

pub(crate) fn init() -> TauriPlugin<Wry> {
    Builder::new("termru-documents")
        .setup(|app, api| {
            let cache = app.path().app_cache_dir()?.join(STAGING_DIR);
            // The Android process owns this directory. Remove cache files
            // left by a previous process killed during a transfer.
            if let Err(error) = std::fs::remove_dir_all(&cache)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!(%error, "could not clear the SFTP staging directory");
            }
            app.manage(Documents {
                plugin: api.register_android_plugin("com.liwyd.termru", "DocumentsPlugin")?,
                cache,
            });
            Ok(())
        })
        .build()
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SelectedDocument {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct Selection {
    document: Option<SelectedDocument>,
}

#[derive(Debug, Copy, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Phase {
    ReadingDocument,
    Uploading,
    Downloading,
    ChoosingDestination,
    SavingDocument,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum DocumentUpdate {
    Transfer(TransferUpdate),
    Phase { kind: &'static str, phase: Phase },
}

#[derive(Deserialize)]
struct CopyProgress {
    done: u64,
    total: u64,
    saving: bool,
}

#[derive(Deserialize)]
struct CopyResult {
    cancelled: bool,
}

fn native_error(error: PluginInvokeError) -> CommandError {
    match error {
        PluginInvokeError::InvokeRejected(response) => {
            let message = response
                .message
                .unwrap_or_else(|| "Android could not open the document".into());
            CommandError::with_code(
                response.code.as_deref().unwrap_or("document_error"),
                message,
            )
        }
        _ => CommandError::with_code(
            "document_error",
            "Android could not access the document picker",
        ),
    }
}

#[tauri::command]
pub(crate) async fn sftp_pick_document(
    state: State<'_, AppState>,
    documents: State<'_, Documents>,
    session_id: String,
) -> Result<Option<SelectedDocument>, CommandError> {
    if state.sessions.engine_session(&session_id).is_none() {
        return Err(SftpError::ConnectionLost.into());
    }
    let result = documents
        .plugin
        .run_mobile_plugin_async::<Selection>(
            "pickUpload",
            serde_json::json!({ "sessionId": session_id }),
        )
        .await
        .map_err(native_error)?;
    Ok(result.document)
}

#[tauri::command]
pub(crate) async fn sftp_discard_document(
    documents: State<'_, Documents>,
    document_id: String,
) -> Result<(), CommandError> {
    documents
        .plugin
        .run_mobile_plugin_async("discardUpload", serde_json::json!({ "id": document_id }))
        .await
        .map_err(native_error)
}

struct Transfer {
    id: String,
    local: PathBuf,
    plugin: PluginHandle<Wry>,
    updates: Channel<DocumentUpdate>,
    sender: Arc<watch::Sender<bool>>,
    cancelled: watch::Receiver<bool>,
}

impl Transfer {
    fn update(&self, update: DocumentUpdate) {
        if self.updates.send(update).is_err() {
            let _ = self.sender.send(true);
        }
    }

    fn phase(&self, phase: Phase) {
        self.update(DocumentUpdate::Phase {
            kind: "phase",
            phase,
        });
    }

    fn progress(&self, done: u64, total: u64) {
        self.update(DocumentUpdate::Transfer(TransferUpdate::Progress {
            done,
            total,
        }));
    }

    async fn native_copy(
        &self,
        command: &str,
        mut args: serde_json::Value,
        writing: bool,
    ) -> Result<(), CommandError> {
        let mut cancel = self.cancelled.clone();
        if *cancel.borrow() {
            return Err(SftpError::Cancelled.into());
        }
        args["id"] = serde_json::Value::String(self.id.clone());

        let copy = self
            .plugin
            .run_mobile_plugin_async::<CopyResult>(command, args);
        tokio::pin!(copy);
        let mut poll = tokio::time::interval(Duration::from_millis(250));
        poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut cancel_sent = false;
        let mut saving = false;
        loop {
            tokio::select! {
                // Dispatch the copy before telling the native side to cancel it.
                biased;
                result = &mut copy => {
                    let result = result.map_err(native_error)?;
                    if result.cancelled {
                        return Err(SftpError::Cancelled.into());
                    }
                    return Ok(());
                }
                _ = cancel.changed(), if !cancel_sent => {
                    cancel_sent = true;
                    let _ = self.plugin.run_mobile_plugin_async::<()>(
                        "cancelCopy", serde_json::json!({ "id": self.id }),
                    ).await;
                }
                _ = poll.tick() => {
                    if let Ok(progress) = self.plugin.run_mobile_plugin_async::<CopyProgress>(
                        "copyProgress", serde_json::json!({ "id": self.id }),
                    ).await {
                        if writing && progress.saving && !saving {
                            saving = true;
                            self.phase(Phase::SavingDocument);
                        }
                        if !writing || saving {
                            self.progress(progress.done, progress.total);
                        }
                    }
                }
            }
        }
    }
}

enum Request {
    Upload {
        document_id: String,
        overwrite: bool,
    },
    Download,
}

async fn start(
    state: &AppState,
    documents: &Documents,
    session_id: String,
    remote_path: String,
    updates: Channel<DocumentUpdate>,
    request: Request,
) -> Result<String, CommandError> {
    let client = state.sftp.client(&state.sessions, &session_id).await?;
    if let Request::Upload { overwrite, .. } = &request {
        client.check_upload_target(&remote_path, *overwrite).await?;
    } else {
        termru_ssh::sftp::check_path(&remote_path)?;
        termru_ssh::sftp::check_name(termru_ssh::sftp::file_name(&remote_path))?;
    }
    tokio::fs::create_dir_all(&documents.cache)
        .await
        .map_err(|_| {
            CommandError::with_code("local_io", "Could not open Termru's transfer cache")
        })?;

    let manager = state.sftp.clone();
    let id = Uuid::new_v4().to_string();
    let (sender, cancelled) = manager.register_transfer(&id, session_id.clone());
    if state.sessions.engine_session(&session_id).is_none() {
        let _ = sender.send(true);
    }
    let transfer = Transfer {
        local: documents.cache.join(&id),
        id: id.clone(),
        plugin: documents.plugin.clone(),
        updates,
        sender,
        cancelled,
    };
    tauri::async_runtime::spawn(async move {
        let progress = |done, total| transfer.progress(done, total);
        let result: Result<u64, CommandError> = async {
            match request {
                Request::Upload {
                    document_id,
                    overwrite,
                } => {
                    transfer.phase(Phase::ReadingDocument);
                    transfer
                        .native_copy(
                            "stageUpload",
                            serde_json::json!({ "documentId": document_id, "sessionId": session_id }),
                            false,
                        )
                        .await?;
                    transfer.phase(Phase::Uploading);
                    let bytes = client
                        .upload(
                            &transfer.local,
                            &remote_path,
                            overwrite,
                            &transfer.id,
                            progress,
                            transfer.cancelled.clone(),
                        )
                        .await?;
                    Ok(bytes)
                }
                Request::Download => {
                    transfer.phase(Phase::Downloading);
                    let bytes = client
                        .download(
                            &remote_path,
                            &transfer.local,
                            false,
                            &transfer.id,
                            progress,
                            transfer.cancelled.clone(),
                        )
                        .await?;
                    transfer.phase(Phase::ChoosingDestination);
                    transfer
                        .native_copy(
                            "saveDownload",
                            serde_json::json!({
                                "name": termru_ssh::sftp::file_name(&remote_path),
                            }),
                            true,
                        )
                        .await?;
                    Ok(bytes)
                }
            }
        }
        .await;
        let _ = tokio::fs::remove_file(&transfer.local).await;
        let update = match result {
            Ok(bytes) => TransferUpdate::Done { bytes },
            Err(error) if error.code.as_deref() == Some("cancelled") => TransferUpdate::Cancelled,
            Err(error) => TransferUpdate::Failed {
                code: error.code.unwrap_or_else(|| "document_error".into()),
                message: error.message,
            },
        };
        manager.finish(&transfer.id);
        transfer.update(DocumentUpdate::Transfer(update));
    });

    Ok(id)
}

#[tauri::command]
pub(crate) async fn sftp_upload_document(
    state: State<'_, AppState>,
    documents: State<'_, Documents>,
    session_id: String,
    document_id: String,
    remote_path: String,
    overwrite: bool,
    channel: Channel<DocumentUpdate>,
) -> Result<String, CommandError> {
    start(
        &state,
        &documents,
        session_id,
        remote_path,
        channel,
        Request::Upload {
            document_id,
            overwrite,
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn sftp_download_document(
    state: State<'_, AppState>,
    documents: State<'_, Documents>,
    session_id: String,
    remote_path: String,
    channel: Channel<DocumentUpdate>,
) -> Result<String, CommandError> {
    start(
        &state,
        &documents,
        session_id,
        remote_path,
        channel,
        Request::Download,
    )
    .await
}
