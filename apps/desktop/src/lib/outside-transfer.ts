/**
 * What happens to a terminal that is dragged out of its window.
 *
 * `SessionDock` calls `beginOutsideTransfer` when the pointer of a drag leaves
 * the window on a platform whose cross-window drag is the system's own (the
 * `native` transport: GTK on Wayland), and `cancel` if the pointer comes back
 * or the drag ends inside. A release outside calls `release`. This module is
 * the seam of that drag, and the whole of its source side (ADR 0020):
 *
 * - the terminal is offered under a token, and the host starts a system drag
 *   (GTK) with the button still held. From then on the page gets no pointer
 *   events: the host reports how the drag ends, and `settle` carries it out.
 * - released over nothing of Termru: the terminal moves to a window of its
 *   own (the desktop route of the broker, as the pointer transport does);
 * - cancelled: the terminal stays where it was;
 * - dropped on another Termru window: that window claims the terminal, and
 *   the source waits for it to be committed;
 * - dropped on this window: `dropHere` gives the terminal back for a local
 *   move.
 *
 * When the host refuses to start the drag, a release outside tears the
 * terminal off into a window of its own, the same move as Detach.
 */
import { notify } from './notify.svelte';
import { errorMessage } from './stores/hosts.svelte';
import { sessions, type DockSource, type Pane } from './stores/sessions.svelte';
import {
  abortNativeDock,
  beginNativeDock,
  cancelDock,
  offerDock,
  routeDock,
  waitForDock,
} from './window-docking';

/** How the host reports the end of a system drag. */
export type NativeOutcome = 'release' | 'cancel' | 'dropped';

export interface OutsideHooks {
  /** The name on the drag icon. */
  title: string;
  /** The system drag has the terminal: the page no longer gets the pointer. */
  started(): void;
  /** The system drag is over (released, cancelled or dropped elsewhere): the page forgets its drag. */
  ended(): void;
}

export interface OutsideTransfer {
  /** The token of the move; `null` when there is nothing to move across windows. */
  readonly token: string | null;
  /** The system drag is being started or is going on: the page must not end the drag itself. */
  readonly active: boolean;
  /** The system drag is going on: the pointer events are gone. */
  readonly native: boolean;
  /** The pointer was released outside the window: the move happens. */
  release(): Promise<void>;
  /** The pointer came back or the drag was cancelled: nothing moves. */
  cancel(): void;
  /** The host reported how the system drag ended. */
  settle(outcome: NativeOutcome): Promise<void>;
  /** The system drag was dropped on this window: `true` once the terminal is free for a local move. */
  dropHere(): Promise<boolean>;
}

type Phase = 'starting' | 'native' | 'fallback' | 'ended';

export function beginOutsideTransfer(source: DockSource, hooks: OutsideHooks): OutsideTransfer {
  const held = sessions.holdWindowDock(source);
  const token = held ? crypto.randomUUID() : null;
  let phase: Phase = 'starting';
  // Asked to end while the host was still starting the drag.
  let cancelled = false;

  /** The terminal stays where it was: the offer is cancelled and the source is free again. */
  function giveBack(): void {
    if (token) void cancelDock(token).catch(() => {});
    held?.finish(false);
  }

  function abortHost(): void {
    if (token) void abortNativeDock(token).catch(() => {});
  }

  async function start(): Promise<void> {
    if (!held || !token) {
      phase = 'fallback';
      return;
    }
    try {
      await offerDock(token, held.branch);
      await beginNativeDock(token, hooks.title);
    } catch {
      // The host did not start the drag: a release outside tears off instead.
      phase = cancelled ? 'ended' : 'fallback';
      giveBack();
      return;
    }
    if (cancelled) {
      // The pointer came back (or the drag ended) before the drag began.
      phase = 'ended';
      abortHost();
      giveBack();
      return;
    }
    phase = 'native';
    hooks.started();
  }

  const started = start();

  return {
    token,
    get active() {
      return phase === 'starting' || phase === 'native';
    },
    get native() {
      return phase === 'native';
    },

    async release() {
      await started;
      if (phase === 'ended') return;
      if (phase === 'native') {
        // The drag began after the button was let go: it has no pointer to
        // follow. Take it back; the terminal goes to a window of its own.
        abortHost();
        giveBack();
      }
      phase = 'ended';
      await moveToNewWindow(source);
    },

    cancel() {
      if (phase === 'starting') {
        cancelled = true;
        return;
      }
      if (phase !== 'native') return;
      phase = 'ended';
      abortHost();
      giveBack();
    },

    async settle(outcome) {
      await started;
      if (phase !== 'native' || !held || !token) return;
      phase = 'ended';
      hooks.ended();
      if (outcome === 'cancel') {
        giveBack();
        return;
      }
      let committed = false;
      try {
        if (outcome === 'release') {
          if (await routeDock('desktop', token)) committed = await waitForDock(token);
          else await cancelDock(token);
        } else {
          committed = await waitForDock(token);
        }
      } catch (error) {
        committed = (await cancelDock(token).catch(() => 'cancelled')) === 'committed';
        if (!committed)
          notify({ key: 'session.move-failed', values: { detail: errorMessage(error) } });
      } finally {
        held.finish(committed);
      }
    },

    async dropHere() {
      await started;
      if (phase !== 'native') return false;
      phase = 'ended';
      giveBack();
      return true;
    },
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
