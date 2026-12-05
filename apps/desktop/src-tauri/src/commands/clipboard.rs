//! The plain-text clipboard of the desktop app.
//!
//! The webview reads and writes the clipboard through these two commands
//! instead of the clipboard plugin. The plugin goes through `arboard`, and on
//! GNOME `arboard` falls back to X11 through XWayland (Mutter has no
//! data-control protocol). Mutter hands the clipboard only to the X11 client
//! that has the keyboard focus, and Termru's window is a native Wayland
//! surface, so every read failed and a written selection could be lost.
//!
//! On Linux the commands use the GTK clipboard of this process, which speaks
//! the protocol of the window's own display (Wayland, X11 or the Flatpak
//! portal). On Windows and macOS they use `arboard`, as the plugin did.
//!
//! A clipboard that is empty or holds something other than text is not an
//! error: the answer is an empty string. An error means the clipboard could
//! not be reached.

use crate::app_error::CommandError;
use tauri::AppHandle;

/// Reads the clipboard as plain text (an empty string when there is none).
#[tauri::command]
pub async fn clipboard_read_text(app: AppHandle) -> Result<String, CommandError> {
    platform::read_text(&app).await
}

/// Replaces the clipboard with plain text.
#[tauri::command]
pub async fn clipboard_write_text(app: AppHandle, text: String) -> Result<(), CommandError> {
    platform::write_text(&app, text).await
}

#[cfg(target_os = "linux")]
mod platform {
    use std::time::Duration;

    use tauri::AppHandle;
    use tokio::sync::oneshot;

    use crate::app_error::CommandError;

    /// How long a read waits for the owner of the selection. An owner that
    /// never answers must not hold the command (and the paste) forever.
    const READ_TIMEOUT: Duration = Duration::from_secs(3);

    pub async fn read_text(app: &AppHandle) -> Result<String, CommandError> {
        let (send, receive) = oneshot::channel();
        // GTK is single-threaded: the request is made on its main thread.
        // The callback runs there later, from the main loop, so the loop is
        // never blocked while the owner of the selection answers.
        run_on_main_thread(app, move || {
            gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).request_text(move |_, text| {
                // The receiver is gone when the read timed out: nobody is
                // waiting for the text any more.
                let _ = send.send(text.map(str::to_owned));
            });
        })?;
        await_text(receive, READ_TIMEOUT).await
    }

    pub async fn write_text(app: &AppHandle, text: String) -> Result<(), CommandError> {
        let (send, receive) = oneshot::channel();
        run_on_main_thread(app, move || {
            let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
            // No `store()`: on X11 with a clipboard manager it waits in a
            // nested loop on the main thread, which would freeze every window.
            clipboard.set_text(&text);
            let _ = send.send(());
        })?;
        receive.await.map_err(|_| {
            tracing::warn!("the clipboard write was dropped before it ran");
            CommandError::new("Could not write to the clipboard")
        })
    }

    fn run_on_main_thread(
        app: &AppHandle,
        job: impl FnOnce() + Send + 'static,
    ) -> Result<(), CommandError> {
        app.run_on_main_thread(job).map_err(|error| {
            tracing::warn!(%error, "the clipboard job could not reach the main thread");
            CommandError::new("The clipboard is not available")
        })
    }

    /// Waits for the answer of a read. `None` (nothing, or something other
    /// than text) is an empty string; no answer in time is an error.
    async fn await_text(
        reply: oneshot::Receiver<Option<String>>,
        limit: Duration,
    ) -> Result<String, CommandError> {
        match tokio::time::timeout(limit, reply).await {
            Ok(Ok(text)) => Ok(text.unwrap_or_default()),
            Ok(Err(_)) => {
                tracing::warn!("the clipboard read was dropped before it was answered");
                Err(CommandError::new("Could not read the clipboard"))
            }
            Err(_) => {
                tracing::warn!("the clipboard did not answer in time");
                Err(CommandError::new("The clipboard did not answer in time"))
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[tokio::test(start_paused = true)]
        async fn text_is_passed_on() {
            let (send, receive) = oneshot::channel();
            let _ = send.send(Some("echo ok\n".to_string()));
            let text = await_text(receive, READ_TIMEOUT).await;
            assert_eq!(text.expect("text"), "echo ok\n");
        }

        #[tokio::test(start_paused = true)]
        async fn an_empty_clipboard_is_an_empty_string_not_an_error() {
            let (send, receive) = oneshot::channel();
            let _ = send.send(None);
            let text = await_text(receive, READ_TIMEOUT).await;
            assert_eq!(text.expect("an empty clipboard is not an error"), "");
        }

        #[tokio::test(start_paused = true)]
        async fn an_owner_that_never_answers_times_out() {
            // Keep the sender alive: the owner is still thinking.
            let (_send, receive) = oneshot::channel::<Option<String>>();
            let error = await_text(receive, READ_TIMEOUT)
                .await
                .expect_err("a read without an answer fails");
            assert_eq!(error.message, "The clipboard did not answer in time");
        }

        #[tokio::test(start_paused = true)]
        async fn a_dropped_request_is_an_error() {
            let (send, receive) = oneshot::channel::<Option<String>>();
            drop(send);
            let error = await_text(receive, READ_TIMEOUT)
                .await
                .expect_err("a dropped request fails");
            assert_eq!(error.message, "Could not read the clipboard");
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod platform {
    use tauri::AppHandle;

    use crate::app_error::CommandError;

    pub async fn read_text(_app: &AppHandle) -> Result<String, CommandError> {
        blocking(read_native).await
    }

    pub async fn write_text(_app: &AppHandle, text: String) -> Result<(), CommandError> {
        blocking(move || write_native(&text)).await
    }

    /// The system clipboard may block (a held clipboard on Windows): it runs
    /// off the async workers.
    async fn blocking<T: Send + 'static>(
        job: impl FnOnce() -> Result<T, CommandError> + Send + 'static,
    ) -> Result<T, CommandError> {
        tauri::async_runtime::spawn_blocking(job)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "the clipboard job did not finish");
                CommandError::new("The clipboard is not available")
            })?
    }

    fn read_native() -> Result<String, CommandError> {
        let mut clipboard = open()?;
        match clipboard.get_text() {
            Ok(text) => Ok(text),
            Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
            Err(error) => {
                tracing::warn!(%error, "the clipboard could not be read");
                Err(CommandError::new("Could not read the clipboard"))
            }
        }
    }

    fn write_native(text: &str) -> Result<(), CommandError> {
        open()?.set_text(text).map_err(|error| {
            tracing::warn!(%error, "the clipboard could not be written");
            CommandError::new("Could not write to the clipboard")
        })
    }

    fn open() -> Result<arboard::Clipboard, CommandError> {
        arboard::Clipboard::new().map_err(|error| {
            tracing::warn!(%error, "the clipboard could not be opened");
            CommandError::new("The clipboard is not available")
        })
    }
}
