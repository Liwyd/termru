//! The Google Play edition (`--features play`, Android only).
//!
//! Google Play delivers the updates of this edition, so it never asks GitHub
//! for a release, downloads a package or opens Android's package installer:
//! there is no Kotlin updater plugin in this build either. The web bundle of
//! the edition does not call these commands; they exist so that the command
//! list in `lib.rs` is the same for every edition, and a call that does reach
//! one gets a plain answer instead of a missing command.

use crate::app_error::CommandError;

/// Nothing to track in this edition.
#[derive(Default)]
pub(crate) struct UpdateState;

fn delivered_by_play() -> CommandError {
    CommandError::with_code(
        "updates_unavailable",
        "Google Play delivers the updates of this edition of Termru",
    )
}

#[tauri::command]
pub(crate) async fn update_check() -> Result<(), CommandError> {
    Err(delivered_by_play())
}

#[tauri::command]
pub(crate) async fn update_download() -> Result<(), CommandError> {
    Err(delivered_by_play())
}

#[tauri::command]
pub(crate) async fn update_cancel() -> Result<(), CommandError> {
    Err(delivered_by_play())
}

#[tauri::command]
pub(crate) async fn update_install() -> Result<(), CommandError> {
    Err(delivered_by_play())
}

#[tauri::command]
pub(crate) async fn update_open_release() -> Result<(), CommandError> {
    Err(delivered_by_play())
}
