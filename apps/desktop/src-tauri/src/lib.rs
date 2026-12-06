#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
mod android_documents;
mod app_error;
mod commands;
#[cfg(not(target_os = "android"))]
mod keygen;
mod secrets;
mod state;
pub mod sync;
// The Google Play edition of the Android app is updated by Play: it gets a
// stand-in that never contacts GitHub (see the module).
#[cfg_attr(all(target_os = "android", feature = "play"), path = "updates/play.rs")]
mod updates;

use std::sync::OnceLock;

use tauri::Manager;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::prelude::*;

pub use app_error::CommandError;
pub use state::sessions::spawn_connection;
pub use state::sessions::{LocalOpened, open_local};
pub use state::{
    AppState, AuthPrompts, ForwardUpdate, HostKeyPrompts, SessionInfo, SessionManager,
    SessionStatusDto, SessionUpdate,
};

pub use state::{SftpManager, TransferUpdate};

#[cfg_attr(target_os = "android", tauri::mobile_entry_point)]
pub fn run() {
    let app = match build() {
        Ok(app) => app,
        Err(error) => {
            eprintln!("termru: fatal: {error}");
            std::process::exit(1);
        }
    };

    // Single owner across windows: on exit, close every live session so no
    // SSH connection outlives the process (orphan prevention).
    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<AppState>() {
                state.sync_scheduler.shutdown();
                tauri::async_runtime::block_on(state.sessions.shutdown());
            }
        }
    });
}

