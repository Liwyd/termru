//! Linux ways to install a verified update from inside Termru: the Flatpak
//! bundle through the host (`flatpak-spawn --host`), a deb or rpm through
//! `pkexec`, the AppImage through Tauri's updater, and the older handoff of the
//! package to the desktop where none of these is available. See
//! `docs/architecture/0021-self-installing-linux-updates.md`.

use std::{
    ffi::{OsStr, OsString},
    fs::Permissions,
    io::{BufRead, BufReader, Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    sync::{Arc, mpsc},
    time::Duration,
};

use tauri::{AppHandle, Manager};

use super::{
    Artifact, CACHE_DIR, InstallKind, InstallResult, Staged, Target, require_no_detached_windows,
    storage_error, verified_bytes,
};
use crate::app_error::CommandError;

/// Present in every Flatpak sandbox; also lists the sandbox's permissions.
const FLATPAK_INFO: &str = "/.flatpak-info";
const FLATPAK_INFO_LIMIT: u64 = 64 * 1024;
/// How much of an installer's error output is kept for the log and the message.
const STDERR_LIMIT: usize = 4 * 1024;
const MESSAGE_LIMIT: usize = 160;
/// The host script reports that it runs before Termru exits; flatpak-spawn
/// needs a moment to reach the host.
const RELAUNCH_HANDSHAKE: Duration = Duration::from_secs(5);
/// Runs on the host, outside the sandbox. The application id arrives as `$1`,
/// never inside the text. It waits up to ten seconds for the old instance to
/// leave (the single-instance lock is released when it exits), then starts the
/// new version. The first line is the readiness report; the rest of the
/// script has no use for the pipe to Termru.
const RELAUNCH_SCRIPT: &str = r#"echo ready
exec >/dev/null 2>&1 </dev/null
n=0
while [ "$n" -lt 50 ] && flatpak ps --columns=application | tr -d ' \t' | grep -qxF -- "$1"; do
  sleep 0.2
  n=$((n + 1))
done
exec flatpak run "$1""#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum FlatpakScope {
    User,
    System,
}

impl FlatpakScope {
    fn flag(self) -> &'static str {
        match self {
            Self::User => "--user",
            Self::System => "--system",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PackageFormat {
    Deb,
    Rpm,
}

impl PackageFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Deb => "deb",
            Self::Rpm => "rpm",
        }
    }

    /// Absolute programs: `pkexec` would otherwise search the caller's `PATH`
    /// for a program it runs as root.
    fn installer(self) -> [&'static str; 3] {
        match self {
            Self::Deb => ["/usr/bin/dpkg", "-i", "--"],
            Self::Rpm => ["/usr/bin/rpm", "-U", "--"],
        }
    }
}

/// How this installation applies a verified update.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Install {
    /// Tauri's updater replaces the AppImage and restarts.
    AppImage,
    /// `flatpak install --bundle` on the host, then a relaunch.
    Flatpak(FlatpakScope),
    /// `pkexec rpm` or `pkexec dpkg`, then a restart.
    SystemPackage(PackageFormat),
    /// The desktop opens the package; the user finishes the installation.
    Handoff,
}

impl Install {
    pub(super) fn kind(self) -> InstallKind {
        match self {
            Self::Handoff => InstallKind::Package,
            Self::AppImage | Self::Flatpak(_) | Self::SystemPackage(_) => InstallKind::Restart,
        }
    }
}

pub(super) fn target(app: &AppHandle) -> Option<Target> {
    use tauri::utils::{config::BundleType, platform::bundle_type};

    let (install, manifest_key, extension) = if Path::new(FLATPAK_INFO).is_file() {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        (
            flatpak_install(&read_flatpak_info(), home.as_deref()),
            "linux-x86_64-flatpak",
            ".flatpak",
        )
    } else {
        match bundle_type() {
            Some(BundleType::AppImage) if app.env().appimage.is_some() => {
                (Install::AppImage, "linux-x86_64-appimage", ".AppImage")
            }
            Some(BundleType::Deb) => (
                system_package(PackageFormat::Deb),
                "linux-x86_64-deb",
                ".deb",
            ),
            Some(BundleType::Rpm) => (
                system_package(PackageFormat::Rpm),
                "linux-x86_64-rpm",
                ".rpm",
            ),
            _ => return None,
        }
    };
    Some(Target {
        kind: install.kind(),
        manifest_key,
        extension,
        install,
    })
}

