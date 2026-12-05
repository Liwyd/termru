/**
 * What happens to a terminal that is dragged out of its window.
 *
 * `SessionDock` calls `beginOutsideTransfer` when the pointer of a drag leaves
 * the window on a platform whose cross-window drag is the system's own (the
 * `native` transport: GTK on Wayland), and `cancel` if the pointer comes back
 * or the drag ends inside. A release outside calls `release`. This module is
 * the seam of that drag: today a release outside tears the terminal off into a
 * window of its own, the same move as Detach, and nothing else of the in-window
 * drag knows how that happens.
 */
import { sessions, type DockSource, type Pane } from './stores/sessions.svelte';

export interface OutsideTransfer {
  /** The pointer was released outside the window: the move happens. */
  release(): Promise<void>;
  /** The pointer came back or the drag was cancelled: nothing moves. */
  cancel(): void;
}

export function beginOutsideTransfer(source: DockSource): OutsideTransfer {
  return {
    release: () => moveToNewWindow(source),
    cancel: () => {},
  };
}

const connected = (pane: Pick<Pane, 'sessionId' | 'status'>): boolean =>
  pane.sessionId !== null && pane.status.state === 'ready';

/** A pane of a tab of one pane is that tab: it moves as a whole. */
function standsAlone(source: DockSource): boolean {
  const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
  return !source.paneId || (!!tab && tab.panes.length === 1);
}

/** Whether Move to new window has something to move (a connected session). */
export function canMoveToNewWindow(source: DockSource): boolean {
  const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
  if (!tab) return false;
  if (standsAlone(source)) return tab.panes.some(connected);
  const pane = tab.panes.find((entry) => entry.id === source.paneId);
  return !!pane && connected(pane) && sessions.canExtractPane(source);
}

/**
 * Moves the tab, or the pane (given a tab of its own first), to a new window,
 * the way Detach does. Nothing changes when there is no connected session.
 */
export async function moveToNewWindow(source: DockSource): Promise<void> {
  if (!canMoveToNewWindow(source)) return;
  const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
  if (!tab) return;
  if (standsAlone(source)) {
    await sessions.moveToNewWindow(tab);
    return;
  }
  if (!sessions.extractPane(source)) return;
  const own = sessions.tabOfPane(source.paneId ?? '');
  if (own) await sessions.moveToNewWindow(own);
}
