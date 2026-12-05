//! GitHub release discovery and user-initiated, verified update installation.

mod github;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "android")]
mod mobile;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use semver::Version;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tokio::{io::AsyncWriteExt, sync::oneshot};

use crate::app_error::CommandError;
use github::{Asset, Release};

#[cfg(target_os = "android")]
pub(crate) use mobile::android_plugin;

const CACHE_DIR: &str = "termru-updates";
const CACHE_PREFIX: &str = "release-";

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum InstallKind {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    Restart,
    #[cfg(target_os = "android")]
    Android,
    #[cfg(target_os = "linux")]
    Package,
    Release,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseInfo {
    version: String,
    kind: InstallKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    asset_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckReport {
    current_version: String,
    release: Option<ReleaseInfo>,
    downloaded: bool,
}

#[derive(Clone)]
struct Artifact {
    asset: Asset,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    signed: tauri_plugin_updater::Update,
    #[cfg(target_os = "linux")]
    install: linux::Install,
}

struct Candidate {
    page: String,
    summary: ReleaseInfo,
    artifact: Option<Artifact>,
}

struct Staged {
    _directory: Mutex<tempfile::TempDir>,
    path: PathBuf,
}

enum Busy {
    Checking,
    Downloading(Option<oneshot::Sender<()>>),
    Verifying,
    Installing,
    #[cfg(target_os = "linux")]
    Saving,
}

#[derive(Default)]
struct Workflow {
    candidate: Option<Arc<Candidate>>,
    staged: Option<Arc<Staged>>,
    busy: Option<Busy>,
}

#[derive(Default)]
pub(crate) struct UpdateState(Mutex<Workflow>);

impl UpdateState {
    fn lock(&self) -> MutexGuard<'_, Workflow> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn begin(&self, busy: Busy) -> Result<Operation<'_>, CommandError> {
        let mut state = self.lock();
        if state.busy.is_some() {
            return Err(CommandError::new("An update action is already in progress"));
        }
        state.busy = Some(busy);
        Ok(Operation(self))
    }

    fn cancel_download(&self) -> bool {
        match &mut self.lock().busy {
            Some(Busy::Downloading(signal)) => {
                signal.take().is_some_and(|cancel| cancel.send(()).is_ok())
            }
            _ => false,
        }
    }
}

struct Operation<'a>(&'a UpdateState);

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0.lock().busy = None;
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub(crate) enum Progress {
    Downloading { received: u64, total: Option<u64> },
    Verifying,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(target_os = "android", derive(serde::Deserialize))]
pub(crate) enum InstallResult {
    #[cfg(target_os = "linux")]
    PackageOpened,
    #[cfg(target_os = "android")]
    PermissionRequired,
    #[cfg(target_os = "android")]
    Cancelled,
    #[cfg(target_os = "android")]
    Installed,
    #[cfg(target_os = "linux")]
    Restarting,
}

#[derive(Clone, Copy)]
struct Target {
    kind: InstallKind,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    manifest_key: &'static str,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    extension: &'static str,
    #[cfg(target_os = "linux")]
    install: linux::Install,
}

fn target(_app: &AppHandle) -> Option<Target> {
    #[cfg(target_os = "android")]
    if !cfg!(debug_assertions)
        && _app.config().identifier == "com.liwyd.termru"
        && cfg!(target_arch = "aarch64")
    {
        return Some(Target {
            kind: InstallKind::Android,
        });
    }

    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    if matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::Nsis)
    ) {
        return Some(Target {
            kind: InstallKind::Restart,
            manifest_key: "windows-x86_64-nsis",
            extension: "-setup.exe",
        });
    }

    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        linux::target(_app)
    }

    #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
    None
}

fn require_main(window: &WebviewWindow) -> Result<(), CommandError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(CommandError::new(
            "Manage updates from the main Termru window",
        ))
    }
}