fn system_package(format: PackageFormat) -> Install {
    if pkexec().is_some() {
        Install::SystemPackage(format)
    } else {
        Install::Handoff
    }
}

fn pkexec() -> Option<PathBuf> {
    find_in_path("pkexec", std::env::var_os("PATH").as_deref())
}

/// The first executable regular file called `program` in an absolute `PATH`
/// entry. Relative entries (the empty entry means the working directory) are
/// skipped.
fn find_in_path(program: &str, path: Option<&OsStr>) -> Option<PathBuf> {
    std::env::split_paths(path?)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(program))
        .find(|candidate| {
            candidate
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
}

fn read_flatpak_info() -> String {
    std::fs::File::open(FLATPAK_INFO)
        .ok()
        .and_then(|file| {
            let mut text = String::new();
            file.take(FLATPAK_INFO_LIMIT)
                .read_to_string(&mut text)
                .ok()?;
            Some(text)
        })
        .unwrap_or_default()
}

/// The value of `key` in `[section]` of an INI-style text such as
/// `/.flatpak-info`. Blank lines and `#`/`;` comments are skipped, whitespace
/// around names and values is ignored, and the last assignment wins.
fn ini_value<'a>(text: &'a str, section: &str, key: &str) -> Option<&'a str> {
    let mut inside = false;
    let mut found = None;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(name) = line
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
        {
            inside = name.trim() == section;
        } else if inside
            && let Some((name, value)) = line.split_once('=')
            && name.trim() == key
        {
            found = Some(value.trim());
        }
    }
    found
}

/// Whether the sandbox may talk to the Flatpak portal that runs host commands.
fn flatpak_host_access(info: &str) -> bool {
    matches!(
        ini_value(info, "Session Bus Policy", "org.freedesktop.Flatpak"),
        Some("talk" | "own")
    )
}

/// The installation that holds this app: a path in the user's Flatpak data or
/// anywhere under the home directory is a user installation, anything else a
/// system one. `None` when the sandbox does not say where the app lives.
fn flatpak_install_scope(info: &str, home: Option<&Path>) -> Option<FlatpakScope> {
    let app_path = Path::new(ini_value(info, "Instance", "app-path")?);
    if !app_path.is_absolute() {
        return None;
    }
    let user = app_path
        .to_string_lossy()
        .contains("/.local/share/flatpak/")
        || home.is_some_and(|home| {
            home.is_absolute() && home.parent().is_some() && app_path.starts_with(home)
        });
    Some(if user {
        FlatpakScope::User
    } else {
        FlatpakScope::System
    })
}

fn flatpak_install(info: &str, home: Option<&Path>) -> Install {
    match flatpak_install_scope(info, home) {
        Some(scope) if flatpak_host_access(info) => Install::Flatpak(scope),
        _ => Install::Handoff,
    }
}

fn flatpak_install_args(scope: FlatpakScope, bundle: &Path) -> Vec<OsString> {
    let mut args = Vec::from(
        [
            "--host",
            "flatpak",
            "install",
            scope.flag(),
            "--reinstall",
            "--noninteractive",
            "-y",
            "--bundle",
        ]
        .map(OsString::from),
    );
    args.push(bundle.into());
    args
}

fn relaunch_args(app_id: &str) -> [&str; 6] {
    ["--host", "sh", "-c", RELAUNCH_SCRIPT, "sh", app_id]
}

fn package_install_args(format: PackageFormat, package: &Path) -> Vec<OsString> {
    let mut args = Vec::from(format.installer().map(OsString::from));
    args.push(package.into());
    args
}

/// `pkexec` reports a dismissed dialog as 126 and a refused authorization as
/// 127; both mean the user chose not to install.
fn pkexec_failure(code: Option<i32>, stderr: &[u8]) -> CommandError {
    match code {
        Some(126 | 127) => CommandError::with_code("cancelled", "Installation cancelled"),
        _ => failure("The package installer", stderr),
    }
}

fn failure(tool: &str, stderr: &[u8]) -> CommandError {
    match last_line(stderr) {
        Some(line) => CommandError::new(format!("{tool} could not install the update: {line}")),
        None => CommandError::new(format!("{tool} could not install the update")),
    }
}

