//! The system drag between Termru windows on Wayland.
//!
//! Wayland keeps the position of the pointer and of the windows private, so
//! the only way to learn which Termru window is under the pointer is the
//! compositor's own drag and drop. WebKitGTK's HTML5 drag with a custom type
//! does not get through it reliably, so the drag is made at the GTK level,
//! between the webviews of this process (ADR 0020).
//!
//! The source window asks for the drag with [`begin`] once the pointer of an
//! in-window drag has left it (the button is still held, so the implicit grab
//! is valid). Every webview carries the handlers of [`install`]: a window
//! under the drag tells its page where the pointer is (`over`), that it left
//! (`leave`) and where it was released (`drop`). The source learns how the drag
//! ended: released over nothing (`release`: the terminal gets a window of its
//! own), cancelled (`cancel`) or dropped on another Termru window (`dropped`:
//! that window now claims the terminal through the broker).
//!
//! Every step is logged at debug level with the target `termru::dock`.

use std::cell::RefCell;
use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use gtk::glib::Propagation;
use gtk::prelude::*;
use gtk::{DragResult, TargetEntry, TargetFlags, TargetList, gdk};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};
use uuid::Uuid;

use super::docking::DockBroker;
use crate::app_error::CommandError;

/// The only target of the drag. No data is ever requested: the token of the
/// offer does not travel in the drag, the windows learn it from the events.
const DOCK_TARGET: &str = "application/x-termru-dock";
const DOCK_INFO: u32 = 0x7d0c;

const EVENT_OVER: &str = "window-dock-native-over";
const EVENT_LEAVE: &str = "window-dock-native-leave";
const EVENT_DROP: &str = "window-dock-native-drop";
const EVENT_DROPPED: &str = "window-dock-native-dropped";
const EVENT_RELEASE: &str = "window-dock-native-release";
const EVENT_CANCEL: &str = "window-dock-native-cancel";

/// A drag that has not reported its end after this long is forgotten when the
/// next one begins (the broker's offer expires at 120 s, so nothing can still
/// claim it): a lost end must not block every later drag.
const STALE_AFTER: Duration = Duration::from_secs(150);
/// How long the command waits for the main thread to start the drag.
const BEGIN_TIMEOUT: Duration = Duration::from_secs(3);
/// The chip of the drag icon is drawn this far right of and below the pointer,
/// as the chip of the page is.
const CHIP_OFFSET: i32 = 14;
/// The transparent margin of the icon window; the chip's shadow falls in it.
const ICON_MARGIN: i32 = 12;
const ICON_HOT: i32 = ICON_MARGIN - CHIP_OFFSET;
const ICON_TITLE_CHARS: usize = 48;

#[derive(Clone, Serialize)]
struct Point {
    token: Uuid,
    x: f64,
    y: f64,
}

#[derive(Clone, Serialize)]
struct Token {
    token: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The drag is going on.
    Pending,
    /// A Termru window took the drop.
    Dropped,
    /// GTK reported that the drag failed.
    Failed,
}

#[derive(Debug)]
struct Active {
    token: Uuid,
    source: String,
    outcome: Outcome,
    /// The window the pointer is over now, for the log and the leave events.
    over: Option<String>,
    since: Instant,
}

