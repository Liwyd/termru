//! A closed session leaves no descriptor and no zombie behind. Its own test
//! binary (so its own process): it counts the descriptors of the whole
//! process, which no other test may disturb. Linux only (`/proc`).
#![cfg(target_os = "linux")]
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "test failures must panic loudly"
)]

use std::path::Path;
use std::time::{Duration, Instant};

use termru_pty::{PtyEvent, PtyOptions, PtySession};
use tokio::sync::mpsc;

fn open_descriptors() -> usize {
    std::fs::read_dir("/proc/self/fd")
        .map(|dir| dir.count())
        .unwrap_or(0)
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "timed out waiting for {what}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn sessions_that_end_or_are_closed_release_everything() {
    // Warm up whatever the runtime opens lazily, then take the baseline.
    let (tx, mut rx) = mpsc::channel(64);
    let session = PtySession::spawn(
        PtyOptions::command(["/bin/sh", "-c", "echo warm"], 80, 24),
        tx,
    )
    .expect("spawn");
    while let Some(event) = rx.recv().await {
        if event == PtyEvent::Closed {
            break;
        }
    }
    drop(session);
    // The count settles once the warm-up session's threads are gone.
    let mut previous = usize::MAX;
    let mut baseline = open_descriptors();
    while baseline != previous {
        previous = baseline;
        tokio::time::sleep(Duration::from_millis(200)).await;
        baseline = open_descriptors();
    }

    let mut pids = Vec::new();
    for round in 0..12 {
        let (tx, mut rx) = mpsc::channel(64);
        // Half of them end by themselves, half are closed while running.
        let argv: &[&str] = if round % 2 == 0 {
            &["/bin/sh", "-c", "echo x"]
        } else {
            &["/bin/sh", "-c", "sleep 1000"]
        };
        let session = PtySession::spawn(PtyOptions::command(argv.iter().copied(), 80, 24), tx)
            .expect("spawn");
        pids.push(session.process_id().expect("pid"));
        if round % 2 == 1 {
            session.close().await.expect("close");
        }
        while let Some(event) = rx.recv().await {
            if event == PtyEvent::Closed {
                break;
            }
        }
    }

    // Every child was reaped: its /proc entry is gone, not a zombie.
    for pid in pids {
        until("the child to be reaped", || {
            !Path::new(&format!("/proc/{pid}")).exists()
        })
        .await;
    }
    // And the reader and writer threads let go of their descriptors.
    until("the descriptors to be released", || {
        open_descriptors() <= baseline
    })
    .await;
}
