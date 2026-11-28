//! Local pseudo-terminal sessions: a shell on this machine behind the same
//! shape as an SSH session.
//!
//! A [`PtySession`] is a cheap, cloneable handle (like `termru_ssh::Session`)
//! to a child process running on a pseudo-terminal. Output, the exit status
//! and the end of the session arrive as [`PtyEvent`]s on the channel the
//! caller passes to [`PtySession::spawn`]; input and resizes go the other way
//! through [`PtySession::try_write`] / [`PtySession::write`] and
//! [`PtySession::try_resize`].
//!
//! ## Threads
//!
//! The pseudo-terminal API is blocking, so each session owns three plain
//! threads, none of them on the async runtime:
//!
//! * the **reader** reads the master and feeds the event channel (a full
//!   channel blocks it, which stops the shell through the kernel's own
//!   buffering: that is the flow control);
//! * the **writer** drains the bounded input queue into the master, so a
//!   child that does not read its input can never block the caller;
//! * the **reaper** waits for the child, lets the reader drain what is left,
//!   releases the terminal and reports `Exit` and then `Closed`.
//!
//! ## Lifetime
//!
//! The child is always reaped (the reaper `wait`s for it), the master and the
//! input queue are released the moment it exits, and the reader and writer
//! end with them: no zombie and no descriptor outlives a closed session. The
//! one exception is a background process that inherited the terminal and
//! outlives the shell: the reader stays until that process lets go of it.
//! Dropping the last handle of a session that still runs hangs it up.

use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::sync::{mpsc, watch};

/// What one read of the terminal returns at most.
const READ_CHUNK: usize = 16 * 1024;
/// Input chunks queued for the shell before [`PtySession::try_write`]
/// reports the queue as full.
const INPUT_QUEUE: usize = 256;
/// How long the reaper lets the reader drain after the child exited.
const DRAIN_GRACE: Duration = Duration::from_millis(300);
/// How long a hang-up gets before the child is killed.
const HANGUP_GRACE: Duration = Duration::from_millis(750);
/// How long the kill gets before `close` gives up waiting.
const KILL_GRACE: Duration = Duration::from_secs(3);

/// Why a local session could not be started or used.
#[derive(Debug, thiserror::Error)]
pub enum PtyError {
    #[error("the shell could not be started: {0}")]
    Spawn(String),
    #[error("the local terminal is closed")]
    Closed,
    #[error("the shell is not reading its input")]
    InputFull,
    #[error("terminal I/O failed: {0}")]
    Io(String),
}

/// What a local session runs and where.
#[derive(Debug, Clone)]
pub struct PtyOptions {
    pub cols: u16,
    pub rows: u16,
    /// The program and its arguments; `None` is the platform's default shell
    /// (what Windows uses: `ComSpec`, else PowerShell).
    pub command: Option<Vec<OsString>>,
    /// The working directory; `None` leaves it to the platform.
    pub cwd: Option<PathBuf>,
    /// Variables added to (or replacing) the inherited environment.
    pub env: Vec<(String, String)>,
}

impl PtyOptions {
    /// The user's shell, started in their home directory.
    ///
    /// On Unix that is `$SHELL`, else `/bin/sh`; macOS gets `-l`, because an
    /// app launched from the Dock does not inherit the `PATH` of a login
    /// session. Elsewhere the shell is interactive and not a login shell,
    /// like the terminals of the desktop environments.
    pub fn login_shell(cols: u16, rows: u16) -> Self {
        let command = if cfg!(unix) {
            let mut argv =
                vec![default_shell(std::env::var_os("SHELL").as_deref()).into_os_string()];
            if cfg!(target_os = "macos") {
                argv.push(OsString::from("-l"));
            }
            Some(argv)
        } else {
            None
        };
        Self {
            cols,
            rows,
            command,
            cwd: home_dir(),
            env: Vec::new(),
        }
    }

