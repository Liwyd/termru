# ADR 0013: The local terminal is a session of another origin, in its own crate

* Status: Accepted
* Date: 2026-11-29
* Deciders: Termru maintainers
* Source: `crates/termru-pty`, `apps/desktop/src-tauri/src/state/sessions/local.rs`
  (Phase 6b)

## Context

A user of a terminal workspace expects a tab that is a shell on this computer
as well as tabs that are SSH sessions. Everything above the transport already
exists for SSH sessions: panes, tabs, replay, find, detach to another window,
the saved layout, the write queue and the IPC channel (ADR 0006, 0011, 0012).
A second implementation of any of it would drift.

## Decision

1. **A new crate, `termru-pty`,** on `portable-pty` 0.9 (MIT; dependency
   review in `docs/security/dependency-review.md`). It knows nothing of Tauri
   or SSH: a cloneable `PtySession` handle (`spawn`, `try_write`, `write`,
   `try_resize`, `close`, `is_closed`) and a channel of `PtyEvent`
   (`Data`, `Exit { code, signal }`, `Closed`), the same shape as
   `termru_ssh::Session`.
2. **Three plain threads per shell,** none on the async runtime, because the
   pseudo-terminal API blocks: a reader (a full event channel blocks it, and the
   kernel's own buffer then stops the shell: that is the flow control), a writer
   draining a bounded input queue (256 chunks), and a reaper that waits for the
   child, lets the reader drain for 300 ms, releases the terminal and reports
   `Exit` and then `Closed`.
3. **Close is a hang-up, then a kill.** `close` hangs the shell up and waits
   750 ms; a shell that ignores it is killed (`SIGKILL` on Unix). The child is
   always reaped and no descriptor outlives the session (tested over 12
   sessions in `tests/no_leak.rs`). The child closes every descriptor above 2
   before it starts a program.
4. **The session manager has one map and two origins.** `Origin::{Ssh, Local}`
   and `Live::{Ssh, Local}` in `state/sessions.rs`: both feed the same replay
   ring and view list, the same coalescing (`coalesce`, through the `Chunk`
   trait), the same grace period and the same `SessionUpdate` stream. What only
   an SSH session has (a host, reconnects, forwards, SFTP) is `None` or an
   error for a local one: `retry_handle` refuses it, `engine_session` answers
   `None`, `session_list` carries `local` and `shell` and no `host_id`.
5. **A local session cannot be reconnected.** When the shell ends the session
   ends; the pane keeps the output and offers **Restart**, which starts a new
   shell. The words are *Running* and *Exited*, never *Connected*.
6. **It asks for nothing and runs with the user's privileges.** The login shell
   (`$SHELL`, else `/bin/sh`; `-l` on macOS; `ComSpec`, else PowerShell,
   on Windows), the user's home directory, the app's environment plus
   `TERM=xterm-256color` and `COLORTERM=truecolor`. There is no sandbox and no
   profile list yet.
7. **The layout remembers it** as `local: true` on the leaf (an additive field);
   the next start opens a fresh shell in each such pane.

## Consequences

* Panes, tabs, find, detach, replay, the write queue and the registry work for
  local shells without a second implementation, and tests of the shared parts
  run for both (`tests/local_e2e.rs` goes through the real `SessionManager`).
* The Windows (ConPTY) and macOS paths compile but are never exercised by CI,
  which is Linux only: they are unverified (`docs/limitations.md`).
* Closing a local tab asks while the shell runs, even at an idle prompt. On
  Unix `tcgetpgrp` on the master could tell whether a foreground job other than
  the shell runs; that refinement needs `busy` in `session_list` and is open.
* Three threads per shell is cheap for the handful of shells a person opens;
  a design for hundreds would use a shared poller.

## Alternatives considered

* **Spawn through the SSH engine to `localhost`:** needs a running server and
  credentials; defeats the purpose.
* **Run `portable-pty` inside `termru-desktop`:** keeps the crate count down
  but cannot be tested without Tauri; a separate crate has its own integration
  tests against real shells (`/bin/sh`, `cat`, `stty`).
