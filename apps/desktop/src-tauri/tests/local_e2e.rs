//! A local shell through the app's session registry: output reaches the
//! view, input and resizes reach the shell, the session reads as a local one
//! in `session_list`, SFTP and retry do not apply to it, and it ends the way
//! the UI words it. Unix only (the programs are `sh`).
#![cfg(unix)]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test failures must panic loudly"
)]

use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use tauri::ipc::{Channel, InvokeResponseBody};
use termru_desktop_lib::{SessionManager, SessionStatusDto, SessionUpdate, open_local};
use termru_pty::PtyOptions;
use tokio::sync::mpsc;

const TIMEOUT: Duration = Duration::from_secs(20);

fn channel_to_sender() -> (
    Channel<SessionUpdate>,
    mpsc::UnboundedReceiver<SessionUpdate>,
) {
    let (tx, rx) = mpsc::unbounded_channel();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(value) = body {
            if let Ok(update) = serde_json::from_str::<SessionUpdate>(&value) {
                let _ = tx.send(update);
            }
        }
        Ok(())
    });
    (channel, rx)
}

/// What a view saw of a session until its status went terminal.
#[derive(Debug, Default)]
struct Seen {
    output: String,
    exit: Option<Option<i32>>,
    statuses: Vec<SessionStatusDto>,
}

async fn watch_until(
    rx: &mut mpsc::UnboundedReceiver<SessionUpdate>,
    seen: &mut Seen,
    stop: impl Fn(&Seen) -> bool,
) {
    let wait = async {
        while let Some(update) = rx.recv().await {
            match update {
                SessionUpdate::Data { base64 } => {
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(base64)
                        .expect("base64");
                    seen.output.push_str(&String::from_utf8_lossy(&bytes));
                }
                SessionUpdate::Exit { code } => seen.exit = Some(code),
                SessionUpdate::Status { status } => seen.statuses.push(status),
                _ => {}
            }
            if stop(seen) {
                return;
            }
        }
    };
    tokio::time::timeout(TIMEOUT, wait)
        .await
        .unwrap_or_else(|_| panic!("timed out; so far: {seen:?}"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_local_shell_is_a_session_without_a_host() {
    let manager = Arc::new(SessionManager::new());
    let (channel, mut rx) = channel_to_sender();
    let opened = open_local(
        &manager,
        PtyOptions::command(["/bin/sh"], 80, 24),
        "main",
        channel,
    )
    .expect("open");
    assert_eq!(opened.shell, "sh");

    // It is listed as local: no host, no forwards, nothing to approve.
    let info = manager.info(&opened.id).expect("listed");
    assert!(info.local);
    assert_eq!(info.host_id, None);
    assert_eq!(info.shell.as_deref(), Some("sh"));
    assert_eq!(info.status, SessionStatusDto::Ready);
    let json = serde_json::to_value(&info).expect("json");
    assert!(json.get("host_id").is_none(), "{json}");
    assert_eq!(json["local"], true);

    // No SFTP, no parameters, no reconnect.
    assert!(manager.engine_session(&opened.id).is_none());
    assert!(manager.params(&opened.id).is_none());
    assert!(manager.host_id(&opened.id).is_none());
    assert!(manager.retry_handle(&opened.id).is_err());

    // Input and a resize reach the shell; the view hears the output.
    manager.resize(&opened.id, 100, 40).expect("resize");
    manager
        .try_write(&opened.id, b"stty size; echo sum-$((40+2))\n".to_vec())
        .expect("write");
    let mut seen = Seen::default();
    watch_until(&mut rx, &mut seen, |seen| seen.output.contains("sum-42")).await;
    assert!(seen.output.contains("40 100"), "{seen:?}");
    assert_eq!(seen.statuses.first(), Some(&SessionStatusDto::Ready));

    // The shell ends by itself: exit code, then `Closed`, in that order.
    manager
        .try_write(&opened.id, b"exit 5\n".to_vec())
        .expect("write");
    watch_until(&mut rx, &mut seen, |seen| {
        seen.statuses
            .last()
            .is_some_and(SessionStatusDto::is_terminal)
    })
    .await;
    assert_eq!(seen.exit, Some(Some(5)));
    assert_eq!(
        seen.statuses.last(),
        Some(&SessionStatusDto::Closed {
            reason: "code 5".to_string()
        })
    );
    // The view still shows it, so the entry stays (the pane says how it
    // ended); writing to it now fails instead of hanging.
    assert!(manager.info(&opened.id).is_some());
    assert!(manager.try_write(&opened.id, b"x".to_vec()).is_err());
    manager.close(&opened.id).await.expect("close");
    assert!(manager.info(&opened.id).is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_a_local_session_ends_its_shell() {
    let manager = Arc::new(SessionManager::new());
    let (channel, mut rx) = channel_to_sender();
    let opened = open_local(
        &manager,
        PtyOptions::command(["/bin/sh", "-c", "echo up; sleep 1000"], 80, 24),
        "main",
        channel,
    )
    .expect("open");
    let mut seen = Seen::default();
    watch_until(&mut rx, &mut seen, |seen| seen.output.contains("up")).await;

    manager.close(&opened.id).await.expect("close");
    assert!(manager.info(&opened.id).is_none());
    assert!(manager.try_write(&opened.id, b"x".to_vec()).is_err());
    // Closing twice reports the session as unknown, like for SSH.
    assert!(manager.close(&opened.id).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_shell_that_cannot_start_registers_nothing() {
    let manager = Arc::new(SessionManager::new());
    let (channel, _rx) = channel_to_sender();
    let result = open_local(
        &manager,
        PtyOptions::command(["/no/such/shell"], 80, 24),
        "main",
        channel,
    );
    assert!(result.is_err());
    assert!(manager.list().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_view_replays_what_the_shell_printed() {
    let manager = Arc::new(SessionManager::new());
    let (channel, mut rx) = channel_to_sender();
    let opened = open_local(
        &manager,
        PtyOptions::command(["/bin/sh", "-c", "echo replayed; sleep 1000"], 80, 24),
        "main",
        channel,
    )
    .expect("open");
    let mut seen = Seen::default();
    watch_until(&mut rx, &mut seen, |seen| seen.output.contains("replayed")).await;

    // A tab moved to another window attaches: scrollback first, then status.
    let (second, mut rx2) = channel_to_sender();
    manager
        .attach_view(&opened.id, "second", second)
        .await
        .expect("attach");
    let mut replay = Seen::default();
    watch_until(&mut rx2, &mut replay, |seen| !seen.statuses.is_empty()).await;
    assert!(replay.output.contains("replayed"), "{replay:?}");
    assert_eq!(replay.statuses, [SessionStatusDto::Ready]);
    manager.close(&opened.id).await.expect("close");
}
