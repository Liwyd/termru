# 0020. Wayland: the cross-window drag is a GTK drag driven from Rust

* Status: Accepted
* Date: 2026-12-05
* Supersedes the Wayland cross-window transport of ADR 0016 (the HTML5 drag of
  WebKitGTK) and completes the `beginOutsideTransfer` seam of ADR 0019
* Extends ADR 0016 and ADR 0019

## Context

Dragging a terminal from one Termru window onto another has to know which
window is under the pointer. On X11, Windows and macOS the cursor position
answers that (ADR 0016: `window_dock_route`). Wayland keeps the position of the
pointer and of the windows private; the only place the compositor says where a
drag is, is its own drag and drop protocol. ADR 0016 used the HTML5 drag of
WebKitGTK with a custom type for it, and on GNOME that drag never reached a
destination reliably. ADR 0019 moved the in-window drag to pointer events and
left a seam, `beginOutsideTransfer`, for what happens once the pointer leaves
the window: for now it tore the terminal off into a window of its own.

All windows of Termru live in one process, so the drag can be made between
their webviews with GTK itself, below WebKit.

## Decision

On the `native` transport (`window_dock_transport` answers it on a Wayland
display) the drag that leaves a window becomes a GTK drag, started from Rust,
and the pages only follow it.

**Start.** When the pointer of an in-window drag is outside the window (the
button is still held, so the implicit grab and its serial are valid),
`outside-transfer.ts` holds the move (`holdWindowDock`), makes a token, offers
it (`window_dock_offer`) and calls `window_dock_native_begin(token, title)`.
Rust checks that the token is the unclaimed offer of the calling window, records
the one active native drag in `NativeDock` (managed state, one at a time) and,
on the GTK main thread, calls `drag_begin_with_coordinates` on the source
webview with the target `application/x-termru-dock` (`SAME_APP`), the action
`MOVE`, button 1 and the current event, when GTK is handling one (there is none
in the main loop: GTK then uses the pointer of the seat). The drag icon is a
small popup window with the chip of the page (title, green dot, raised surface,
accent border, shadow), styled with a `CssProvider`, set while GTK begins the
drag so no default icon is shown. If GTK returns no context, the command fails
and the page falls back to the old behaviour: a release outside tears the
terminal off. The page lets go of the pointer, takes its own chip off the page,
and from then on ignores `pointercancel`, `lostpointercapture` and `blur`:
handing the pointer to the system produces all three.

**Destination.** `window_dock_transport` connects, once per webview (the
`NativeDock` remembers the windows), `drag-motion`, `drag-leave`, `drag-drop`,
and for the source `drag-failed` and `drag-end`. A handler acts only when the
drag offers our target (`ctx.list_targets()`, tested by a pure function) or,
for the source signals, when the context is the one this process started.
Every other drag, a file drop above all, goes on to wry and WebKit unchanged;
our target is added to the destination's target list next to theirs. For a
drag of ours:

| GTK signal | Rust | Page of the window under the drag |
| --- | --- | --- |
| `drag-motion` | `drag_status(MOVE)`, returns `true` (WebKit and wry do not see it) | `window-dock-native-over { token, x, y }` shows the preview |
| `drag-leave` | stops the emission for WebKit | `window-dock-native-leave { token }` clears it |
| `drag-drop` | `drag_finish(true)`, records the drop, returns `true` | `window-dock-native-drop { token, x, y }` receives the terminal |

`x` and `y` are GTK widget coordinates: logical pixels, which are CSS pixels
at the normal page zoom (Termru never zooms the page). They are used as they
are, and must not be divided by the device pixel ratio the way the positions of
file drops are (wry hands those on unscaled, see the TODO about WebKitGTK
position scaling).

The page of a destination shows the same one gliding preview as inside a
window, computed from `x` and `y` by `dropAt(x, y, null)`, and on a drop calls
`acceptRemote`: the existing broker protocol (`claim`, `attach`, `commit`)
moves the session views. A drop where no zone exists is turned away
(`rejectDock`) and the terminal stays. A window that is not on the sessions
page turns every drop away as well (`App.svelte`).

**Source.** How the drag ended is reported to the window it began in:

* `drag-failed` with `NoTarget` (released over the desktop, or over an
  application that is not Termru): `window-dock-native-release`. The page
  routes `desktop` (the broker creates a window that claims the token) and waits
  for the result. The icon does not fly back.
* `drag-failed` with anything else, above all `UserCancelled` (Escape), or a
  `drag-end` with no outcome: `window-dock-native-cancel`; the offer is cancelled
  and the terminal stays.
* A drop on another Termru window: `window-dock-native-dropped`. The source
  waits with `waitForDock(token)` while the destination claims, attaches and
  commits, then lets its views go (`move.finish(committed)`).
* A drop on the window the drag began in: the page receives
  `window-dock-native-drop` with its own token, cancels the offer, frees the
  terminal and does a local move at those coordinates (`commitLocal`, zones as
  in the window), or nothing where there is no zone. While the drag is over its
  own window the preview comes from `window-dock-native-over` with the zones of
  an in-window drag.

`window_dock_native_abort(token)` ends the drag from the page (the pointer
returned before the drag began, the page is torn down, a press shows that the
page has the pointer again): Rust forgets the drag first, so the failure GTK
reports for it is not told to the page, then calls `drag_cancel`. The record of
the drag is cleared on every path: drop, failure, end, abort, and the
destruction of its window; the expiry of the broker's offer is the backstop.

**Other platforms.** The code is `cfg(target_os = "linux")`; on X11 the
transport is `pointer` and none of this runs. `window_dock_native_begin` exists
on every desktop platform and answers an error where the drag is not used.

## Diagnostics

Every step logs at debug level with the target `termru::dock`: the handlers
connected, the begin (ok or refused by GTK), the first motion over each window,
leave, drop, failure with its `DragResult`, and the end with its outcome. The
default filter of the app is `info,termru=debug`, which includes the target, and
the lines go to stderr and to `~/.local/share/com.liwyd.termru/logs/termru.log`
(`logs/termru.log` of the data directory). With `RUST_LOG` set the default
filter is replaced, so use `RUST_LOG=info,termru::dock=debug termru`.

## Consequences

Dragging a terminal over another Termru window shows its landing zones live,
with the same preview as inside a window; a release on it docks the terminal
there, and a release over nothing makes a window of its own. The two windows
share one process, so the token never leaves it.

What the design leans on, and what could not be verified without a Wayland
session and a pointer: that the compositor accepts the drag from the main loop
with the held button's serial; that it reports a release over nothing as
`NoTarget` and Escape as `UserCancelled`; that WebKit tolerates a `drag-end` and
`drag-leave` that are stopped before its own handlers; the look of the icon.
The log above says which step failed if one does. A drag that is cancelled
while its window is destroyed clears its record, but GTK finishes its own side.