    /// An explicit program (tests, and anything that is not a shell).
    pub fn command<I, S>(argv: I, cols: u16, rows: u16) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        Self {
            cols,
            rows,
            command: Some(argv.into_iter().map(Into::into).collect()),
            cwd: None,
            env: Vec::new(),
        }
    }

    pub fn with_cwd(mut self, dir: impl Into<PathBuf>) -> Self {
        self.cwd = Some(dir.into());
        self
    }

    pub fn with_env(mut self, name: &str, value: &str) -> Self {
        self.env.push((name.to_string(), value.to_string()));
        self
    }
}

/// The shell a Unix user asked for through `$SHELL`, or `/bin/sh` when it is
/// unset, empty or not a file.
pub fn default_shell(shell_env: Option<&OsStr>) -> PathBuf {
    match shell_env {
        Some(shell) if !shell.is_empty() && Path::new(shell).is_file() => PathBuf::from(shell),
        _ => PathBuf::from("/bin/sh"),
    }
}

/// The home directory, when the environment names one that exists.
fn home_dir() -> Option<PathBuf> {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(variable)
        .map(PathBuf::from)
        .filter(|dir| dir.is_dir())
}

/// The events of a local session, in order: any number of `Data`, then at
/// most one `Exit`, then `Closed`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PtyEvent {
    /// Raw bytes from the terminal (stdout and stderr merged by the tty).
    Data(Vec<u8>),
    /// The child finished. A process ended by a signal has no exit code.
    Exit {
        code: Option<i32>,
        /// The signal that ended it (`Hangup`, `Killed`, ...), when one did.
        signal: Option<String>,
    },
    /// The session is over; nothing follows.
    Closed,
}

/// State the handle and the threads share.
struct Shared {
    /// For resizes; released when the child exits.
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    /// The input queue; released when the child exits (which ends the writer).
    input: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    /// `true` once the child was reaped and the terminal released.
    exited: watch::Sender<bool>,
    /// Set the moment `wait` returned: after that the pid is no longer ours.
    reaped: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What the last [`PtySession`] clone owns; hangs the child up when dropped
/// while it still runs.
struct Handle {
    shared: Arc<Shared>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    name: String,
}

impl Handle {
    /// Asks the child to end (`SIGHUP`; the platform's terminate on Windows).
    fn hang_up(&self) {
        if let Err(error) = lock(&self.killer).kill() {
            tracing::debug!(%error, "hang-up of the local shell failed");
        }
    }

    /// Ends a child that ignored the hang-up.
    fn kill_hard(&self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid.and_then(|pid| i32::try_from(pid).ok()) {
            if !self.shared.reaped.load(Ordering::SeqCst) {
                let _ = nix::sys::signal::kill(
                    nix::unistd::Pid::from_raw(pid),
                    nix::sys::signal::Signal::SIGKILL,
                );
            }
            return;
        }
        self.hang_up();
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if !self.shared.reaped.load(Ordering::SeqCst) {
            self.hang_up();
        }
    }
}

/// A handle to a shell running on a pseudo-terminal. Clones share the shell.
#[derive(Clone)]
pub struct PtySession {
    handle: Arc<Handle>,
}

impl std::fmt::Debug for PtySession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PtySession")
            .field("program", &self.handle.name)
            .field("pid", &self.handle.pid)
            .finish()
    }
}