/// The last non-empty line of an installer's error output, without control
/// characters and cut to a size the interface can show.
fn last_line(stderr: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stderr);
    let line: String = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .chars()
        .filter(|character| !character.is_control())
        .take(MESSAGE_LIMIT)
        .collect();
    let line = line.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

/// Reads to the end of the stream, keeping only the last `limit` bytes.
fn read_tail(mut reader: impl Read, limit: usize) -> Vec<u8> {
    let mut tail = Vec::with_capacity(limit);
    let mut chunk = [0_u8; 1024];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                tail.extend_from_slice(&chunk[..read]);
                if tail.len() > limit {
                    tail.drain(..tail.len() - limit);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    tail
}

struct Finished {
    status: ExitStatus,
    stderr: Vec<u8>,
}

/// Runs the installer to completion with no input. Only the tail of its error
/// output is kept; the rest is drained so a chatty tool cannot stall.
fn run(mut command: Command) -> std::io::Result<Finished> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = child
        .stderr
        .take()
        .map(|pipe| read_tail(pipe, STDERR_LIMIT))
        .unwrap_or_default();
    let status = child.wait()?;
    Ok(Finished { status, stderr })
}

fn run_logged(
    tool: &'static str,
    command: Command,
    unavailable: &'static str,
) -> Result<Finished, CommandError> {
    let finished = run(command).map_err(|error| {
        tracing::warn!(target: "termru::update", tool, %error, "the update installer did not start");
        CommandError::new(unavailable)
    })?;
    if !finished.status.success() {
        tracing::warn!(
            target: "termru::update",
            tool,
            status = %finished.status,
            stderr = ?String::from_utf8_lossy(&finished.stderr),
            "the update installer failed"
        );
    }
    Ok(finished)
}

/// Installs the verified Flatpak bundle on the host, starts a script there that
/// reopens Termru once this process is gone, and exits.
///
/// The bundle is in the app cache directory, which lives below
/// `~/.var/app/<id>/` and is bind-mounted at the same path on the host.
pub(super) async fn install_flatpak(
    app: &AppHandle,
    staged: Arc<Staged>,
    artifact: Artifact,
    scope: FlatpakScope,
) -> Result<InstallResult, CommandError> {
    require_no_detached_windows(app)?;
    let installing_app = app.clone();
    let app_id = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        drop(verified_bytes(&staged, &artifact)?);
        require_no_detached_windows(&installing_app)?;
        let mut command = Command::new("flatpak-spawn");
        command.args(flatpak_install_args(scope, &staged.path));
        let finished = run_logged(
            "flatpak",
            command,
            "Could not run Flatpak on the host. Install the update manually.",
        )?;
        if !finished.status.success() {
            return Err(failure("Flatpak", &finished.stderr));
        }
        relaunch(&app_id)
    })
    .await
    .map_err(|_| CommandError::new("Could not start the update installer"))??;
    app.exit(0);
    Ok(InstallResult::Restarting)
}

/// Starts the detached host script and waits until it confirms that it runs.
/// Without `--watch-bus` the host process outlives flatpak-spawn, so it survives
/// the exit of the sandbox.
fn relaunch(app_id: &str) -> Result<(), CommandError> {
    let unavailable = || {
        CommandError::new(
            "The update was installed, but Termru could not reopen itself. Close Termru and open it again.",
        )
    };
    let mut child = Command::new("flatpak-spawn")
        .args(relaunch_args(app_id))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| {
            tracing::warn!(target: "termru::update", %error, "the relaunch did not start");
            unavailable()
        })?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(unavailable());
    };
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = BufReader::new(stdout.take(16)).read_line(&mut line);
        let _ = sender.send(line);
    });
    if receiver
        .recv_timeout(RELAUNCH_HANDSHAKE)
        .is_ok_and(|line| line.trim() == "ready")
    {
        return Ok(());
    }
    tracing::warn!(target: "termru::update", "the relaunch script did not report");
    let _ = child.kill();
    let _ = child.wait();
    Err(unavailable())
}

