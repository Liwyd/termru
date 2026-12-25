//! Window commands.
//!
//! A session is owned by the app, not by a window: moving a tab to another
//! window opens a new view that *attaches* to the running session (the SSH
//! connection is never dropped).

use tauri::State;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::app_error::CommandError;
use crate::state::AppState;

/// Opens a new window rendering an existing session.
///
/// The new window receives the session id in its URL query
/// (`index.html?attach=<session id>`); the frontend attaches to it and shows
/// the same scrollback. The session itself keeps running in the background.
#[tauri::command]
pub fn window_open_session(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    title: String,
) -> Result<String, CommandError> {
    let info = state
        .sessions
        .info(&id)
        .ok_or_else(|| CommandError::not_found("session", &id))?;
    if !matches!(info.status, crate::state::SessionStatusDto::Ready) {
        return Err(CommandError::new(
            "only a connected session can be moved to a new window",
        ));
    }

    let label = format!("session-{id}");
    if let Some(existing) = app.get_webview_window(&label) {
        // Already open: focus it instead of creating a duplicate view.
        let _ = existing.set_focus();
        return Ok(label);
    }

    let url = format!("index.html?attach={id}");
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(1000.0, 700.0)
        .build()
        .map_err(|error| CommandError::new(format!("could not open the window: {error}")))?;
    let _ = window.set_focus();
    Ok(label)
}

/// Closes a window (its views go away; sessions stay owned by the app).
#[tauri::command]
pub fn window_close(app: AppHandle, label: String) -> Result<(), CommandError> {
    if let Some(window) = app.get_webview_window(&label) {
        window
            .close()
            .map_err(|error| CommandError::new(format!("could not close the window: {error}")))?;
    }
    Ok(())
}

#[path = "window_docking.rs"]
mod docking;
#[cfg(target_os = "linux")]
#[path = "window_dock_native.rs"]
mod native;

use docking::{CLAIM_TIMEOUT, DockBranch, DockResult, OFFER_TIMEOUT};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{Emitter, EventTarget, PhysicalPosition, PhysicalSize, Webview, WebviewWindow};
use uuid::Uuid;

use crate::state::SessionUpdate;

pub use docking::DockBroker;
#[cfg(target_os = "linux")]
pub use native::NativeDock;

#[tauri::command]
pub fn window_dock_offer(
    app: AppHandle,
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
    branch: DockBranch,
) -> Result<(), CommandError> {
    broker.offer(token, webview.label(), branch, &state.sessions)?;
    expire_offer(app, token, OFFER_TIMEOUT);
    Ok(())
}

#[tauri::command]
pub fn window_dock_claim(
    app: AppHandle,
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
) -> Result<DockBranch, CommandError> {
    let branch = broker.claim(token, webview.label(), &state.sessions)?;
    expire_offer(app, token, CLAIM_TIMEOUT);
    Ok(branch)
}

fn expire_offer(app: AppHandle, token: Uuid, after: std::time::Duration) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(after).await;
        let state = app.state::<AppState>();
        app.state::<DockBroker>().expire(token, &state.sessions);
    });
}

#[tauri::command]
pub async fn window_dock_attach(
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
    id: String,
    channel: Channel<SessionUpdate>,
) -> Result<(), CommandError> {
    broker.attach(token, webview.label(), &id, channel, &state.sessions)
}