impl PtySession {
    /// Starts the program and returns at once; its output, exit and end come
    /// as events on `events`. A closed or full `events` channel stops the
    /// reading (and, through the terminal's own buffer, the shell).
    pub fn spawn(options: PtyOptions, events: mpsc::Sender<PtyEvent>) -> Result<Self, PtyError> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: options.rows.max(1),
                cols: options.cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| PtyError::Spawn(format!("{error:#}")))?;

        let mut command = match options.command.as_deref() {
            Some(argv) if !argv.is_empty() => CommandBuilder::from_argv(argv.to_vec()),
            _ => CommandBuilder::new_default_prog(),
        };
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        for (name, value) in &options.env {
            command.env(name, value);
        }
        if let Some(cwd) = &options.cwd {
            command.cwd(cwd);
        }
        let name = program_name(&command);

        let portable_pty::PtyPair { slave, master } = pair;
        let child = slave
            .spawn_command(command)
            .map_err(|error| PtyError::Spawn(format!("{error:#}")))?;
        // The parent must not keep the slave: the reader only sees the end of
        // the session when the child is the last one to hold it.
        drop(slave);

        let mut killer = child.clone_killer();
        let pid = child.process_id();
        // From here on a failure must not leave the child running.
        let streams = master
            .try_clone_reader()
            .and_then(|reader| master.take_writer().map(|writer| (reader, writer)));
        let (reader, writer) = match streams {
            Ok(streams) => streams,
            Err(error) => {
                let _ = killer.kill();
                return Err(PtyError::Spawn(format!("{error:#}")));
            }
        };

        let (input_tx, input_rx) = mpsc::channel::<Vec<u8>>(INPUT_QUEUE);
        let (exited, _) = watch::channel(false);
        let shared = Arc::new(Shared {
            master: Mutex::new(Some(master)),
            input: Mutex::new(Some(input_tx)),
            exited,
            reaped: AtomicBool::new(false),
        });
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();

        let started = start_thread("reader", {
            let events = events.clone();
            move || read_loop(reader, &events, &done_tx)
        })
        .and_then(|()| start_thread("writer", move || write_loop(writer, input_rx)))
        .and_then(|()| {
            let shared = shared.clone();
            start_thread("reaper", move || reap(child, &shared, &events, &done_rx))
        });
        if let Err(error) = started {
            let _ = killer.kill();
            return Err(PtyError::Spawn(error.to_string()));
        }

        Ok(Self {
            handle: Arc::new(Handle {
                shared,
                killer: Mutex::new(killer),
                pid,
                name,
            }),
        })
    }

    /// The program's name (`zsh`), for a tab title.
    pub fn program_name(&self) -> &str {
        &self.handle.name
    }

    /// The operating system's id of the child, while it is known.
    pub fn process_id(&self) -> Option<u32> {
        self.handle.pid
    }

    /// True once the child exited and the terminal was released.
    pub fn is_closed(&self) -> bool {
        *self.handle.shared.exited.borrow()
    }

    /// Queues `data` for the shell now, in call order, without blocking. A
    /// full queue (the shell stopped reading) is an error, not a wait.
    pub fn try_write(&self, data: Vec<u8>) -> Result<(), PtyError> {
        let guard = lock(&self.handle.shared.input);
        let sender = guard.as_ref().ok_or(PtyError::Closed)?;
        sender.try_send(data).map_err(|error| match error {
            mpsc::error::TrySendError::Full(_) => PtyError::InputFull,
            mpsc::error::TrySendError::Closed(_) => PtyError::Closed,
        })
    }

    /// Like [`PtySession::try_write`], but waits while the queue is full.
    pub async fn write(&self, data: Vec<u8>) -> Result<(), PtyError> {
        let sender = lock(&self.handle.shared.input)
            .clone()
            .ok_or(PtyError::Closed)?;
        sender.send(data).await.map_err(|_| PtyError::Closed)
    }

    /// Tells the terminal (and so the child, with `SIGWINCH`) its new size.
    pub fn try_resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        let guard = lock(&self.handle.shared.master);
        let master = guard.as_ref().ok_or(PtyError::Closed)?;
        master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| PtyError::Io(format!("{error:#}")))
    }

    /// [`PtySession::try_resize`], for callers that are async anyway.
    pub async fn resize(&self, cols: u16, rows: u16) -> Result<(), PtyError> {
        self.try_resize(cols, rows)
    }

    /// Ends the shell and waits until it is gone: a hang-up first, a kill
    /// when it ignores that. Closing a session that already ended is fine.
    pub async fn close(&self) -> Result<(), PtyError> {
        let mut exited = self.handle.shared.exited.subscribe();
        if *exited.borrow() {
            return Ok(());
        }
        self.handle.hang_up();
        if tokio::time::timeout(HANGUP_GRACE, exited.wait_for(|gone| *gone))
            .await
            .is_ok()
        {
            return Ok(());
        }
        self.handle.kill_hard();
        match tokio::time::timeout(KILL_GRACE, exited.wait_for(|gone| *gone)).await {
            Ok(_) => Ok(()),
            Err(_) => Err(PtyError::Io("the shell did not end".to_string())),
        }
    }
}

