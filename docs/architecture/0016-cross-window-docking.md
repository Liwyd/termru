# 0016. Dock live terminal views between windows

* Status: Accepted
* Date: 2026-12-04
* Extends ADR 0006, ADR 0011 and ADR 0014

## Context

Dragging a tab or one of its panes should move the existing terminal to a
pane edge or the tab strip of another Termru window. Releasing the drag
outside Termru can open a new window. Dragging a split pane to the strip in
its own window gives it a tab of its own and keeps its xterm instance.

## Decision

Desktop windows use an expiring, single-use offer tied to the originating
webview. A native drag carries only the opaque offer token. Rust verifies
that the source owns a view of every session named in the branch. The
destination claims the offer, validates the resulting layout and subscribes
to every session channel before acknowledging the move. The session manager
releases the source views on acknowledgment. Cancellation and expiry release
the channel IDs attached by that particular offer. Both paths keep the
underlying session in the same session manager.

The branch carries stable tab and pane IDs, the split directions and ratios,
and the active pane. Within one webview the existing xterm instance carries
its scrollback. A different webview receives the session manager's bounded
replay followed by live output over the same channel.

On Windows, macOS and X11 the existing pointer capture supplies the drag
lifecycle and native window geometry routes its preview and release. Native
file drops keep their existing handlers. Wayland keeps global window and
pointer positions private, so WebKitGTK routes the custom drag between
windows. Its native drag result distinguishes an unhandled release from
Escape. A rejected target in Termru leaves the source layout in place.
When WebKit does not report a drop effect, the source still waits for a
known destination claim to finish.

## Consequences

The main window remains the sole writer of the persisted layout. Secondary
windows accept multiple tabs and splits and live for the app session.
A cross-window move requires an attached ready session in every pane being
moved. The pointer path recognizes window boundaries using Termru's own
windows. An unhandled release over another application can therefore
also open a new Termru window. Narrow workspaces continue to stack panes.