#[tauri::command]
pub(crate) async fn update_check(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<CheckReport, CommandError> {
    require_main(&window)?;
    let _operation = state.begin(Busy::Checking)?;
    let installed = &app.package_info().version;
    let release = github::latest().await?;
    let candidate = match release.newer_version(installed)? {
        Some(version) => Some(Arc::new(prepare_candidate(&app, version, release).await)),
        None => None,
    };
    let mut state = state.lock();
    let same_release = match (&state.candidate, &candidate) {
        (Some(old), Some(new)) => match (&old.artifact, &new.artifact) {
            (Some(old_artifact), Some(new_artifact)) => {
                old.summary.version == new.summary.version
                    && old_artifact.asset == new_artifact.asset
                    && match_signatures(old_artifact, new_artifact)
            }
            _ => false,
        },
        _ => false,
    };
    if !same_release {
        state.staged = None;
    }
    state.candidate = candidate;
    Ok(CheckReport {
        current_version: installed.to_string(),
        release: state
            .candidate
            .as_ref()
            .map(|release| release.summary.clone()),
        downloaded: state.staged.is_some(),
    })
}

fn match_signatures(_first: &Artifact, _second: &Artifact) -> bool {
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        _first.signed.signature == _second.signed.signature
            && _first.signed.download_url == _second.signed.download_url
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    true
}

async fn prepare_candidate(app: &AppHandle, version: Version, release: Release) -> Candidate {
    let target = target(app);
    let kind = target.map_or(InstallKind::Release, |target| target.kind);
    let artifact = match target {
        Some(target) => prepare_artifact(app, &release, &version, target)
            .await
            .map(Some),
        None => Ok(None),
    };

    Candidate {
        page: release.page(),
        summary: ReleaseInfo {
            version: version.to_string(),
            kind,
            asset_name: artifact.as_ref().ok().and_then(|artifact| {
                artifact
                    .as_ref()
                    .map(|artifact| artifact.asset.name.clone())
            }),
            size: artifact
                .as_ref()
                .ok()
                .and_then(|artifact| artifact.as_ref().map(|artifact| artifact.asset.size)),
            download_error: artifact.as_ref().err().map(|error| error.message.clone()),
        },
        artifact: artifact.ok().flatten(),
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
async fn prepare_artifact(
    app: &AppHandle,
    release: &Release,
    version: &Version,
    target: Target,
) -> Result<Artifact, CommandError> {
    use tauri_plugin_updater::UpdaterExt;

    let manifest_asset = release.asset("latest.json")?;
    let response = github::asset_response(&manifest_asset).await?;
    let metadata = github::read_metadata(response).await?;
    if metadata.len() as u64 != manifest_asset.size {
        return Err(CommandError::new(
            "The signed update manifest download is incomplete",
        ));
    }
    let manifest: serde_json::Value = serde_json::from_slice(&metadata)
        .map_err(|_| CommandError::new("The signed update manifest could not be read"))?;
    // The builder requires an endpoint. Termru reads the fixed release asset
    // itself, then uses the official updater to restore, verify and install.
    let endpoint =
        tauri::Url::parse("https://github.com/Liwyd/termru/releases/latest/download/latest.json")
            .map_err(|_| CommandError::new("The update endpoint is invalid"))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .and_then(|updater| updater.target(target.manifest_key).build())
        .map_err(|_| {
            CommandError::new("This installation could not initialize its signed updater")
        })?;
    let signed = updater
        .restore_update(manifest)
        .map_err(|_| {
            CommandError::new("The release has no valid signed manifest entry for this installer")
        })?
        .ok_or_else(|| CommandError::new("The signed manifest does not announce a newer update"))?;
    if signed.version != version.to_string() || signed.signature.is_empty() {
        return Err(CommandError::new(
            "The signed manifest does not match the GitHub release",
        ));
    }
    let asset = release.desktop_asset(&signed.download_url, target.extension)?;
    Ok(Artifact {
        asset,
        signed,
        #[cfg(target_os = "linux")]
        install: target.install,
    })
}

#[cfg(target_os = "android")]
async fn prepare_artifact(
    _app: &AppHandle,
    release: &Release,
    version: &Version,
    _target: Target,
) -> Result<Artifact, CommandError> {
    Ok(Artifact {
        asset: release.asset(&format!("Termru_{version}_arm64-v8a.apk"))?,
    })
}

#[cfg(not(any(target_os = "android", target_os = "linux", target_os = "windows")))]
async fn prepare_artifact(
    _app: &AppHandle,
    _release: &Release,
    _version: &Version,
    _target: Target,
) -> Result<Artifact, CommandError> {
    Err(CommandError::new(
        "This installation needs an update from GitHub",
    ))
}

fn cancelled() -> CommandError {
    CommandError::with_code("cancelled", "Update download cancelled")
}

#[tauri::command]
pub(crate) async fn update_download(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdateState>,
    progress: Channel<Progress>,
) -> Result<(), CommandError> {
    require_main(&window)?;
    let (cancel, mut signal) = oneshot::channel();
    let _operation = state.begin(Busy::Downloading(Some(cancel)))?;
    let candidate = {
        let workflow = state.lock();
        if workflow.staged.is_some() {
            return Ok(());
        }
        workflow
            .candidate
            .clone()
            .ok_or_else(|| CommandError::new("Check for an available update first"))?
    };
    let artifact = candidate.artifact.as_ref().ok_or_else(|| {
        CommandError::new("There is no downloadable update for this installation")
    })?;

    let staged = tokio::select! {
        biased;
        _ = &mut signal => return Err(cancelled()),
        result = download(&app, &artifact.asset, &progress) => result?,
    };

    {
        let mut workflow = state.lock();
        if !matches!(workflow.busy, Some(Busy::Downloading(Some(_)))) {
            return Err(cancelled());
        }
        workflow.busy = Some(Busy::Verifying);
    }
    let _ = progress.send(Progress::Verifying);
    verify(&app, &candidate, Arc::clone(&staged)).await?;
    state.lock().staged = Some(staged);
    Ok(())
}

#[tauri::command]
pub(crate) async fn update_cancel(
    window: WebviewWindow,
    state: State<'_, UpdateState>,
) -> Result<bool, CommandError> {
    require_main(&window)?;
    Ok(state.cancel_download())
}

async fn download(
    app: &AppHandle,
    asset: &Asset,
    progress: &Channel<Progress>,
) -> Result<Arc<Staged>, CommandError> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| CommandError::new("The app update cache is unavailable"))?
        .join(CACHE_DIR);
    tokio::fs::create_dir_all(&cache)
        .await
        .map_err(storage_error)?;
    prune_cache(&cache).await;
    let directory = tempfile::Builder::new()
        .prefix(CACHE_PREFIX)
        .tempdir_in(&cache)
        .map_err(storage_error)?;
    let path = directory.path().join(&asset.name);
    let mut file = tokio::fs::File::create(&path)
        .await
        .map_err(storage_error)?;
    let mut response = github::asset_response(asset).await?;
    let total = response.content_length().or(Some(asset.size));
    let mut received = 0_u64;
    let mut last_update = Instant::now();
    let _ = progress.send(Progress::Downloading { received, total });
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| CommandError::new("The update download was interrupted. Try again."))?
    {
        received += chunk.len() as u64;
        if received > asset.size {
            return Err(CommandError::new(
                "The update download exceeds the advertised size",
            ));
        }
        file.write_all(&chunk).await.map_err(storage_error)?;
        if last_update.elapsed() >= Duration::from_millis(120) || received == asset.size {
            let _ = progress.send(Progress::Downloading { received, total });
            last_update = Instant::now();
        }
    }
    if received != asset.size {
        return Err(CommandError::new(
            "The update download is incomplete. Try again.",
        ));
    }
    file.flush().await.map_err(storage_error)?;
    file.sync_all().await.map_err(storage_error)?;
    drop(file);
    Ok(Arc::new(Staged {
        _directory: Mutex::new(directory),
        path,
    }))
}