/// Installs the verified deb or rpm with `pkexec`, then restarts Termru.
///
/// The bytes are written again to a private directory just before the install
/// and read by the root-run installer from there.
pub(super) async fn install_system_package(
    app: &AppHandle,
    staged: Arc<Staged>,
    artifact: Artifact,
    format: PackageFormat,
) -> Result<InstallResult, CommandError> {
    require_no_detached_windows(app)?;
    let pkexec = pkexec().ok_or_else(|| {
        CommandError::new("pkexec is not available. Install the update with your package manager.")
    })?;
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| CommandError::new("The app update cache is unavailable"))?
        .join(CACHE_DIR);
    let installing_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = verified_bytes(&staged, &artifact)?;
        require_no_detached_windows(&installing_app)?;
        let directory = private_directory(&cache).map_err(storage_error)?;
        let package = directory
            .path()
            .join(format!("termru-update.{}", format.extension()));
        write_private(&package, &bytes).map_err(storage_error)?;
        drop(bytes);
        let mut command = Command::new(pkexec);
        command.args(package_install_args(format, &package));
        let finished = run_logged(
            "pkexec",
            command,
            "Could not ask for permission to install the update",
        )?;
        if finished.status.success() {
            Ok(())
        } else {
            Err(pkexec_failure(finished.status.code(), &finished.stderr))
        }
    })
    .await
    .map_err(|_| CommandError::new("Could not start the update installer"))??;
    // The directory with the package is gone; Tauri releases the
    // single-instance lock before it starts the new version.
    app.request_restart();
    Ok(InstallResult::Restarting)
}

