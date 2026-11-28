//! Local shells as sessions.
//!
//! A local session is registered like an SSH one (same ring, same views, same
//! orphan grace period), but there is nothing to connect and nothing to
//! reconnect: the shell is already running when the session appears, and when
//! the shell ends the session ends with it. The pump below is the whole
//! lifecycle: it forwards what the shell prints (coalesced like SSH output),
//! reports how it ended and releases the entry.

use std::collections::VecDeque;
use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::Channel;
use termru_pty::{PtyEvent, PtyOptions, PtySession};
use tokio::sync::{mpsc, watch};

use super::{
    EVENT_BUFFER, SessionManager, SessionStatusDto, SessionUpdate, ViewWatch, coalesce,
    deliver_data, deliver_exit, deliver_status,
};
use crate::app_error::CommandError;

/// What starting a local shell hands back to the frontend.
#[derive(Debug, Clone, Serialize)]
pub struct LocalOpened {
    pub id: String,
    /// The shell's name (`zsh`): the title of the pane.
    pub shell: String,
}

/// Starts a local shell and registers it as a session. Fails (and registers
/// nothing) when the shell cannot be started.
pub fn open_local(
    manager: &Arc<SessionManager>,
    options: PtyOptions,
    window: &str,
    view: Channel<SessionUpdate>,
) -> Result<LocalOpened, CommandError> {
    let geometry = (options.cols, options.rows);
    let (events, rx) = mpsc::channel(EVENT_BUFFER);
    let pty = PtySession::spawn(options, events)?;
    let shell = pty.program_name().to_string();
    let id = manager.reserve_id();
    let cancel = manager.register_local(&id, &shell, pty, window, view, geometry);
    tauri::async_runtime::spawn(pump(manager.clone(), id.clone(), rx, cancel));
    Ok(LocalOpened { id, shell })
}

/// How the shell ended, for the status the views show (`Exited (code 1)`,
/// `Exited (signal Hangup)`): the frontend puts the words around it.
fn end_reason(code: Option<i32>, signal: Option<&str>) -> String {
    match (code, signal) {
        (_, Some(signal)) => format!("signal {signal}"),
        (Some(code), None) => format!("code {code}"),
        (None, None) => "ended".to_string(),
    }
}

async fn pump(
    manager: Arc<SessionManager>,
    id: String,
    mut events: mpsc::Receiver<PtyEvent>,
    mut cancel: watch::Receiver<bool>,
) {
    // Closed before the pump even started.
    let Some(stream) = manager.stream(&id) else {
        return;
    };
    let mut views = ViewWatch::new(stream.clone());
    // The first view learns that the shell runs.
    deliver_status(&stream, SessionStatusDto::Ready);

    let mut reason: Option<String> = None;
    let mut deferred: VecDeque<PtyEvent> = VecDeque::new();
    loop {
        let event = if let Some(event) = deferred.pop_front() {
            event
        } else {
            tokio::select! {
                biased;
                // Nobody shows the shell any more (see `ViewWatch`).
                () = views.orphaned() => {
                    manager.close_now(&id).await;
                    break;
                }
                () = async { let _ = cancel.wait_for(|closed| *closed).await; } => break,
                received = events.recv() => match received {
                    Some(event) => event,
                    None => {
                        deliver_status(&stream, SessionStatusDto::Closed {
                            reason: end_reason(None, None),
                        });
                        break;
                    }
                },
            }
        };
        match event {
            PtyEvent::Data(bytes) => {
                let (merged, next) = coalesce(bytes, &mut events).await;
                deliver_data(&stream, &merged);
                if let Some(next) = next {
                    deferred.push_front(next);
                }
            }
            PtyEvent::Exit { code, signal } => {
                reason = Some(end_reason(code, signal.as_deref()));
                deliver_exit(&stream, code);
            }
            PtyEvent::Closed => {
                deliver_status(
                    &stream,
                    SessionStatusDto::Closed {
                        reason: reason.take().unwrap_or_else(|| end_reason(None, None)),
                    },
                );
                break;
            }
        }
    }
    manager.clear_local(&id);
    manager.mark_task_dead(&id);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The words the frontend puts around the reason (`Exited (code 1)`).
    #[test]
    fn the_end_of_a_shell_is_worded_as_a_code_or_a_signal() {
        assert_eq!(end_reason(Some(0), None), "code 0");
        assert_eq!(end_reason(Some(127), None), "code 127");
        assert_eq!(end_reason(None, Some("Hangup")), "signal Hangup");
        // A signal wins: its "code" is not one the shell chose.
        assert_eq!(end_reason(Some(1), Some("Killed")), "signal Killed");
        assert_eq!(end_reason(None, None), "ended");
    }

    /// Shell output is merged like SSH output, and the exit that follows it
    /// is kept for the pump (in order), not swallowed.
    #[tokio::test]
    async fn queued_shell_output_is_merged_up_to_the_exit() {
        let (tx, mut rx) = mpsc::channel(8);
        for chunk in [&b"b"[..], b"c"] {
            tx.send(PtyEvent::Data(chunk.to_vec())).await.unwrap();
        }
        tx.send(PtyEvent::Exit {
            code: Some(0),
            signal: None,
        })
        .await
        .unwrap();
        tx.send(PtyEvent::Data(b"late".to_vec())).await.unwrap();

        let (merged, next) = coalesce(b"a".to_vec(), &mut rx).await;
        assert_eq!(merged, b"abc");
        assert_eq!(
            next,
            Some(PtyEvent::Exit {
                code: Some(0),
                signal: None
            })
        );
        // What came after the exit is still queued, in order.
        assert_eq!(rx.recv().await, Some(PtyEvent::Data(b"late".to_vec())));
    }
}
