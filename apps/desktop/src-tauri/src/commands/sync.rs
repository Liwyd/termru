//! Commands of the sync feature.
//!
//! The frontend never sees a token: it asks the backend to sign in, and the
//! backend keeps the tokens in the OS credential store.

use tauri::State;

use crate::app_error::CommandError;
use crate::state::AppState;
use crate::sync::client::{DeviceView, SyncError};
use crate::sync::{ConflictView, SyncOutcome, SyncStatus};

/// The current state of the sync feature.
#[tauri::command]
pub fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, CommandError> {
    Ok(state.sync.status()?)
}

/// Signs in to the sync server and stores the tokens in the credential store.
#[tauri::command]
pub async fn sync_sign_in(
    state: State<'_, AppState>,
    server_url: String,
    email: String,
    password: String,
    device_name: String,
) -> Result<SyncStatus, CommandError> {
    state
        .sync
        .sign_in(&server_url, &email, &password, &device_name)
        .await?;
    // Pull hosts before the encrypted vault so saved passwords are only
    // restored after their targets are available for validation.
    if let Err(error) = state.sync.run_cycle().await {
        state.sync.record_failure(&error.to_string());
        return Err(error.into());
    }
    Ok(state.sync.status()?)
}

/// Forgets the tokens and the server configuration.
#[tauri::command]
pub fn sync_sign_out(state: State<'_, AppState>) -> Result<(), CommandError> {
    state.sync.sign_out()
}

/// Runs one sync cycle.
#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>) -> Result<SyncOutcome, CommandError> {
    match state.sync.run_cycle().await {
        Ok(outcome) => Ok(outcome),
        Err(error) => {
            // Keep the failure for the UI, but report it to the user too.
            state.sync.record_failure(&error.to_string());
            Err(error.into())
        }
    }
}

/// Deletes the account on the sync server (the server checks the password
/// again), then forgets the server on this device. The hosts, identities and
/// preferences stay. Returns the status of the signed-out device.
#[tauri::command]
pub async fn sync_delete_account(
    state: State<'_, AppState>,
    password: String,
) -> Result<SyncStatus, CommandError> {
    state.sync.delete_account(&password).await?;
    Ok(state.sync.status()?)
}

/// The devices of the account.
#[tauri::command]
pub async fn sync_devices(state: State<'_, AppState>) -> Result<Vec<DeviceView>, CommandError> {
    Ok(state.sync.devices().await?)
}

/// Renames a device of the account.
#[tauri::command]
pub async fn sync_rename_device(
    state: State<'_, AppState>,
    device_id: String,
    name: String,
) -> Result<(), CommandError> {
    let id = parse_device_id(&device_id)?;
    state.sync.rename_device(id, &name).await?;
    Ok(())
}

/// Revokes a device of the account: its tokens stop working at once.
#[tauri::command]
pub async fn sync_revoke_device(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<(), CommandError> {
    let id = parse_device_id(&device_id)?;
    state.sync.revoke_device(id).await?;
    Ok(())
}

fn parse_device_id(value: &str) -> Result<uuid::Uuid, CommandError> {
    uuid::Uuid::parse_str(value.trim()).map_err(|_| CommandError::new("the device id is not valid"))
}

/// The open conflicts.
#[tauri::command]
pub fn sync_conflicts(state: State<'_, AppState>) -> Result<Vec<ConflictView>, CommandError> {
    Ok(state.sync.conflicts()?)
}

/// Resolves a conflict in favour of the local or the remote copy.
#[tauri::command]
pub fn sync_resolve_conflict(
    state: State<'_, AppState>,
    record_id: String,
    keep_local: bool,
) -> Result<(), CommandError> {
    state.sync.resolve_conflict(&record_id, keep_local)?;
    Ok(())
}

impl From<SyncError> for CommandError {
    fn from(value: SyncError) -> Self {
        CommandError::new(value.to_string())
    }
}