#[tauri::command]
pub fn window_dock_commit(
    app: AppHandle,
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
) -> Result<(), CommandError> {
    broker.commit(token, webview.label(), &state.sessions)?;
    if let Some(window) = app.get_webview_window(webview.label()) {
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub fn window_dock_cancel(
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
) -> Result<DockResult, CommandError> {
    broker.cancel(token, webview.label(), &state.sessions)
}

#[tauri::command]
pub fn window_dock_result(
    broker: State<'_, DockBroker>,
    webview: Webview,
    token: Uuid,
) -> Result<DockResult, CommandError> {
    broker.result(token, webview.label())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DockRoute {
    Preview,
    Clear,
    Drop,
    Desktop,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
struct DockPointer {
    source: String,
    x: f64,
    y: f64,
    token: Option<Uuid>,
}

#[tauri::command]
pub fn window_dock_route(
    app: AppHandle,
    state: State<'_, AppState>,
    broker: State<'_, DockBroker>,
    webview: Webview,
    action: DockRoute,
    token: Option<Uuid>,
    branch: Option<DockBranch>,
) -> Result<bool, CommandError> {
    let source = webview.label();
    if let Some(branch) = branch {
        let token = token.ok_or_else(|| CommandError::new("the terminal move is missing"))?;
        broker.offer(token, source, branch, &state.sessions)?;
        expire_offer(app.clone(), token, OFFER_TIMEOUT);
    }
    if matches!(
        action,
        DockRoute::Clear | DockRoute::Drop | DockRoute::Desktop
    ) {
        clear_hover(&app, &broker, source, None);
    }
    if matches!(action, DockRoute::Clear) {
        return Ok(false);
    }
    if matches!(action, DockRoute::Desktop) {
        let token = token.ok_or_else(|| CommandError::new("the terminal move is missing"))?;
        create_dock_window(&app, &broker, source, token)?;
        return Ok(true);
    }
    let cursor = app
        .cursor_position()
        .map_err(|error| CommandError::new(error.to_string()))?;
    match window_hit(&app, &broker, source, cursor.x, cursor.y) {
        Some(WindowHit::Content(target, x, y)) if target != source => {
            let event = if matches!(action, DockRoute::Drop) {
                let token =
                    token.ok_or_else(|| CommandError::new("the terminal move is missing"))?;
                broker.direct(token, source, &target)?;
                "window-dock-pointer-drop"
            } else {
                clear_hover(&app, &broker, source, Some(&target));
                "window-dock-pointer-preview"
            };
            app.emit_to(
                EventTarget::webview_window(target),
                event,
                DockPointer {
                    source: source.into(),
                    x,
                    y,
                    token,
                },
            )
            .map_err(|error| CommandError::new(error.to_string()))?;
            Ok(true)
        }
        None if matches!(action, DockRoute::Drop)
            && app
                .monitor_from_point(cursor.x, cursor.y)
                .ok()
                .flatten()
                .is_some() =>
        {
            let token = token.ok_or_else(|| CommandError::new("the terminal move is missing"))?;
            create_dock_window(&app, &broker, source, token)?;
            Ok(true)
        }
        _ => {
            clear_hover(&app, &broker, source, None);
            Ok(false)
        }
    }
}

enum WindowHit {
    Content(String, f64, f64),
    Frame,
}

fn window_hit(
    app: &AppHandle,
    broker: &DockBroker,
    source: &str,
    x: f64,
    y: f64,
) -> Option<WindowHit> {
    let mut windows: Vec<_> = app
        .webview_windows()
        .into_values()
        .filter(|window| window.label() == "main" || window.label().starts_with("session-"))
        .collect();
    windows
        .sort_by_cached_key(|window| (window.label() == source, broker.focus_rank(window.label())));
    windows.into_iter().rev().find_map(|window| {
        if !window.is_visible().ok()? || window.is_minimized().unwrap_or(false) {
            return None;
        }
        let inner = window.inner_position().ok()?;
        let size = window.inner_size().ok()?;
        let scale = window.scale_factor().ok()?;
        if let Some((x, y)) = content_coordinates(x, y, inner, size, scale) {
            return Some(WindowHit::Content(window.label().into(), x, y));
        }
        let outer = window.outer_position().ok()?;
        let size = window.outer_size().ok()?;
        contains(
            x - f64::from(outer.x),
            y - f64::from(outer.y),
            size.width,
            size.height,
        )
        .then_some(WindowHit::Frame)
    })
}

fn content_coordinates(
    x: f64,
    y: f64,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
) -> Option<(f64, f64)> {
    let dx = x - f64::from(origin.x);
    let dy = y - f64::from(origin.y);
    (scale.is_finite() && scale > 0.0 && contains(dx, dy, size.width, size.height))
        .then_some((dx / scale, dy / scale))
}

fn contains(x: f64, y: f64, width: u32, height: u32) -> bool {
    x >= 0.0 && y >= 0.0 && x < f64::from(width) && y < f64::from(height)
}

fn clear_hover(app: &AppHandle, broker: &DockBroker, source: &str, target: Option<&str>) {
    if let Some(previous) = broker.hover(source, target) {
        let _ = app.emit_to(
            EventTarget::webview_window(previous),
            "window-dock-pointer-clear",
            source,
        );
    }
}

fn create_dock_window(
    app: &AppHandle,
    broker: &DockBroker,
    source: &str,
    token: Uuid,
) -> Result<(), CommandError> {
    if app.webview_windows().len() >= termru_core::workspace::MAX_WINDOWS {
        return Err(CommandError::new("too many Termru windows are open"));
    }
    let label = format!("session-{token}");
    let title = broker.direct(token, source, &label)?;
    let url = format!("index.html?dock={token}");
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(1160.0, 740.0)
        .build()
        .map_err(|error| CommandError::new(format!("could not open the window: {error}")))?;
    Ok(())
}

/// Which drag carries a terminal between windows. Wayland keeps the global
/// coordinates private: there the windows of Termru are told by the system's own
/// drag and drop (`window_dock_native_begin`, ADR 0020). Everywhere else the
/// cursor position routes the drag (`window_dock_route`).
///
/// On Wayland this also connects the handlers of that drag to the webview of
/// the window, once, however often the page asks.
#[tauri::command]
pub async fn window_dock_transport(window: WebviewWindow) -> Result<&'static str, CommandError> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        let (send, receive) = tokio::sync::oneshot::channel();
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        window
            .with_webview(move |platform| {
                let webview = platform.inner();
                let wayland = webview.display().type_().name() == "GdkWaylandDisplay";
                let transport = if wayland { "native" } else { "pointer" };
                tracing::debug!(target: "termru::dock", window = label.as_str(), transport, "the dock transport");
                if wayland {
                    native::install(&webview, &app, &label);
                }
                let _ = send.send(transport);
            })
            .map_err(|error| CommandError::new(error.to_string()))?;
        receive
            .await
            .map_err(|error| CommandError::new(error.to_string()))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Ok("pointer")
    }
}

/// Starts the system drag of the offer `token` (made with `window_dock_offer`)
/// from the invoking window, whose pointer has left it with the button held.
/// `title` is the name on the drag icon. An error means no drag started; the
/// page then falls back to a window of its own on release.
#[tauri::command]
pub async fn window_dock_native_begin(
    window: WebviewWindow,
    token: Uuid,
    title: String,
) -> Result<(), CommandError> {
    #[cfg(target_os = "linux")]
    {
        native::begin(window, token, title).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, token, title);
        Err(CommandError::new(
            "the system drag between windows is only used on Wayland",
        ))
    }
}

/// Ends the system drag `token` for the page (it was cancelled before it
/// finished). Nothing is told back to the page. Does nothing when no such drag
/// is going on.
#[tauri::command]
pub async fn window_dock_native_abort(
    window: WebviewWindow,
    token: Uuid,
) -> Result<(), CommandError> {
    #[cfg(target_os = "linux")]
    {
        native::abort(window, token).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, token);
        Ok(())
    }
}