fn build() -> tauri::Result<tauri::App> {
    let builder = tauri::Builder::default();
    #[cfg(not(target_os = "android"))]
    let builder = builder
        // The plugin has to be registered first: it decides whether this
        // process is the first instance.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // A second launch does not open a second window: it focuses the
            // one that is already running.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        // Desktop file pickers for identities and SFTP. Android imports a
        // user-selected Document through the WebView's file input.
        .plugin(tauri_plugin_dialog::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_documents::init());
    // The Kotlin updater is not part of the Play edition.
    #[cfg(all(target_os = "android", not(feature = "play")))]
    let builder = builder.plugin(updates::android_plugin());
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(updates::UpdateState::default())
        // A link in terminal output opens in the system browser. The
        // capability allows only http, https and mailto addresses.
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // A window that is closed releases its views. A session that no
        // window shows any more is not closed at once (its tab may be moving
        // to a window that has not attached yet): its connection task closes
        // it when no view attached within the grace period.
        .on_window_event(|window, event| {
            #[cfg(not(target_os = "android"))]
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                commands::windows::docking_window_focus(window.app_handle(), window.label());
            }
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            let state = window.app_handle().state::<AppState>();
            #[cfg(not(target_os = "android"))]
            commands::windows::docking_window_destroyed(
                window.app_handle(),
                window.label(),
                &state,
            );
            state.sessions.drop_window_views(window.label());
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            init_logging(&data_dir);
            install_panic_hook();
            #[cfg(target_os = "android")]
            android::init_keyring();
            let store = termru_store::Store::open(&data_dir.join("termru.sqlite"))
                .map_err(Box::<dyn std::error::Error>::from)?;
            app.manage(AppState::new(store, handle, data_dir));
            #[cfg(not(target_os = "android"))]
            app.manage(commands::windows::DockBroker::default());
            #[cfg(target_os = "linux")]
            app.manage(commands::windows::NativeDock::default());
            apply_window_decorations(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info::app_info,
            updates::update_check,
            updates::update_download,
            updates::update_cancel,
            updates::update_install,
            updates::update_open_release,
            #[cfg(target_os = "linux")]
            updates::update_save_package,
            commands::hosts::host_list,
            commands::hosts::host_save,
            commands::hosts::host_exec_review,
            commands::hosts::host_exec_approve,
            commands::hosts::host_delete,
            commands::hosts::recent_list,
            commands::hosts::host_set_favorite,
            commands::hosts::group_list,
            commands::hosts::group_save,
            commands::hosts::group_delete,
            commands::hosts::tag_list,
            commands::hosts::tag_save,
            commands::hosts::tag_delete,
            commands::hosts::identity_list,
            #[cfg(target_os = "android")]
            android::identity_import,
            #[cfg(target_os = "android")]
            android::identity_forget,
            #[cfg(target_os = "android")]
            android::identity_generate_android,
            #[cfg(target_os = "android")]
            android::identity_public_key_android,
            #[cfg(target_os = "android")]
            android::identity_attach_android,
            #[cfg(target_os = "android")]
            android::identity_unlink_android,
            #[cfg(not(target_os = "android"))]
            commands::hosts::identity_save,
            #[cfg(not(target_os = "android"))]
            commands::hosts::identity_delete,
            #[cfg(not(target_os = "android"))]
            commands::hosts::identity_bindings,
            #[cfg(not(target_os = "android"))]
            commands::hosts::identity_bind,
            #[cfg(not(target_os = "android"))]
            commands::hosts::identity_unbind,
            #[cfg(not(target_os = "android"))]
            commands::identity_keys::identity_generate,
            #[cfg(not(target_os = "android"))]
            commands::identity_keys::identity_public_key,
            commands::prefs::prefs_get,
            commands::prefs::prefs_set,
            commands::sessions::session_open,
            commands::sessions::session_open_local,
            commands::sessions::session_retry,
            commands::sessions::session_duplicate,
            commands::sessions::session_close,
            commands::sessions::session_write,
            commands::sessions::session_resize,
            commands::sessions::session_list,
            commands::sessions::session_attach,
            commands::sessions::session_detach,
            commands::sessions::host_key_prompt_resolve,
            commands::sessions::auth_prompt_resolve,
            commands::sftp::sftp_list,
            commands::sftp::sftp_stat,
            commands::sftp::sftp_mkdir,
            commands::sftp::sftp_rename,
            commands::sftp::sftp_delete,
            #[cfg(not(target_os = "android"))]
            commands::sftp::sftp_upload,
            #[cfg(not(target_os = "android"))]
            commands::sftp::sftp_download,
            commands::sftp::sftp_cancel,
            #[cfg(target_os = "android")]
            android_documents::sftp_pick_document,
            #[cfg(target_os = "android")]
            android_documents::sftp_discard_document,
            #[cfg(target_os = "android")]
            android_documents::sftp_upload_document,
            #[cfg(target_os = "android")]
            android_documents::sftp_download_document,
            #[cfg(not(target_os = "android"))]
            commands::clipboard::clipboard_read_text,
            #[cfg(not(target_os = "android"))]
            commands::clipboard::clipboard_write_text,
            commands::layout::layout_save,
            commands::layout::layout_load,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_open_session,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_close,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_offer,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_claim,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_attach,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_commit,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_cancel,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_result,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_route,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_transport,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_native_begin,
            #[cfg(not(target_os = "android"))]
            commands::windows::window_dock_native_abort,
            commands::secrets::secret_set,
            commands::secrets::secret_delete,
            commands::secrets::secret_has,
            #[cfg(not(target_os = "android"))]
            commands::ssh_import::ssh_config_preview,
            #[cfg(not(target_os = "android"))]
            commands::ssh_import::ssh_config_import,
            #[cfg(target_os = "android")]
            commands::ssh_import::ssh_config_preview_android,
            #[cfg(target_os = "android")]
            commands::ssh_import::ssh_config_import_android,
            commands::sync::sync_status,
            commands::sync::sync_sign_in,
            commands::sync::sync_sign_out,
            commands::sync::sync_now,
            commands::sync::sync_conflicts,
            commands::sync::sync_resolve_conflict,
            commands::sync::sync_delete_account,
            commands::sync::sync_devices,
            commands::sync::sync_rename_device,
            commands::sync::sync_revoke_device,
        ])
        .build(tauri::generate_context!())
}

/// Keeps the non-blocking writer's flush guard alive for the process
/// lifetime (dropping it would stop writing to the log file).
static LOG_GUARD: OnceLock<tracing_appender::non_blocking::WorkerGuard> = OnceLock::new();