fn private_directory(cache: &Path) -> std::io::Result<tempfile::TempDir> {
    std::fs::create_dir_all(cache)?;
    tempfile::Builder::new()
        .prefix("install-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in(cache)
}

fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    const INFO: &str = "\
[Application]
name=com.liwyd.termru
runtime=runtime/org.gnome.Platform/x86_64/51

[Instance]
instance-id=123
app-path=/home/ali/.local/share/flatpak/app/com.liwyd.termru/x86_64/stable/abc/files
branch=stable

[Session Bus Policy]
org.freedesktop.secrets=talk
org.freedesktop.Flatpak=talk
";

    fn info_with(policy: &str) -> String {
        format!(
            "[Instance]\napp-path=/home/ali/.local/share/flatpak/app/x/files\n\n[Session Bus Policy]\n{policy}\n"
        )
    }

    #[test]
    fn host_access_needs_the_flatpak_name_on_the_session_bus_policy() {
        assert!(flatpak_host_access(INFO));
        assert!(flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak=own"
        )));
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.secrets=talk"
        )));
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak=see"
        )));
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak=none"
        )));
        assert!(!flatpak_host_access(""));
    }

    #[test]
    fn host_access_ignores_other_sections_names_and_comments() {
        let other_section = "[System Bus Policy]\norg.freedesktop.Flatpak=talk\n[Context]\norg.freedesktop.Flatpak=talk\n";
        assert!(!flatpak_host_access(other_section));
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak.Development=talk"
        )));
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak.Development=talk\norg.freedesktop.FlatpakX=talk"
        )));
        assert!(!flatpak_host_access(&info_with(
            "# org.freedesktop.Flatpak=talk\n; org.freedesktop.Flatpak=talk"
        )));
        assert!(!flatpak_host_access(
            "[Session Bus Policy] extra\norg.freedesktop.Flatpak=talk\n"
        ));
    }

    #[test]
    fn host_access_tolerates_whitespace_crlf_and_repeats() {
        assert!(flatpak_host_access(&info_with(
            "   org.freedesktop.Flatpak = talk   "
        )));
        assert!(flatpak_host_access(
            "[Session Bus Policy]\r\norg.freedesktop.Flatpak=talk\r\n"
        ));
        assert!(flatpak_host_access(
            "  [ Session Bus Policy ]  \n\torg.freedesktop.Flatpak=\ttalk\n"
        ));
        // The last assignment wins, as in a key file.
        assert!(!flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak=talk\norg.freedesktop.Flatpak=none"
        )));
        assert!(flatpak_host_access(&info_with(
            "org.freedesktop.Flatpak=none\norg.freedesktop.Flatpak=talk"
        )));
    }

    #[test]
    fn the_installation_scope_follows_the_app_path() {
        let home = Path::new("/home/ali");
        assert_eq!(
            flatpak_install_scope(INFO, Some(home)),
            Some(FlatpakScope::User)
        );
        assert_eq!(flatpak_install_scope(INFO, None), Some(FlatpakScope::User));
        let system =
            "[Instance]\napp-path=/var/lib/flatpak/app/com.liwyd.termru/x86_64/stable/abc/files\n";
        assert_eq!(
            flatpak_install_scope(system, Some(home)),
            Some(FlatpakScope::System)
        );
        assert_eq!(
            flatpak_install_scope(system, None),
            Some(FlatpakScope::System)
        );
        // A user installation in a relocated data directory is still under $HOME.
        let relocated = "[Instance]\napp-path=/home/ali/data/flatpak/app/x/files\n";
        assert_eq!(
            flatpak_install_scope(relocated, Some(home)),
            Some(FlatpakScope::User)
        );
        assert_eq!(
            flatpak_install_scope(relocated, Some(Path::new("/home/alice"))),
            Some(FlatpakScope::System)
        );
        assert_eq!(
            flatpak_install_scope(relocated, Some(Path::new("/"))),
            Some(FlatpakScope::System)
        );
        assert_eq!(
            flatpak_install_scope(relocated, Some(Path::new(""))),
            Some(FlatpakScope::System)
        );
    }

    #[test]
    fn an_unknown_app_path_has_no_scope() {
        assert_eq!(
            flatpak_install_scope("[Instance]\nbranch=stable\n", None),
            None
        );
        assert_eq!(flatpak_install_scope("[Instance]\napp-path=\n", None), None);
        assert_eq!(
            flatpak_install_scope("[Instance]\napp-path=files\n", None),
            None
        );
        assert_eq!(
            flatpak_install_scope("[Application]\napp-path=/home/ali/files\n", None),
            None
        );
    }

    #[test]
    fn a_flatpak_installs_itself_only_with_host_access_and_a_known_scope() {
        let home = Some(Path::new("/home/ali"));
        assert_eq!(
            flatpak_install(INFO, home),
            Install::Flatpak(FlatpakScope::User)
        );
        let without_permission = INFO.replace("org.freedesktop.Flatpak=talk", "");
        assert_eq!(flatpak_install(&without_permission, home), Install::Handoff);
        let without_path = INFO.replace("app-path=", "other=");
        assert_eq!(flatpak_install(&without_path, home), Install::Handoff);
        assert_eq!(flatpak_install("", home), Install::Handoff);
    }

    #[test]
    fn only_the_handoff_leaves_the_installation_to_the_user() {
        assert_eq!(Install::Handoff.kind(), InstallKind::Package);
        assert_eq!(Install::AppImage.kind(), InstallKind::Restart);
        assert_eq!(
            Install::Flatpak(FlatpakScope::System).kind(),
            InstallKind::Restart
        );
        assert_eq!(
            Install::SystemPackage(PackageFormat::Rpm).kind(),
            InstallKind::Restart
        );
    }

    #[test]
    fn pkexec_refusals_are_cancellations_and_other_failures_are_errors() {
        for code in [126, 127] {
            let error = pkexec_failure(Some(code), b"Error executing command as another user");
            assert_eq!(error.code.as_deref(), Some("cancelled"));
            assert_eq!(error.message, "Installation cancelled");
        }
        for code in [Some(0), Some(1), Some(2), Some(125), Some(128), None] {
            let error = pkexec_failure(code, b"warning\nerror: Failed dependencies\n");
            assert_eq!(error.code, None);
            assert_eq!(
                error.message,
                "The package installer could not install the update: error: Failed dependencies"
            );
        }
        assert_eq!(
            pkexec_failure(Some(1), b"").message,
            "The package installer could not install the update"
        );
    }

    #[test]
    fn the_error_message_shows_a_clean_short_last_line() {
        assert_eq!(last_line(b""), None);
        assert_eq!(last_line(b"  \n\n \t\n"), None);
        assert_eq!(last_line(b"\x1b\x07\n"), None);
        assert_eq!(
            last_line(b"first\n  second \x1b[0m line\t\n\n").as_deref(),
            Some("second [0m line")
        );
        let long = "x".repeat(MESSAGE_LIMIT * 3);
        assert_eq!(
            last_line(long.as_bytes()).map(|line| line.chars().count()),
            Some(MESSAGE_LIMIT)
        );
        assert_eq!(
            last_line(&[0xff, b'o', b'k']).as_deref(),
            Some("\u{fffd}ok")
        );
    }

    #[test]
    fn error_output_is_bounded_to_its_tail() {
        let mut input = vec![b'a'; 10_000];
        input.extend_from_slice(b"the end\n");
        let tail = read_tail(input.as_slice(), 64);
        assert_eq!(tail.len(), 64);
        assert!(tail.ends_with(b"the end\n"));
        assert_eq!(read_tail(&b"short"[..], 64), b"short");
        assert!(read_tail(&b""[..], 64).is_empty());
        assert_eq!(
            read_tail(&[7_u8; 5000][..], STDERR_LIMIT).len(),
            STDERR_LIMIT
        );
    }

    /// Tests that start processes take turns: executing a file that another
    /// thread has just written can fail with "text file busy" while a
    /// concurrent fork still holds the descriptor.
    static PROCESSES: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn a_failing_installer_reports_its_status_and_a_bounded_last_error_line() {
        let _turn = PROCESSES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut command = Command::new("sh");
        command.args([
            "-c",
            "echo noise >&2; echo 'boom: not installed' >&2; exit 3",
        ]);
        let finished = run(command).expect("run sh");
        assert_eq!(finished.status.code(), Some(3));
        assert_eq!(
            failure("Flatpak", &finished.stderr).message,
            "Flatpak could not install the update: boom: not installed"
        );

        // A tool that writes far more than the pipe holds is drained, not stalled.
        let mut chatty = Command::new("sh");
        chatty.args([
            "-c",
            "head -c 300000 /dev/zero | tr '\\0' a >&2; echo end >&2",
        ]);
        let finished = run(chatty).expect("run chatty sh");
        assert!(finished.status.success());
        assert_eq!(finished.stderr.len(), STDERR_LIMIT);
        assert!(finished.stderr.ends_with(b"aaaend\n"));

        let error = run_logged(
            "test",
            Command::new("/nonexistent/installer"),
            "Could not run it",
        )
        .err()
        .expect("a missing program fails");
        assert_eq!(error.message, "Could not run it");
    }

    /// Runs the real relaunch script with a stand-in `flatpak` that lists the
    /// old instance for a number of polls.
    fn relaunch_with_listed_polls(listed: u32, id: &str, ps: &str) -> (String, u32, String) {
        let directory = tempfile::tempdir().expect("directory");
        let bin = directory.path().join("bin");
        std::fs::create_dir(&bin).expect("bin");
        std::fs::write(directory.path().join("listed"), listed.to_string()).expect("listed");
        let program = bin.join("flatpak");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\ncase \"$1\" in\nps)\n  n=$(cat \"$FAKE_DIR/polls\" 2>/dev/null || echo 0)\n  echo $((n + 1)) > \"$FAKE_DIR/polls\"\n  if [ \"$n\" -lt \"$(cat \"$FAKE_DIR/listed\")\" ]; then\n    printf '%s' '{ps}'\n  else\n    printf 'Application\\ncom.liwyd.termru.other\\n'\n  fi\n  ;;\nrun) echo \"$2\" > \"$FAKE_DIR/ran\" ;;\nesac\n"
            ),
        )
        .expect("fake flatpak");
        std::fs::set_permissions(&program, Permissions::from_mode(0o755)).expect("chmod");
        let mut path = vec![bin];
        path.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        let args = relaunch_args(id);
        let output = Command::new("sh")
            .args(&args[2..])
            .env("PATH", std::env::join_paths(path).expect("join PATH"))
            .env("FAKE_DIR", directory.path())
            .output()
            .expect("run the relaunch script");
        assert!(output.status.success());
        let read =
            |name: &str| std::fs::read_to_string(directory.path().join(name)).unwrap_or_default();
        (
            String::from_utf8_lossy(&output.stdout).into_owned(),
            read("polls").trim().parse().unwrap_or(0),
            read("ran").trim().to_owned(),
        )
    }

    #[test]
    fn the_relaunch_script_reports_waits_for_the_old_instance_and_runs_the_new_one() {
        let _turn = PROCESSES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let listed = "Application\ncom.liwyd.termru   \ncom.example.Other\n";

        // The old instance is listed (with padding) for three polls, then gone.
        let (stdout, polls, ran) = relaunch_with_listed_polls(3, "com.liwyd.termru", listed);
        assert_eq!(stdout, "ready\n");
        assert_eq!(polls, 4);
        assert_eq!(ran, "com.liwyd.termru");

        // Nothing to wait for, and a longer name does not count as the old instance.
        let (stdout, polls, ran) = relaunch_with_listed_polls(0, "com.liwyd.termru", listed);
        assert_eq!(stdout, "ready\n");
        assert_eq!(polls, 1);
        assert_eq!(ran, "com.liwyd.termru");

        // Another application's instance does not delay the relaunch.
        let (_, polls, ran) = relaunch_with_listed_polls(5, "com.example.Third", listed);
        assert_eq!(polls, 1);
        assert_eq!(ran, "com.example.Third");
    }

    #[test]
    fn the_search_finds_the_first_executable_in_an_absolute_entry() {
        let first = tempfile::tempdir().expect("first directory");
        let second = tempfile::tempdir().expect("second directory");
        let third = tempfile::tempdir().expect("third directory");
        std::fs::write(first.path().join("pkexec"), b"not executable").expect("plain file");
        std::fs::create_dir(second.path().join("pkexec")).expect("directory");
        let wanted = third.path().join("pkexec");
        std::fs::write(&wanted, b"#!/bin/sh\n").expect("program");
        std::fs::set_permissions(&wanted, Permissions::from_mode(0o755)).expect("chmod");

        let path =
            std::env::join_paths([first.path(), second.path(), third.path()]).expect("join paths");
        assert_eq!(find_in_path("pkexec", Some(&path)), Some(wanted.clone()));
        assert_eq!(find_in_path("rpm", Some(&path)), None);
        assert_eq!(find_in_path("pkexec", None), None);
        assert_eq!(find_in_path("pkexec", Some(OsStr::new(""))), None);
    }

    #[test]
    fn the_flatpak_command_keeps_the_bundle_path_as_one_argument() {
        let bundle =
            Path::new("/home/ali/.var/app/com.liwyd.termru/cache/it's a \"dir\"/x y.flatpak");
        let args = flatpak_install_args(FlatpakScope::User, bundle);
        assert_eq!(
            args,
            [
                "--host",
                "flatpak",
                "install",
                "--user",
                "--reinstall",
                "--noninteractive",
                "-y",
                "--bundle",
                bundle.to_str().expect("utf-8 path"),
            ]
        );
        assert!(
            flatpak_install_args(FlatpakScope::System, bundle)
                .iter()
                .any(|arg| arg == "--system")
        );
    }

    #[test]
    fn the_relaunch_script_receives_the_application_id_as_an_argument() {
        let args = relaunch_args("com.liwyd.termru");
        assert_eq!(args[..3], ["--host", "sh", "-c"]);
        assert_eq!(args[4..], ["sh", "com.liwyd.termru"]);
        assert!(!args[3].contains("com.liwyd"));
        assert!(args[3].contains("flatpak ps --columns=application"));
        assert!(args[3].contains("exec flatpak run \"$1\""));
        assert!(!args.contains(&"--watch-bus"));

        let hostile = relaunch_args("x'; touch /tmp/pwned; '");
        assert_eq!(hostile[3], RELAUNCH_SCRIPT);
        assert_eq!(hostile[5], "x'; touch /tmp/pwned; '");
    }

    #[test]
    fn the_package_install_uses_absolute_programs_and_ends_options() {
        let package = Path::new("/home/ali/.cache/x y/termru-update.rpm");
        assert_eq!(
            package_install_args(PackageFormat::Rpm, package),
            [
                "/usr/bin/rpm",
                "-U",
                "--",
                "/home/ali/.cache/x y/termru-update.rpm"
            ]
        );
        assert_eq!(
            package_install_args(PackageFormat::Deb, package),
            [
                "/usr/bin/dpkg",
                "-i",
                "--",
                "/home/ali/.cache/x y/termru-update.rpm"
            ]
        );
        assert_eq!(PackageFormat::Deb.extension(), "deb");
        assert_eq!(PackageFormat::Rpm.extension(), "rpm");
    }

    #[test]
    fn the_package_is_written_to_a_private_directory_and_never_replaced() {
        let cache = tempfile::tempdir().expect("cache");
        let nested = cache.path().join("termru-updates");
        let directory = private_directory(&nested).expect("private directory");
        let mode = |path: &Path| path.metadata().expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode(directory.path()), 0o700);
        assert!(directory.path().starts_with(&nested));

        let package = directory.path().join("termru-update.deb");
        write_private(&package, b"verified bytes").expect("write");
        assert_eq!(mode(&package), 0o600);
        assert_eq!(std::fs::read(&package).expect("read"), b"verified bytes");
        assert!(write_private(&package, b"other").is_err());
        assert_eq!(
            std::fs::read(&package).expect("read again"),
            b"verified bytes"
        );
    }
}