pub fn docking_window_focus(app: &AppHandle, label: &str) {
    if let Some(broker) = app.try_state::<DockBroker>() {
        broker.focus(label);
    }
}

pub fn docking_window_destroyed(app: &AppHandle, label: &str, state: &AppState) {
    if let Some(broker) = app.try_state::<DockBroker>() {
        clear_hover(app, &broker, label, None);
        broker.window_destroyed(label, &state.sessions);
    }
    #[cfg(target_os = "linux")]
    if let Some(native) = app.try_state::<NativeDock>() {
        native.window_destroyed(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pointer_coordinates_are_relative_to_the_destination_monitor_scale() {
        let origin = PhysicalPosition::new(-2000, 80);
        let size = PhysicalSize::new(1600, 900);

        assert_eq!(
            content_coordinates(-1900.0, 230.0, origin, size, 1.25),
            Some((80.0, 120.0))
        );
        assert_eq!(
            content_coordinates(-1900.0, 230.0, origin, size, 2.0),
            Some((50.0, 75.0))
        );
        assert_eq!(
            content_coordinates(-2000.0, 80.0, origin, size, 2.0),
            Some((0.0, 0.0))
        );
        assert_eq!(content_coordinates(-400.0, 80.0, origin, size, 2.0), None);
        assert_eq!(content_coordinates(-2001.0, 80.0, origin, size, 2.0), None);
        assert_eq!(content_coordinates(-2000.0, 80.0, origin, size, 0.0), None);
    }
}
