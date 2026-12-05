import type { DockSource } from './sessions.svelte';

/** The menu of Move actions of a tab, a pane header or the More menu. */
export interface MoveMenuState {
  source: DockSource;
  /** Where the pointer was (or the anchor of the control, for the keyboard). */
  x: number;
  y: number;
  /** True when a pointer opened it (the menu may animate; a key never does). */
  animate: boolean;
}

/**
 * The transient state around moving tabs and panes: what is being dragged (the
 * tab and the pane dim while it is), the open Move menu, the keyboard dialog
 * of Move… and the sentence a screen reader hears after a move. The layout
 * itself lives in the sessions store.
 */
class DockUi {
  /** What is being dragged, from the moment the pointer passed the threshold. */
  dragging = $state.raw<DockSource | null>(null);
  /** The open Move menu, or null. */
  menu = $state.raw<MoveMenuState | null>(null);
  /** What the open Move… dialog moves, or null. */
  choosing = $state.raw<DockSource | null>(null);
  /** What a move did, for the live region. */
  status = $state('');

  openMenu(menu: MoveMenuState): void {
    this.menu = menu;
  }

  closeMenu(): void {
    this.menu = null;
  }

  /** Opens the Move… dialog for the source. */
  choose(source: DockSource): void {
    this.status = '';
    this.choosing = source;
  }

  /** The page is going away: nothing transient may be waiting when it comes back. */
  reset(): void {
    this.dragging = null;
    this.menu = null;
    this.choosing = null;
    this.status = '';
  }
}

export const dockUi = new DockUi();