async fn prune_cache(cache: &Path) {
    let Ok(mut dirs) = tokio::fs::read_dir(cache).await else {
        return;
    };
    while let Ok(Some(entry)) = dirs.next_entry().await {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with(CACHE_PREFIX)
            || !entry.file_type().await.is_ok_and(|kind| kind.is_dir())
        {
            continue;
        }
        if entry
            .metadata()
            .await
            .ok()
            .and_then(|entry| entry.modified().ok())
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > Duration::from_secs(24 * 60 * 60))
        {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
}

fn storage_error(_error: std::io::Error) -> CommandError {
    CommandError::new("Could not store the update. Check available space and file permissions.")
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
async fn verify(
    _app: &AppHandle,
    candidate: &Candidate,
    staged: Arc<Staged>,
) -> Result<(), CommandError> {
    let artifact = artifact_of(candidate)?;
    tauri::async_runtime::spawn_blocking(move || verified_bytes(&staged, &artifact).map(drop))
        .await
        .map_err(|_| CommandError::new("Could not verify the downloaded update"))?
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn verified_bytes(staged: &Staged, artifact: &Artifact) -> Result<Vec<u8>, CommandError> {
    let bytes = read_staged(staged, artifact.asset.size)
        .map_err(|error| CommandError::with_code("invalid_package", error.message))?;
    artifact.signed.verify(&bytes).map_err(|_| {
        CommandError::with_code(
            "invalid_package",
            "The update signature or signed version is invalid",
        )
    })?;
    Ok(bytes)
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn read_staged(staged: &Staged, size: u64) -> Result<Vec<u8>, CommandError> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(&staged.path)
        .map_err(storage_error)?
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(storage_error)?;
    if bytes.len() as u64 == size {
        Ok(bytes)
    } else {
        Err(CommandError::new("The saved update package is incomplete"))
    }
}

#[cfg(target_os = "android")]
async fn verify(
    app: &AppHandle,
    candidate: &Candidate,
    staged: Arc<Staged>,
) -> Result<(), CommandError> {
    mobile::verify(app, &staged.path, &candidate.summary.version).await
}

#[cfg(not(any(target_os = "android", target_os = "linux", target_os = "windows")))]
async fn verify(
    _app: &AppHandle,
    _candidate: &Candidate,
    _staged: Arc<Staged>,
) -> Result<(), CommandError> {
    Err(CommandError::new(
        "In-app installation is unavailable on this platform",
    ))
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn artifact_of(candidate: &Candidate) -> Result<Artifact, CommandError> {
    candidate
        .artifact
        .clone()
        .ok_or_else(|| CommandError::new("There is no update package for this installation"))
}

#[cfg(any(target_os = "android", target_os = "linux", target_os = "windows"))]
fn invalid_staged(state: &UpdateState, error: CommandError) -> CommandError {
    state.lock().staged = None;
    CommandError::with_code("invalid_package", error.message)
}

/// A failed external installer keeps the staged package unless its bytes no
/// longer verify.
#[cfg(target_os = "linux")]
fn installer_error(state: &UpdateState, error: CommandError) -> CommandError {
    if error.code.as_deref() == Some("invalid_package") {
        invalid_staged(state, error)
    } else {
        error
    }
}

fn staged_of(state: &UpdateState) -> Result<(Arc<Candidate>, Arc<Staged>), CommandError> {
    let workflow = state.lock();
    workflow
        .candidate
        .clone()
        .zip(workflow.staged.clone())
        .ok_or_else(|| CommandError::new("Download and verify the update before installing it"))
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn require_no_detached_windows(app: &AppHandle) -> Result<(), CommandError> {
    if app
        .webview_windows()
        .keys()
        .any(|label| label.starts_with("session-"))
    {
        return Err(CommandError::new(
            "Move detached sessions back to the main window before updating",
        ));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn update_install(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<InstallResult, CommandError> {
    require_main(&window)?;
    let _operation = state.begin(Busy::Installing)?;
    let (candidate, staged) = staged_of(&state)?;

    #[cfg(target_os = "android")]
    {
        match mobile::install(&app, &staged.path, &candidate.summary.version).await {
            Err(error) if error.code.as_deref() == Some("invalid_package") => {
                Err(invalid_staged(&state, error))
            }
            result => result,
        }
    }

    #[cfg(target_os = "linux")]
    {
        let artifact = artifact_of(&candidate)?;
        match artifact.install {
            // Tauri's updater replaces the AppImage below.
            linux::Install::AppImage => {}
            linux::Install::Handoff => {
                // Keep a verified package available while the external installer has
                // it open. Old handoff files are cleaned during later download attempts.
                if let Err(error) = verify(&app, &candidate, Arc::clone(&staged)).await {
                    return Err(invalid_staged(&state, error));
                }
                tauri_plugin_opener::open_path(&staged.path, None::<&str>)
                    .map_err(|_| CommandError::new(
                        "Could not open the system installer. Save the package and open it from the file manager.",
                    ))?;
                staged
                    ._directory
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .disable_cleanup(true);
                return Ok(InstallResult::PackageOpened);
            }
            linux::Install::Flatpak(scope) => {
                return linux::install_flatpak(&app, staged, artifact, scope)
                    .await
                    .map_err(|error| installer_error(&state, error));
            }
            linux::Install::SystemPackage(format) => {
                return linux::install_system_package(&app, staged, artifact, format)
                    .await
                    .map_err(|error| installer_error(&state, error));
            }
        }
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        require_no_detached_windows(&app)?;
        let artifact = artifact_of(&candidate)?;
        let installing_app = app.clone();
        let installation = tauri::async_runtime::spawn_blocking(move || {
            let bytes = verified_bytes(&staged, &artifact)?;
            require_no_detached_windows(&installing_app)?;
            // Tauri verifies again immediately before replacing the app or running NSIS.
            artifact.signed.install(&bytes).map_err(|_| {
                CommandError::new(
                    "Could not install the signed update. Check permissions and available space.",
                )
            })
        })
        .await
        .map_err(|_| CommandError::new("Could not start the update installer"))?;
        if let Err(error) = installation {
            return Err(if error.code.as_deref() == Some("invalid_package") {
                invalid_staged(&state, error)
            } else {
                error
            });
        }
        #[cfg(target_os = "linux")]
        {
            app.request_restart();
            Ok(InstallResult::Restarting)
        }
        #[cfg(target_os = "windows")]
        {
            Err(CommandError::new(
                "The Windows installer returned before restarting Termru",
            ))
        }
    }

    #[cfg(not(any(target_os = "android", target_os = "linux", target_os = "windows")))]
    {
        drop((app, candidate, staged));
        Err(CommandError::new(
            "This installation needs an update from GitHub",
        ))
    }
}

#[tauri::command]
pub(crate) async fn update_open_release(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<(), CommandError> {
    require_main(&window)?;
    let page = state
        .lock()
        .candidate
        .as_ref()
        .map(|candidate| candidate.page.clone())
        .unwrap_or_else(|| "https://github.com/Liwyd/termru/releases/latest".into());
    app.opener()
        .open_url(page, None::<&str>)
        .map_err(|_| CommandError::new("Could not open the Termru release page"))
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub(crate) async fn update_save_package(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<bool, CommandError> {
    use tauri_plugin_dialog::DialogExt;

    require_main(&window)?;
    let _operation = state.begin(Busy::Saving)?;
    let (candidate, staged) = staged_of(&state)?;
    if candidate.summary.kind != InstallKind::Package {
        return Err(CommandError::new(
            "Only system-managed update packages can be saved",
        ));
    }
    let artifact = artifact_of(&candidate)?;
    let (sender, receiver) = oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("Save verified Termru update")
        .set_file_name(artifact.asset.name.clone())
        .save_file(move |result| {
            let _ = sender.send(result);
        });
    let Some(destination) = receiver
        .await
        .map_err(|_| CommandError::new("The package save dialog closed unexpectedly"))?
    else {
        return Ok(false);
    };
    let destination = destination
        .into_path()
        .map_err(|_| CommandError::new("Choose a local file for the update package"))?;
    let saved = tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;

        let bytes = verified_bytes(&staged, &artifact)?;
        if let Some(parent) = destination.parent()
            && let Ok(mut output) = tempfile::NamedTempFile::new_in(parent)
        {
            output.write_all(&bytes).map_err(storage_error)?;
            output.as_file().sync_all().map_err(storage_error)?;
            output
                .persist(&destination)
                .map_err(|error| storage_error(error.error))?;
            return Ok(());
        }
        // A sandbox file chooser may grant a document without granting the
        // parent. Write only to the file selected in that native dialog.
        let mut output = std::fs::File::create(destination).map_err(storage_error)?;
        output.write_all(&bytes).map_err(storage_error)?;
        output.sync_all().map_err(storage_error)
    })
    .await
    .map_err(|_| CommandError::new("Could not save the verified update package"))?;
    if let Err(error) = saved {
        return Err(if error.code.as_deref() == Some("invalid_package") {
            invalid_staged(&state, error)
        } else {
            error
        });
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_backend_serializes_mutating_update_actions() {
        let state = UpdateState::default();
        let checking = state.begin(Busy::Checking).expect("start check");
        assert!(state.begin(Busy::Installing).is_err());
        drop(checking);
        assert!(state.begin(Busy::Installing).is_ok());
        assert!(state.begin(Busy::Checking).is_ok());
    }

    #[test]
    fn cancellation_applies_once_to_the_active_download() {
        let state = UpdateState::default();
        let (cancel, mut signal) = oneshot::channel();
        let operation = state
            .begin(Busy::Downloading(Some(cancel)))
            .expect("start download");
        assert!(state.cancel_download());
        assert!(signal.try_recv().is_ok());
        assert!(!state.cancel_download());
        assert!(state.begin(Busy::Checking).is_err());
        drop(operation);
        let _verification = state.begin(Busy::Verifying).expect("start verification");
        assert!(!state.cancel_download());
    }
}
