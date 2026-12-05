# 0019. Pointer docking: one in-window drag for every platform

* Status: Accepted
* Date: 2026-12-05
* Supersedes the in-window parts of ADR 0014 (the dock button as the handle of
  a drag) and of ADR 0016 (the WebKitGTK native drag inside one window)
* Extends ADR 0014 and ADR 0016

## Context

On Wayland the cross-window transport of ADR 0016 is the native drag of
WebKitGTK. The in-window drag depended on it too: the pressed button was made
`draggable` and every dock, reorder and extract waited for HTML5 drag events
with a custom MIME type. WebKitGTK on GNOME's Wayland does not deliver them, so
none of it worked there. A tab could only be reordered, docking needed a
separate dock button that was hidden for a single tab or a single pane, and
the drop zones were bands of 28 % at the edges of a pane.

## Decision

A drag inside a window is always made of pointer events with pointer capture,
whatever the platform. `SessionDock.svelte` owns it; there is no `draggable`,
no `dragstart`, `dragover`, `drop` or `dragend` and no drag image.

* The handles are the whole tab (not its close button or its name field) and
  the header of a pane (not its buttons). A press that moves 5 px picks the
  tab or pane up; a press that does not is a click or a double click. A tab is
  always a handle, with one tab and one pane too. The page captures the
  pointer on the first move; Escape, a window blur and a lost capture cancel.
* A pane under the pointer offers the half beside its nearest edge, anywhere
  in the pane (the diagonals divide it, there is no dead centre). A stacked
  workspace offers above and below only. The tab strip offers a marker between
  two tabs: a tab reorders there, a pane of a split becomes a tab of its own
  at that place. Holding the pointer 400 ms over another tab opens it, and
  cancelling brings the first tab back.
* One preview element is placed with a transform and sized with width and
  height, so it glides between zones, fades in on the first and out on the
  last. A chip with the name and state follows the pointer; the source dims;
  tabs that change place slide (Web Animations, `--motion-dock`). The
  durations are the motion tokens, which are zero when motion is reduced.
* The keyboard has the same moves. **Move…** (the dialog of ADR 0014),
  **Move to new tab** and **Move to new window** are in the Move menu of a
  tab and of a pane header (right click, the Menu key, Shift+F10) and in the
  More menu of the toolbar.
* The store calls do not change: `dock`, `extractPane`, `reorder`,
  `holdWindowDock`, `receiveWindowDock`. The pointer transport of ADR 0016
  (X11, Windows) is unchanged. The frontend no longer starts or answers a
  native drag.
* When the pointer of a drag leaves a window whose transport is `native`,
  `SessionDock` calls `beginOutsideTransfer` of `outside-transfer.ts` and
  `cancel` on the result if the pointer returns or the drag ends inside; a
  release outside calls `release`. For now it tears the terminal off into a
  window of its own, as Detach does. This is the seam for the system's own
  cross-window drag.

## Consequences

Moving tabs and panes inside a window behaves the same on Wayland, X11,
Windows and macOS, and is covered by component tests and by a drag in a real
browser (`scripts/dock-e2e.mjs`). Dropping a terminal on another Termru window
on Wayland waits for the native drag to be driven from the host; until then
leaving the window opens a window of its own. A touch drag starts from a
vertical move on a tab (a horizontal swipe still scrolls the strip) and from
any move on a pane header.
