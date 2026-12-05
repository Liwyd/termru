use std::path::Path;

use serde::Serialize;
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, PluginHandle, TauriPlugin, mobile::PluginInvokeError},
};

use super::InstallResult;
use crate::app_error::CommandError;

struct AndroidUpdater<R: Runtime>(PluginHandle<R>);

pub(crate) fn android_plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("termru-android-updates")
        .setup(|app, api| {
            let plugin = api.register_android_plugin("com.liwyd.termru", "UpdatePlugin")?;
            app.manage(AndroidUpdater(plugin));
            Ok(())
        })
        .build()
}

#[derive(Serialize)]
struct Package<'a> {
    path: &'a Path,
    version: &'a str,
}

pub(super) async fn verify(
    app: &AppHandle,
    path: &Path,
    version: &str,
) -> Result<(), CommandError> {
    app.state::<AndroidUpdater<tauri::Wry>>()
        .0
        .run_mobile_plugin_async("verify", Package { path, version })
        .await
        .map_err(android_error)
}

pub(super) async fn install(
    app: &AppHandle,
    path: &Path,
    version: &str,
) -> Result<InstallResult, CommandError> {
    app.state::<AndroidUpdater<tauri::Wry>>()
        .0
        .run_mobile_plugin_async("install", Package { path, version })
        .await
        .map_err(android_error)
}

fn android_error(error: PluginInvokeError) -> CommandError {
    if let PluginInvokeError::InvokeRejected(error) = error
        && let Some(message) = error.message
    {
        return match error.code {
            Some(code) => CommandError::with_code(&code, message),
            None => CommandError::new(message),
        };
    }
    CommandError::new("Android could not verify or open the Termru update")
}
