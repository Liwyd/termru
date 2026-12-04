# ADR 0014 — Session docking relocates panes within a window

* Status: Accepted
* Date: 2026-12-03
* Source: `SessionDock.svelte`, `sessions.svelte.ts`, `pane-tree.ts`

## Context

One window can present several tabs, each with a binary split tree. A user
should be able to move one terminal or an entire tab into a split beside
another pane while preserving its session, scrollback and nested splits.
Moving sessions to another OS window uses the attach protocol described in
ADR 0006 and ADR 0012.

## Decision

The Sessions store computes the destination tree and any resulting source
tree before publishing the tab list. It moves the existing pane objects and
their IDs, removes an emptied tab, selects the moved pane and schedules one
layout save. A whole tab moves as a branch and retains its nested splits and
ratios. The terminal registry keeps the terminal and the live session
channel for each pane during the move. Stale targets, moves that would
exceed layout bounds, and moves during an in-flight close or detach leave
the layout alone.

Pointer Events capture mouse or touch input for preview and commit. The
pointer moves a label and shows the half of the destination pane that the
source would occupy. Target lookup runs on animation frames while dragging.
The split tree changes only on commit. Preview and landing feedback use
transform and opacity with the shared motion token, which resolves to zero
duration when reduced motion is enabled. Dock dialogs give keyboard users
the same destination and edge selection.

The layout document keeps its existing version. The main window writes
a stable UUID matching the Rust IPC type and restores the saved active tab
when it still exists.

## Consequences

* Docking moves a pane or tab to another pane in the same window. Detach
  remains the command for moving a session across OS windows.
* A preview leaves xterm and remote PTY sizes alone. The committed split
  goes through the existing pane sizing path.
* At the stacked breakpoint the available directions are above and below.
  The restored layout still obeys the store's pane and depth limits.
