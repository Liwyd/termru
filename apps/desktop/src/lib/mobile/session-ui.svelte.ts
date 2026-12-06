import { SvelteMap } from 'svelte/reactivity';
import { enterOverlay, overlaysSettled, type OverlayEntry } from '../overlay-history';
import type { Tab } from '../stores/sessions.svelte';
import type { Pane } from '../stores/sessions.svelte';

/**
 * Where the user is inside the Sessions part of the Android shell.
 *
 * The Sessions page is a list of cards. A tap on a card (or a new session)
 * opens the session screen over it ("focus mode": the terminal, no bottom
 * navigation); the Files of that session open over the terminal. Each of the
 * two layers owns one history step (`overlay-history`), so the system Back
 * gesture peels them off one at a time: Files, then the terminal, then the
 * list is what is left. Sheets (actions, switcher, new session) are sheets:
 * they own their own step as every `BottomSheet` does.
 */
class SessionUi {
  /** The session screen is open over the list. */
  open = $state(false);
  /** The pane whose Files page is open over the terminal. */
  filesPaneId = $state<string | null>(null);
  /** The panes that showed Files at least once: they stay mounted (a transfer lives in them). */
  filesMounted = $state<Record<string, true>>({});
  /** The tab whose actions sheet is open. */
  actionsTab = $state.raw<Tab | null>(null);
  /** The switcher between sessions and panes is open. */
  switcher = $state(false);
  /** The "new session" sheet is open. */
  creating = $state(false);
  /** When each session went down (ms), for the "Disconnected · 09:38" line. */
  readonly ended = new SvelteMap<string, number>();

  #screen: OverlayEntry | null = null;
  #files: OverlayEntry | null = null;

  /** Opens the session screen (a no-op when it is open). */
  enter(): void {
    if (this.open) return;
    this.open = true;
    this.#screen = enterOverlay(() => {
      // The system Back already removed the step.
      this.#screen = null;
      this.open = false;
    });
  }

  /** Closes the session screen, and the Files over it. */
  leave(): void {
    if (!this.open) {
      this.hideFiles();
      return;
    }
    this.open = false;
    const screen = this.#screen;
    this.#screen = null;
    const files = this.#files;
    this.#files = null;
    this.filesPaneId = null;
    if (!files) {
      screen?.release();
      return;
    }
    // A history step can only be removed from the top: the Files' goes first,
    // and the screen's follows once that step is gone.
    files.release();
    void overlaysSettled().then(() => screen?.release());
  }

  /** Shows the Files of a pane over the terminal. */
  showFiles(paneId: string): void {
    this.enter();
    this.filesMounted[paneId] = true;
    if (this.filesPaneId === paneId) return;
    this.filesPaneId = paneId;
    if (!this.#files) {
      this.#files = enterOverlay(() => {
        this.#files = null;
        this.filesPaneId = null;
      });
    }
  }

  /** Back from the Files to the terminal. */
  hideFiles(): void {
    this.filesPaneId = null;
    const entry = this.#files;
    this.#files = null;
    entry?.release();
  }

  /** A pane that is gone takes its Files with it. */
  forgetFiles(paneId: string): void {
    if (this.filesPaneId === paneId) this.hideFiles();
    delete this.filesMounted[paneId];
  }

  /** The shell of a session that went down is told when (the store does not keep it). */
  trackEnded(panes: readonly Pane[]): void {
    const seen = new Set<string>();
    for (const pane of panes) {
      seen.add(pane.id);
      const down =
        (pane.status.state === 'closed' && !pane.restored && !pane.awaitingReconnect) ||
        pane.status.state === 'failed';
      if (down) {
        if (!this.ended.has(pane.id)) this.ended.set(pane.id, Date.now());
      } else if (this.ended.has(pane.id)) {
        this.ended.delete(pane.id);
      }
    }
    for (const id of [...this.ended.keys()]) if (!seen.has(id)) this.ended.delete(id);
  }

  /** Back to the start (tests, and a route change that leaves the screen behind). */
  reset(): void {
    this.leave();
    this.actionsTab = null;
    this.switcher = false;
    this.creating = false;
    this.filesMounted = {};
    this.ended.clear();
  }
}

export const sessionUi = new SessionUi();
