//! A local session against real shells. Unix only: the programs are `sh`,
//! `cat` and `stty`.
#![cfg(unix)]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test failures must panic loudly"
)]

use std::time::Duration;

use termru_pty::{PtyError, PtyEvent, PtyOptions, PtySession};
use tokio::sync::mpsc;

/// Everything a session said until it closed.
#[derive(Debug, Default)]
struct Transcript {
    output: String,
    exit: Option<(Option<i32>, Option<String>)>,
    closed: bool,
}

/// Collects events until `Closed` (or until `needle` shows in the output,
/// when given) or fails after a generous timeout.
async fn collect(rx: &mut mpsc::Receiver<PtyEvent>, until: Option<&str>) -> Transcript {
    let mut transcript = Transcript::default();
    let wait = async {
        while let Some(event) = rx.recv().await {
            match event {
                PtyEvent::Data(bytes) => {
                    transcript.output.push_str(&String::from_utf8_lossy(&bytes));
                    if until.is_some_and(|needle| transcript.output.contains(needle)) {
                        return;
                    }
                }
                PtyEvent::Exit { code, signal } => transcript.exit = Some((code, signal)),
                PtyEvent::Closed => {
                    transcript.closed = true;
                    return;
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), wait)
        .await
        .unwrap_or_else(|_| panic!("timed out; so far: {transcript:?}"));
    transcript
}

fn spawn(argv: &[&str]) -> (PtySession, mpsc::Receiver<PtyEvent>) {
    let (tx, rx) = mpsc::channel(64);
    let session =
        PtySession::spawn(PtyOptions::command(argv.iter().copied(), 80, 24), tx).expect("spawn");
    (session, rx)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_prints_and_exits_with_code_zero() {
    let (session, mut rx) = spawn(&["/bin/sh", "-c", "echo hello"]);
    let transcript = collect(&mut rx, None).await;
    assert!(transcript.output.contains("hello"), "{transcript:?}");
    assert_eq!(transcript.exit, Some((Some(0), None)));
    assert!(transcript.closed);
    assert!(session.is_closed());
    // Nothing is left to come.
    assert!(rx.recv().await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_exit_code_is_the_commands() {
    let (_session, mut rx) = spawn(&["/bin/sh", "-c", "exit 3"]);
    let transcript = collect(&mut rx, None).await;
    assert_eq!(transcript.exit, Some((Some(3), None)));
}

#[tokio::test(flavor = "multi_thread")]
async fn input_reaches_an_interactive_shell_and_its_exit_code_comes_back() {
    let (session, mut rx) = spawn(&["/bin/sh"]);
    // The terminal echoes what is typed, so only the *result* of the
    // arithmetic proves that the shell ran the line.
    session
        .write(b"echo ping-$((20+22))\n".to_vec())
        .await
        .expect("write");
    let seen = collect(&mut rx, Some("ping-42")).await;
    assert!(seen.output.contains("ping-42"), "{seen:?}");

    session.try_write(b"exit 7\n".to_vec()).expect("write");
    let transcript = collect(&mut rx, None).await;
    assert_eq!(transcript.exit, Some((Some(7), None)));
    assert!(transcript.closed);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resize_reaches_the_terminal_and_never_errors_while_it_runs() {
    let (session, mut rx) = spawn(&["/bin/sh"]);
    session.try_resize(100, 40).expect("resize");
    session.resize(101, 41).await.expect("async resize");
    session.try_resize(100, 40).expect("resize");
    session.try_write(b"stty size\n".to_vec()).expect("write");
    let seen = collect(&mut rx, Some("40 100")).await;
    assert!(seen.output.contains("40 100"), "{seen:?}");
    // A zero-sized grid (a collapsed pane) is clamped, not an error.
    session.try_resize(0, 0).expect("clamped");

    session.close().await.expect("close");
    assert!(matches!(session.try_resize(80, 24), Err(PtyError::Closed)));
    assert!(matches!(
        session.try_write(b"x".to_vec()),
        Err(PtyError::Closed)
    ));
    assert!(matches!(
        session.write(b"x".to_vec()).await,
        Err(PtyError::Closed)
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_environment_and_the_directory_are_the_ones_asked_for() {
    let dir = tempfile::tempdir().expect("dir");
    let (tx, mut rx) = mpsc::channel(64);
    let options = PtyOptions::command(
        ["/bin/sh", "-c", "echo $TERM/$COLORTERM/$EXTRA; pwd -P"],
        80,
        24,
    )
    .with_env("EXTRA", "x")
    .with_cwd(dir.path());
    let _session = PtySession::spawn(options, tx).expect("spawn");
    let transcript = collect(&mut rx, None).await;
    assert!(
        transcript.output.contains("xterm-256color/truecolor/x"),
        "{transcript:?}"
    );
    let real = dir.path().canonicalize().expect("canonical");
    assert!(
        transcript.output.contains(real.to_str().expect("utf-8")),
        "{transcript:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_a_running_shell_ends_it_and_reports_the_signal() {
    let (session, mut rx) = spawn(&["/bin/sh", "-c", "sleep 1000"]);
    session.close().await.expect("close");
    assert!(session.is_closed());
    let transcript = collect(&mut rx, None).await;
    assert!(transcript.closed);
    let (code, signal) = transcript.exit.expect("an exit");
    assert_eq!(code, None, "killed by a signal has no code");
    assert!(signal.is_some());
    // Closing again is fine.
    session.close().await.expect("second close");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_that_ignores_the_hang_up_is_killed() {
    let (session, mut rx) = spawn(&[
        "/bin/sh",
        "-c",
        "trap '' HUP; echo ready; while true; do sleep 0.05; done",
    ]);
    collect(&mut rx, Some("ready")).await;
    session.close().await.expect("close");
    let transcript = collect(&mut rx, None).await;
    assert!(transcript.closed);
    assert!(transcript.exit.is_some_and(|(_, signal)| signal.is_some()));
}

#[tokio::test(flavor = "multi_thread")]
async fn dropping_the_last_handle_hangs_the_shell_up() {
    let (session, mut rx) = spawn(&["/bin/sh", "-c", "sleep 1000"]);
    drop(session);
    let transcript = collect(&mut rx, None).await;
    assert!(transcript.closed, "{transcript:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_that_does_not_exist_fails_to_start() {
    let (tx, _rx) = mpsc::channel(8);
    let error = PtySession::spawn(PtyOptions::command(["/no/such/program"], 80, 24), tx)
        .expect_err("must fail");
    assert!(matches!(error, PtyError::Spawn(_)), "{error}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_login_shell_starts_and_answers() {
    let (tx, mut rx) = mpsc::channel(64);
    let session = PtySession::spawn(PtyOptions::login_shell(80, 24), tx).expect("spawn");
    assert!(!session.program_name().is_empty());
    assert!(session.process_id().is_some());
    session
        .write(b"echo login-$((1+1))\nexit\n".to_vec())
        .await
        .expect("write");
    let transcript = collect(&mut rx, None).await;
    assert!(transcript.output.contains("login-2"), "{transcript:?}");
    assert!(transcript.closed);
}