/// What a window learns when the drag moves over it.
#[derive(Debug, PartialEq, Eq)]
pub struct Entered {
    pub token: Uuid,
    /// The first motion over this window since the pointer entered it.
    pub first: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Dropped {
    pub token: Uuid,
    pub source: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Finished {
    pub token: Uuid,
    pub outcome: Outcome,
}

/// The one system drag of the process and the windows that carry the handlers.
#[derive(Default)]
pub struct NativeDock {
    active: Mutex<Option<Active>>,
    installed: Mutex<HashSet<String>>,
}

impl NativeDock {
    fn active(&self) -> MutexGuard<'_, Option<Active>> {
        self.active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    /// Records the drag of `source`. Only one drag exists at a time.
    pub fn begin(&self, token: Uuid, source: &str) -> Result<(), CommandError> {
        self.begin_at(token, source, Instant::now())
    }

    fn begin_at(&self, token: Uuid, source: &str, now: Instant) -> Result<(), CommandError> {
        let mut active = self.active();
        if active
            .as_ref()
            .is_some_and(|a| now.saturating_duration_since(a.since) < STALE_AFTER)
        {
            return Err(CommandError::new("a terminal is already being dragged"));
        }
        *active = Some(Active {
            token,
            source: source.into(),
            outcome: Outcome::Pending,
            over: None,
            since: now,
        });
        Ok(())
    }

    /// The pointer of the drag is over `window`.
    pub fn enter(&self, window: &str) -> Option<Entered> {
        let mut guard = self.active();
        let active = guard.as_mut().filter(|a| a.outcome == Outcome::Pending)?;
        let first = active.over.as_deref() != Some(window);
        if first {
            active.over = Some(window.into());
        }
        Some(Entered {
            token: active.token,
            first,
        })
    }

    /// The pointer left `window` (also before a drop). Names the drag only
    /// when the window was the one it was over.
    pub fn leave(&self, window: &str) -> Option<Uuid> {
        let mut guard = self.active();
        let active = guard.as_mut().filter(|a| a.outcome == Outcome::Pending)?;
        if active.over.as_deref() != Some(window) {
            return None;
        }
        active.over = None;
        Some(active.token)
    }

    /// A Termru window took the drop. It settles once.
    pub fn drop_on(&self) -> Option<Dropped> {
        let mut guard = self.active();
        let active = guard.as_mut().filter(|a| a.outcome == Outcome::Pending)?;
        active.outcome = Outcome::Dropped;
        active.over = None;
        Some(Dropped {
            token: active.token,
            source: active.source.clone(),
        })
    }

    /// GTK reported a failure of the drag of `source`. It settles once.
    pub fn fail(&self, source: &str) -> Option<Uuid> {
        let mut guard = self.active();
        let active = guard
            .as_mut()
            .filter(|a| a.outcome == Outcome::Pending && a.source == source)?;
        active.outcome = Outcome::Failed;
        active.over = None;
        Some(active.token)
    }

    /// The drag of `source` is over: forgets it.
    pub fn finish(&self, source: &str) -> Option<Finished> {
        let mut guard = self.active();
        if guard.as_ref().is_none_or(|a| a.source != source) {
            return None;
        }
        guard.take().map(|a| Finished {
            token: a.token,
            outcome: a.outcome,
        })
    }

    /// Forgets the drag `token` without telling anybody (the page took it
    /// back). `false` when it was not the active one.
    pub fn abandon(&self, token: Uuid) -> bool {
        let mut guard = self.active();
        if guard.as_ref().is_none_or(|a| a.token != token) {
            return false;
        }
        *guard = None;
        true
    }

    /// The window is gone: its handlers with it, and its drag.
    pub fn window_destroyed(&self, window: &str) {
        self.installed
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(window);
        let mut guard = self.active();
        if guard.as_ref().is_some_and(|a| a.source == window) {
            *guard = None;
        } else if let Some(active) = guard.as_mut()
            && active.over.as_deref() == Some(window)
        {
            active.over = None;
        }
    }

    /// `true` once per window: its handlers are connected exactly once.
    fn install(&self, window: &str) -> bool {
        self.installed
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(window.into())
    }
}

/// Whether the targets of a drag include ours. A drag of files, text or an
/// image does not, and stays with wry and WebKit.
fn offers_dock_target<S: AsRef<str>>(names: impl IntoIterator<Item = S>) -> bool {
    names.into_iter().any(|name| name.as_ref() == DOCK_TARGET)
}

fn carries_dock(context: &gdk::DragContext) -> bool {
    offers_dock_target(context.list_targets().into_iter().map(gdk::Atom::name))
}

/// The name on the drag icon: one line, no control characters, bounded.
fn icon_title(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return "Terminal".into();
    }
    if clean.chars().count() <= ICON_TITLE_CHARS {
        return clean;
    }
    let mut shortened: String = clean.chars().take(ICON_TITLE_CHARS - 1).collect();
    shortened.push('…');
    shortened
}

/// What the main thread holds of the drag in progress: the context of GTK
/// (to tell this drag from a drag of WebKit's own) and its icon.
struct Carried {
    context: gdk::DragContext,
    icon: gtk::Window,
}

thread_local! {
    static CARRIED: RefCell<Option<Carried>> = const { RefCell::new(None) };
}

fn is_carried(context: &gdk::DragContext) -> bool {
    CARRIED.with(|carried| {
        carried
            .try_borrow()
            .is_ok_and(|carried| carried.as_ref().is_some_and(|c| &c.context == context))
    })
}

fn take_carried() -> Option<Carried> {
    CARRIED.with(|carried| carried.try_borrow_mut().ok().and_then(|mut c| c.take()))
}

fn emit<S: Serialize + Clone>(app: &AppHandle, window: &str, event: &str, payload: S) {
    if let Err(error) = app.emit_to(EventTarget::webview_window(window), event, payload) {
        tracing::debug!(target: "termru::dock", window, event, %error, "the event could not be sent");
    }
}

/// Connects the handlers of the system drag to a webview, once.
///
/// Destination: a drag that offers our target is answered here and never
/// reaches wry or WebKit (`true`, and the emission is stopped for the signals
/// that cannot return it); every other drag, a file drop above all, passes.
/// Source: GTK reports how the drag ended.
///
/// A webview's x and y in GTK are logical pixels: with the page at its normal
/// zoom they are CSS pixels, as `clientX` and `clientY` are. They are not the
/// device pixels that file drops report (wry hands those on unscaled), so the
/// page must not divide them by its pixel ratio.
pub fn install<W: IsA<gtk::Widget>>(webview: &W, app: &AppHandle, label: &str) {
    let Some(native) = app.try_state::<NativeDock>() else {
        return;
    };
    if !native.install(label) {
        return;
    }
    // Our target joins the list of the destination, next to the ones of WebKit
    // and wry (files, text, images), which stay.
    let atom = gdk::Atom::intern(DOCK_TARGET);
    if let Some(targets) = webview.drag_dest_get_target_list()
        && targets.find(&atom).is_none()
    {
        targets.add(&atom, TargetFlags::SAME_APP.bits(), DOCK_INFO);
    }

    let handle = app.clone();
    let window = label.to_string();
    webview.connect_drag_motion(move |_, context, x, y, time| {
        on_motion(&handle, &window, context, x, y, time)
    });
    let handle = app.clone();
    let window = label.to_string();
    webview.connect_drag_leave(move |widget, context, _| {
        on_leave(&handle, &window, widget, context);
    });
    let handle = app.clone();
    let window = label.to_string();
    webview.connect_drag_drop(move |_, context, x, y, time| {
        on_drop(&handle, &window, context, x, y, time)
    });
    let handle = app.clone();
    let window = label.to_string();
    webview.connect_drag_failed(move |_, context, result| {
        on_failed(&handle, &window, context, result)
    });
    let handle = app.clone();
    let window = label.to_string();
    webview.connect_drag_end(move |widget, context| on_end(&handle, &window, widget, context));
    tracing::debug!(target: "termru::dock", window = label, "the system drag handlers are connected");
}

fn on_motion(
    app: &AppHandle,
    window: &str,
    context: &gdk::DragContext,
    x: i32,
    y: i32,
    time: u32,
) -> bool {
    if !carries_dock(context) {
        return false;
    }
    let entered = app
        .try_state::<NativeDock>()
        .and_then(|native| native.enter(window));
    let Some(entered) = entered else {
        // Not a drag of this process any more: refuse it, keep it from WebKit.
        context.drag_status(gdk::DragAction::empty(), time);
        return true;
    };
    context.drag_status(gdk::DragAction::MOVE, time);
    if entered.first {
        tracing::debug!(target: "termru::dock", window, x, y, "the system drag is over a window");
    }
    emit(
        app,
        window,
        EVENT_OVER,
        Point {
            token: entered.token,
            x: f64::from(x),
            y: f64::from(y),
        },
    );
    true
}

fn on_leave<W: IsA<gtk::Widget>>(
    app: &AppHandle,
    window: &str,
    widget: &W,
    context: &gdk::DragContext,
) {
    if !carries_dock(context) {
        return;
    }
    // WebKit's own handler of the signal runs after this one: it never saw
    // this drag enter, so it must not see it leave.
    widget.stop_signal_emission_by_name("drag-leave");
    let left = app
        .try_state::<NativeDock>()
        .and_then(|native| native.leave(window));
    if let Some(token) = left {
        tracing::debug!(target: "termru::dock", window, "the system drag left a window");
        emit(app, window, EVENT_LEAVE, Token { token });
    }
}

fn on_drop(
    app: &AppHandle,
    window: &str,
    context: &gdk::DragContext,
    x: i32,
    y: i32,
    time: u32,
) -> bool {
    if !carries_dock(context) {
        return false;
    }
    let dropped = app
        .try_state::<NativeDock>()
        .and_then(|native| native.drop_on());
    let Some(dropped) = dropped else {
        context.drag_finish(false, false, time);
        return true;
    };
    context.drag_finish(true, false, time);
    tracing::debug!(target: "termru::dock", window, x, y, "the system drag was dropped on a window");
    emit(
        app,
        window,
        EVENT_DROP,
        Point {
            token: dropped.token,
            x: f64::from(x),
            y: f64::from(y),
        },
    );
    if dropped.source != window {
        emit(
            app,
            &dropped.source,
            EVENT_DROPPED,
            Token {
                token: dropped.token,
            },
        );
    }
    true
}

fn on_failed(
    app: &AppHandle,
    window: &str,
    context: &gdk::DragContext,
    result: DragResult,
) -> Propagation {
    if !is_carried(context) {
        return Propagation::Proceed;
    }
    tracing::debug!(target: "termru::dock", window, ?result, "the system drag failed");
    // Released over nothing of Termru (the desktop, another application): the
    // terminal gets a window of its own. Escape and every other failure give
    // the terminal back.
    let released = result == DragResult::NoTarget;
    let failed = app
        .try_state::<NativeDock>()
        .and_then(|native| native.fail(window));
    if let Some(token) = failed {
        let event = if released {
            EVENT_RELEASE
        } else {
            EVENT_CANCEL
        };
        emit(app, window, event, Token { token });
    }
    // A release becomes a window: the icon does not fly back to where it began.
    if released || failed.is_none() {
        Propagation::Stop
    } else {
        Propagation::Proceed
    }
}

fn on_end<W: IsA<gtk::Widget>>(
    app: &AppHandle,
    window: &str,
    widget: &W,
    context: &gdk::DragContext,
) {
    if !is_carried(context) {
        return;
    }
    // WebKit's handler of the signal is about the drags WebKit started.
    widget.stop_signal_emission_by_name("drag-end");
    if let Some(carried) = take_carried() {
        // GTK still holds the icon while it finishes the drag: close it after.
        gtk::glib::idle_add_local_once(move || carried.icon.close());
    }
    let Some(finished) = app
        .try_state::<NativeDock>()
        .and_then(|native| native.finish(window))
    else {
        tracing::debug!(target: "termru::dock", window, "the system drag ended");
        return;
    };
    tracing::debug!(target: "termru::dock", window, outcome = ?finished.outcome, "the system drag ended");
    if finished.outcome == Outcome::Pending {
        // Neither a drop nor a failure was reported: give the terminal back.
        emit(
            app,
            window,
            EVENT_CANCEL,
            Token {
                token: finished.token,
            },
        );
    }
}

const ICON_CSS: &str = "
window.termru-dock-icon { background-color: transparent; background-image: none; }
box.termru-dock-chip {
  background-color: #1a1b1f;
  border: 1px solid rgba(203, 182, 140, 0.55);
  border-radius: 8px;
  padding: 6px 12px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
}
box.termru-dock-dot { background-color: #74cfa2; border-radius: 3px; min-width: 6px; min-height: 6px; }
label.termru-dock-name { color: #ecebe7; font-size: 13px; font-weight: 500; }
";

/// The chip of the page, as a window of GTK: the name of the terminal and the
/// green dot of a connected session, on the raised surface with the accent
/// border.
fn drag_icon(title: &str) -> gtk::Window {
    let window = gtk::Window::new(gtk::WindowType::Popup);
    window.set_accept_focus(false);
    if let Some(visual) = gdk::Screen::default().and_then(|screen| screen.rgba_visual()) {
        window.set_visual(Some(&visual));
    }
    window.set_app_paintable(true);

    let chip = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    chip.set_margin_top(ICON_MARGIN);
    chip.set_margin_bottom(ICON_MARGIN);
    chip.set_margin_start(ICON_MARGIN);
    chip.set_margin_end(ICON_MARGIN);
    let dot = gtk::Box::new(gtk::Orientation::Horizontal, 0);
    dot.set_size_request(6, 6);
    dot.set_valign(gtk::Align::Center);
    let name = gtk::Label::new(Some(&icon_title(title)));
    name.set_ellipsize(gtk::pango::EllipsizeMode::End);
    chip.add(&dot);
    chip.add(&name);
    window.add(&chip);

    let provider = gtk::CssProvider::new();
    if let Err(error) = provider.load_from_data(ICON_CSS.as_bytes()) {
        tracing::debug!(target: "termru::dock", %error, "the drag icon is not styled");
    }
    let styled: [(&gtk::Widget, &str); 4] = [
        (window.upcast_ref(), "termru-dock-icon"),
        (chip.upcast_ref(), "termru-dock-chip"),
        (dot.upcast_ref(), "termru-dock-dot"),
        (name.upcast_ref(), "termru-dock-name"),
    ];
    for (widget, class) in styled {
        let style = widget.style_context();
        style.add_class(class);
        style.add_provider(&provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
    }
    // GTK shows the window itself when it takes it as the icon.
    chip.show_all();
    window
}

/// Starts the drag on the main thread, with the button still held.
fn start_drag<W: IsA<gtk::Widget>>(webview: &W, label: &str, title: &str) -> Result<(), String> {
    if webview.display().type_().name() != "GdkWaylandDisplay" {
        return Err("the system drag between windows is only used on Wayland".into());
    }
    let icon = drag_icon(title);
    let targets = TargetList::new(&[TargetEntry::new(
        DOCK_TARGET,
        TargetFlags::SAME_APP,
        DOCK_INFO,
    )]);
    // The icon is set while GTK begins the drag, so no default icon is shown.
    let hook = {
        let icon = icon.clone();
        webview.connect_drag_begin(move |_, context| {
            context.drag_set_icon_widget(&icon, ICON_HOT, ICON_HOT);
        })
    };
    // The drag is started from the main loop, not from an event: the event
    // that triggered it, when GTK is handling one, goes along.
    let event = gtk::current_event();
    let context = webview.drag_begin_with_coordinates(
        &targets,
        gdk::DragAction::MOVE,
        1,
        event.as_ref(),
        -1,
        -1,
    );
    webview.disconnect(hook);
    let Some(context) = context else {
        icon.close();
        tracing::debug!(target: "termru::dock", window = label, "GTK refused to start the system drag");
        return Err("the system did not start the drag".into());
    };
    tracing::debug!(target: "termru::dock", window = label, "the system drag began");
    CARRIED.with(|carried| {
        if let Ok(mut carried) = carried.try_borrow_mut() {
            *carried = Some(Carried { context, icon });
        }
    });
    Ok(())
}

/// Starts the system drag of the offer `token` from `window`.
pub async fn begin(window: WebviewWindow, token: Uuid, title: String) -> Result<(), CommandError> {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let unavailable = || CommandError::new("the terminal move is no longer available");
    let broker = app.try_state::<DockBroker>().ok_or_else(unavailable)?;
    let native = app.try_state::<NativeDock>().ok_or_else(unavailable)?;
    // Only the unclaimed offer of this very window can be dragged.
    if broker.desktop_release_token(&label) != Some(token) {
        return Err(unavailable());
    }
    native.begin(token, &label)?;

    let (send, receive) = tokio::sync::oneshot::channel();
    let started = window.with_webview({
        let label = label.clone();
        move |platform| {
            let _ = send.send(start_drag(&platform.inner(), &label, &title));
        }
    });
    let outcome = match started {
        Ok(()) => match tokio::time::timeout(BEGIN_TIMEOUT, receive).await {
            Ok(Ok(result)) => result.map_err(CommandError::new),
            Ok(Err(_)) => Err(CommandError::new("the system drag was dropped")),
            Err(_) => Err(CommandError::new("the system drag did not start in time")),
        },
        Err(error) => Err(CommandError::new(error.to_string())),
    };
    if outcome.is_err() {
        native.abandon(token);
    }
    outcome
}

/// Ends the system drag `token` from the page: nothing is told back, the page
/// restores itself. It is a no-op when the drag is already over.
pub async fn abort(window: WebviewWindow, token: Uuid) -> Result<(), CommandError> {
    let app = window.app_handle().clone();
    let Some(native) = app.try_state::<NativeDock>() else {
        return Ok(());
    };
    if !native.abandon(token) {
        return Ok(());
    }
    tracing::debug!(target: "termru::dock", window = window.label(), "the page ended the system drag");
    window
        .with_webview(|_| {
            // The state is already cleared: the failure that GTK reports for
            // the cancelled drag, and its end, are not told to the page.
            let context = CARRIED.with(|carried| {
                carried
                    .try_borrow()
                    .ok()
                    .and_then(|carried| carried.as_ref().map(|c| c.context.clone()))
            });
            if let Some(context) = context {
                context.drag_cancel();
            }
        })
        .map_err(|error| CommandError::new(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_drag_exists_at_a_time() {
        let native = NativeDock::default();
        let first = Uuid::new_v4();
        native.begin(first, "main").unwrap();
        assert!(native.begin(Uuid::new_v4(), "session-a").is_err());
        assert!(native.begin(first, "main").is_err());

        assert!(native.finish("main").is_some());
        native.begin(Uuid::new_v4(), "session-a").unwrap();
    }

    #[test]
    fn a_token_or_a_window_that_does_not_own_the_drag_changes_nothing() {
        let native = NativeDock::default();
        let token = Uuid::new_v4();
        assert!(!native.abandon(token));
        assert!(native.finish("main").is_none());

        native.begin(token, "main").unwrap();
        assert!(!native.abandon(Uuid::new_v4()));
        assert!(native.finish("session-a").is_none());
        assert_eq!(native.fail("session-a"), None);
        assert_eq!(native.fail("main"), Some(token));
        // A failure settles once.
        assert_eq!(native.fail("main"), None);
        assert!(native.drop_on().is_none());
        assert!(native.enter("session-a").is_none());
        assert_eq!(
            native.finish("main"),
            Some(Finished {
                token,
                outcome: Outcome::Failed
            })
        );
        assert!(native.finish("main").is_none());
    }

    #[test]
    fn a_drag_whose_end_was_lost_does_not_block_the_next_one() {
        let native = NativeDock::default();
        let now = Instant::now();
        native.begin_at(Uuid::new_v4(), "main", now).unwrap();
        let soon = now + Duration::from_secs(60);
        assert!(native.begin_at(Uuid::new_v4(), "main", soon).is_err());
        let late = now + STALE_AFTER + Duration::from_secs(1);
        let next = Uuid::new_v4();
        native.begin_at(next, "session-a", late).unwrap();
        assert_eq!(native.fail("session-a"), Some(next));
    }

    #[test]
    fn the_page_can_take_its_drag_back_and_a_new_one_begins() {
        let native = NativeDock::default();
        let token = Uuid::new_v4();
        native.begin(token, "main").unwrap();
        assert!(native.abandon(token));
        assert!(native.enter("session-a").is_none());
        assert_eq!(native.fail("main"), None);
        native.begin(Uuid::new_v4(), "main").unwrap();
    }

    #[test]
    fn the_first_motion_over_a_window_is_told_once_and_leaving_names_the_drag() {
        let native = NativeDock::default();
        let token = Uuid::new_v4();
        assert!(native.enter("main").is_none());
        native.begin(token, "main").unwrap();

        assert_eq!(
            native.enter("session-a"),
            Some(Entered { token, first: true })
        );
        assert_eq!(
            native.enter("session-a"),
            Some(Entered {
                token,
                first: false
            })
        );
        assert_eq!(native.leave("main"), None);
        assert_eq!(native.leave("session-a"), Some(token));
        assert_eq!(native.leave("session-a"), None);
        assert_eq!(
            native.enter("session-a"),
            Some(Entered { token, first: true })
        );
        // Moving to another window without a leave reports it as new.
        assert_eq!(native.enter("main"), Some(Entered { token, first: true }));
    }

    #[test]
    fn a_drop_settles_once_and_names_the_source() {
        let native = NativeDock::default();
        let token = Uuid::new_v4();
        native.begin(token, "main").unwrap();
        native.enter("session-a");

        assert_eq!(
            native.drop_on(),
            Some(Dropped {
                token,
                source: "main".into()
            })
        );
        assert!(native.drop_on().is_none());
        // GTK reports the failure of a drop that was taken: nothing to tell.
        assert_eq!(native.fail("main"), None);
        assert_eq!(
            native.finish("main"),
            Some(Finished {
                token,
                outcome: Outcome::Dropped
            })
        );
    }

    #[test]
    fn a_closed_window_takes_its_drag_and_its_handlers_with_it() {
        let native = NativeDock::default();
        assert!(native.install("session-a"));
        assert!(!native.install("session-a"));
        assert!(native.install("main"));

        let token = Uuid::new_v4();
        native.begin(token, "main").unwrap();
        native.enter("session-a");
        native.window_destroyed("session-a");
        // The hovered window is gone: the drag goes on, over nothing.
        assert_eq!(native.enter("main"), Some(Entered { token, first: true }));
        assert!(native.install("session-a"));
        assert!(!native.install("main"));

        native.window_destroyed("main");
        assert!(native.finish("main").is_none());
        assert!(native.install("main"));
        native.begin(Uuid::new_v4(), "session-a").unwrap();
    }

    #[test]
    fn only_a_drag_with_the_dock_target_is_ours() {
        assert!(offers_dock_target([DOCK_TARGET]));
        assert!(offers_dock_target(["text/uri-list", DOCK_TARGET, "TEXT"]));
        assert!(offers_dock_target(vec![String::from(DOCK_TARGET)]));
        assert!(!offers_dock_target(["text/uri-list", "text/plain"]));
        assert!(!offers_dock_target(["application/x-termru-dock-other"]));
        assert!(!offers_dock_target(Vec::<&str>::new()));
    }

    #[test]
    fn the_icon_names_the_terminal_on_one_line() {
        assert_eq!(icon_title("web-1"), "web-1");
        assert_eq!(icon_title("  web \n\t 1  "), "web 1");
        assert_eq!(icon_title(""), "Terminal");
        assert_eq!(icon_title("\u{7}\u{1b}"), "Terminal");
        let long = "x".repeat(100);
        let shortened = icon_title(&long);
        assert_eq!(shortened.chars().count(), ICON_TITLE_CHARS);
        assert!(shortened.ends_with('…'));
        assert_eq!(
            icon_title(&"y".repeat(ICON_TITLE_CHARS)).chars().count(),
            48
        );
    }
}
