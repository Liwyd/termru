/**
 * The keyboard and menu side of moving a tab or a pane: the entries of the
 * Move menu and the destinations of the Move… dialog. Dragging is
 * `SessionDock.svelte`; both end in the same store calls.
 */
import { collectPanes } from './pane-tree';
import type { MenuEntry } from './menu';
import { canMoveToNewWindow, moveToNewWindow } from './outside-transfer';
import { dockUi } from './stores/dock-ui.svelte';
import { sessions, type DockSource } from './stores/sessions.svelte';

export interface DockTarget {
  id: string;
  label: string;
}

/** The panes the source can be moved next to, named by tab and position. */
export function dockTargets(source: DockSource): DockTarget[] {
  return sessions.tabs.flatMap((tab) =>
    collectPanes(tab.root).flatMap((id, index) => {
      const pane = tab.panes.find((entry) => entry.id === id);
      return pane && sessions.canDock(source, id)
        ? [{ id, label: `${tab.title} · ${index + 1}. ${pane.title}` }]
        : [];
    }),
  );
}

/** Move…, Move to new tab (a pane of a split) and Move to new window. */
export function moveEntries(source: DockSource): MenuEntry[] {
  const canTab = sessions.canExtractPane(source);
  const entries: MenuEntry[] = [
    {
      id: 'move',
      label: 'Move…',
      disabled: !canTab && dockTargets(source).length === 0,
      reason: 'There is no other pane to move it next to',
    },
  ];
  if (canTab) entries.push({ id: 'new-tab', label: 'Move to new tab' });
  entries.push({
    id: 'new-window',
    label: 'Move to new window',
    disabled: !canMoveToNewWindow(source),
    reason: 'Moving to a window needs a connected session',
  });
  return entries;
}

/** What a pane header moves: the pane of a split, or the tab of a pane that stands alone. */
export function paneSource(paneId: string): DockSource | null {
  const tab = sessions.tabOfPane(paneId);
  if (!tab) return null;
  return tab.panes.length > 1 ? { tabId: tab.id, paneId } : { tabId: tab.id };
}

/**
 * Opens the Move menu from a `contextmenu` event: a right click, the Menu key
 * and Shift+F10 all end up here. The browser's own menu has nothing for a tab.
 */
export function openMoveMenu(
  source: DockSource | null,
  event: MouseEvent,
  anchor: HTMLElement,
): void {
  if (!source) return;
  event.preventDefault();
  const box = anchor.getBoundingClientRect();
  const fromKeyboard = event.clientX === 0 && event.clientY === 0;
  dockUi.openMenu({
    source,
    x: fromKeyboard ? box.left + 24 : event.clientX,
    y: fromKeyboard ? box.bottom : event.clientY,
    animate: event.button === 2,
  });
}

export function runMove(id: string, source: DockSource): void {
  if (id === 'move') dockUi.choose(source);
  else if (id === 'new-tab') moveToNewTab(source);
  else if (id === 'new-window') void moveToNewWindow(source);
}

/** Gives a pane of a split a tab of its own. */
export function moveToNewTab(source: DockSource): boolean {
  if (!sessions.extractPane(source)) return false;
  dockUi.status = 'Pane moved to a new tab';
  return true;
}