/// The name of the program, without directory and without `.exe`.
fn program_name(command: &CommandBuilder) -> String {
    let program = command
        .get_argv()
        .first()
        .map(|arg| arg.to_string_lossy().into_owned())
        .unwrap_or_else(|| default_program(command));
    let base = Path::new(&program)
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    // A login shell may be started as `-zsh`.
    let base = base.trim_start_matches('-');
    if base.is_empty() {
        "shell".to_string()
    } else {
        base.to_string()
    }
}

fn default_program(command: &CommandBuilder) -> String {
    #[cfg(unix)]
    {
        command.get_shell()
    }
    #[cfg(not(unix))]
    {
        let _ = command;
        std::env::var("ComSpec").unwrap_or_else(|_| "powershell".to_string())
    }
}

fn start_thread(role: &str, body: impl FnOnce() + Send + 'static) -> Result<(), std::io::Error> {
    std::thread::Builder::new()
        .name(format!("termru-pty-{role}"))
        .spawn(body)
        .map(|_| ())
}

fn read_loop(
    mut reader: Box<dyn Read + Send>,
    events: &mpsc::Sender<PtyEvent>,
    done: &std::sync::mpsc::Sender<()>,
) {
    let mut buffer = vec![0u8; READ_CHUNK];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if events
                    .blocking_send(PtyEvent::Data(buffer[..count].to_vec()))
                    .is_err()
                {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            // Linux reports the end of a terminal as EIO.
            Err(_) => break,
        }
    }
    let _ = done.send(());
}

fn write_loop(mut writer: Box<dyn Write + Send>, mut input: mpsc::Receiver<Vec<u8>>) {
    while let Some(chunk) = input.blocking_recv() {
        if writer
            .write_all(&chunk)
            .and_then(|()| writer.flush())
            .is_err()
        {
            break;
        }
    }
}

fn reap(
    mut child: Box<dyn Child + Send + Sync>,
    shared: &Shared,
    events: &mpsc::Sender<PtyEvent>,
    reader_done: &std::sync::mpsc::Receiver<()>,
) {
    let status = child.wait();
    shared.reaped.store(true, Ordering::SeqCst);
    // The shell is gone: what it printed last is still in the terminal's
    // buffer, so the reader gets a moment to deliver it before `Exit`.
    let _ = reader_done.recv_timeout(DRAIN_GRACE);
    let (code, signal) = match status {
        Ok(status) => match status.signal() {
            Some(signal) => (None, Some(signal.to_string())),
            None => (i32::try_from(status.exit_code()).ok(), None),
        },
        Err(error) => {
            tracing::debug!(%error, "waiting for the local shell failed");
            (None, None)
        }
    };
    // Release the terminal before telling anybody: the writer ends when the
    // queue's sender goes, and the master's descriptor closes.
    lock(&shared.input).take();
    lock(&shared.master).take();
    shared.exited.send_replace(true);
    let _ = events.blocking_send(PtyEvent::Exit { code, signal });
    let _ = events.blocking_send(PtyEvent::Closed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shell_comes_from_the_environment_when_it_is_a_file() {
        assert_eq!(
            default_shell(Some(OsStr::new("/bin/sh"))),
            PathBuf::from("/bin/sh")
        );
        assert_eq!(default_shell(None), PathBuf::from("/bin/sh"));
        assert_eq!(
            default_shell(Some(OsStr::new(""))),
            PathBuf::from("/bin/sh")
        );
        assert_eq!(
            default_shell(Some(OsStr::new("/no/such/shell"))),
            PathBuf::from("/bin/sh")
        );
    }

    #[test]
    fn the_program_name_is_the_file_name_without_dashes_or_extension() {
        let named = |program: &str| program_name(&CommandBuilder::new(program));
        assert_eq!(named("/usr/bin/zsh"), "zsh");
        assert_eq!(named("-bash"), "bash");
        assert_eq!(named("cmd.exe"), "cmd");
    }
}
