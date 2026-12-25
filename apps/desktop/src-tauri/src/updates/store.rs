//! A store-distributed Android build never checks GitHub for its own updates.

use crate::app_error::CommandError;

#[derive(Default)]
pub(crate) struct UpdateState;

#[cfg(feature = "myket")]
const STORE: &str = "Myket";
#[cfg(not(feature = "myket"))]
const STORE: &str = "Google Play";

fn delivered_by_store() -> CommandError {
    CommandError::with_code(
        "updates_unavailable",
        format!("{STORE} delivers the updates of this edition of Termru"),
    )
}

#[tauri::command]
pub(crate) async fn update_check() -> Result<(), CommandError> {
    Err(delivered_by_store())
}

#[tauri::command]
pub(crate) async fn update_download() -> Result<(), CommandError> {
    Err(delivered_by_store())
}

#[tauri::command]
pub(crate) async fn update_cancel() -> Result<(), CommandError> {
    Err(delivered_by_store())
}

#[tauri::command]
pub(crate) async fn update_install() -> Result<(), CommandError> {
    Err(delivered_by_store())
}

#[tauri::command]
pub(crate) async fn update_open_release() -> Result<(), CommandError> {
    Err(delivered_by_store())
}