/// The window chrome differs per platform (Doc A.01): Linux keeps the
/// native decorations (the in-app titlebar is a drag region + breadcrumb
/// only — documented deviation from the mockup), Windows turns decorations
/// off for the custom minimize/maximize/close controls, and macOS uses the
/// overlay titlebar for the native traffic lights (also set in
/// `tauri.macos.conf.json`, which is the only place `hiddenTitle` can be
/// configured).
fn apply_window_decorations(app: &tauri::App) {
    #[cfg(target_os = "windows")]
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_decorations(false);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_title_bar_style(tauri::TitleBarStyle::Overlay);
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = app;
}

/// Logs to stderr **and** to a daily rotating file in the app data dir.
/// Secrets never reach the log: credential values are never formatted.
fn init_logging(data_dir: &std::path::Path) {
    init_logging_in(&data_dir.join("logs"));
}

/// Initializes logging into `log_dir` (stderr + a daily rotating file).
fn init_logging_in(log_dir: &std::path::Path) {
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,termru=debug"));
    init_logging_with_filter(log_dir, filter);
}

fn init_logging_with_filter(log_dir: &std::path::Path, filter: EnvFilter) {
    if std::fs::create_dir_all(log_dir).is_err() {
        // Logging to a file is best-effort; stderr keeps working.
        tracing_subscriber::registry()
            .with(filter)
            .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
            .init();
        return;
    }

    let appender = tracing_appender::rolling::daily(log_dir, "termru.log");
    let (writer, guard) = tracing_appender::non_blocking(appender);
    let _ = LOG_GUARD.set(guard);

    tracing_subscriber::registry()
        .with(filter)
        .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
        .with(tracing_subscriber::fmt::layer().with_writer(writer))
        .init();
}

/// Panic hygiene: record the panic (with location) in the log before the
/// default hook prints it, so a crash is diagnosable after the fact.
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        tracing::error!(
            panic = %info,
            location = ?info.location(),
            "application panicked"
        );
        default_hook(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use termru_ssh::SecretValue;

    const PASSWORD: &str = "audit-password-4f2c9a";
    const PASSPHRASE: &str = "audit-passphrase-8b71de";

    fn log_files(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(Result::ok)
                    .map(|entry| entry.path())
                    .filter(|path| path.is_file())
                    .collect()
            })
            .unwrap_or_default();
        files.sort();
        files
    }

    /// The app's log files must never contain secret material.
    #[test]
    fn log_files_never_contain_secret_material() {
        let dir = tempfile::tempdir().expect("temp dir");
        let log_dir = dir.path().join("logs");

        // Exercise the real writers with the level needed for this audit,
        // independently of the developer's RUST_LOG setting.
        init_logging_with_filter(&log_dir, EnvFilter::new("info,termru=debug"));

        // Exercise the paths that touch credentials: both values are wrapped
        // in the redacting `SecretValue`, and `AuthChoice`'s `Debug` is
        // redacted as well.
        let password = SecretValue::new(PASSWORD.to_string());
        let passphrase = SecretValue::new(PASSPHRASE.to_string());
        let auth = termru_ssh::AuthChoice::PrivateKey {
            key_path: std::path::PathBuf::from("/home/user/.ssh/id_ed25519"),
            passphrase: Some(passphrase),
            identity: None,
        };
        tracing::info!("connecting with {auth:?} and password {password:?}");
        tracing::warn!("retrying the connection for the same host");

        // The non-blocking writer flushes asynchronously: wait for the
        // expected line to appear before auditing the file.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut content = String::new();
        while std::time::Instant::now() < deadline {
            content = log_files(&log_dir)
                .iter()
                .filter_map(|file| std::fs::read_to_string(file).ok())
                .collect::<Vec<_>>()
                .join("");
            if content.contains("SecretValue([redacted])") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }

        assert!(
            !content.contains(PASSWORD),
            "the log file contains the password:\n{content}"
        );
        assert!(
            !content.contains(PASSPHRASE),
            "the log file contains the passphrase:\n{content}"
        );
        assert!(
            content.contains("SecretValue([redacted])"),
            "expected a redacted secret in the log:\n{content}"
        );
    }
}
