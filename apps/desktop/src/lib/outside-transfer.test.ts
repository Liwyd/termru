// @vitest-environment jsdom
/**
 * A terminal dragged out of its window: until the system's own cross-window
 * drag is in place, releasing it outside moves it to a window of its own, the
 * same move as Detach.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginOutsideTransfer, canMoveToNewWindow, moveToNewWindow } from './outside-transfer';
import { sessions, type Pane, type Tab } from './stores/sessions.svelte';
import { resetTauriMock } from './test-support/tauri-core-mock';
import type { Host } from './types';

vi.mock('@tauri-apps/api/core', () => import('./test-support/tauri-core-mock'));

function host(name: string): Host {
  const now = new Date().toISOString();
  return {
    id: `host-${name}`,
    name,
    address: `${name}.test`,
    port: 22,
    username: 'deploy',
    auth: { type: 'agent' },
    group_id: null,
    tags: [],
    favorite: false,
    description: null,
    term: 'xterm-256color',
    keepalive_seconds: 0,
    sort_order: 0,
    created_at: now,
    updated_at: now,
    deleted: false,
  };
}

function openTab(name: string, connected = true): { tab: Tab; pane: Pane } {
  const opened = sessions.open(host(name), {});
  const tab = sessions.tabs.find((entry) => entry.id === opened.id) as Tab;
  const pane = sessions.activePaneOf(tab) as Pane;
  if (connected) {
    pane.sessionId = `s-${name}`;
    sessions.applyStatus(pane, { state: 'ready' });
  }
  return { tab, pane };
}

let move: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetTauriMock();
  vi.useFakeTimers();
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.closeRequest = null;
  move = vi.spyOn(sessions, 'moveToNewWindow').mockResolvedValue();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('moving to a new window', () => {
  it('moves a tab as Detach does', async () => {
    const { tab } = openTab('one');
    expect(canMoveToNewWindow({ tabId: tab.id })).toBe(true);
    await moveToNewWindow({ tabId: tab.id });
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it('moves the pane of a tab of one pane as that tab', async () => {
    const { tab, pane } = openTab('one');
    await moveToNewWindow({ tabId: tab.id, paneId: pane.id });
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
    expect(sessions.tabs).toHaveLength(1);
  });

  it('gives a pane of a split a tab of its own first, and moves that tab', async () => {
    const { tab, pane } = openTab('one');
    const second = sessions.splitActive('columns')!;
    second.sessionId = 's-second';
    sessions.applyStatus(second, { state: 'ready' });
    await moveToNewWindow({ tabId: tab.id, paneId: second.id });
    const own = sessions.tabOfPane(second.id)!;
    expect(own).not.toBe(tab);
    expect(own.panes.map((entry) => entry.id)).toEqual([second.id]);
    expect(tab.panes.map((entry) => entry.id)).toEqual([pane.id]);
    expect(move).toHaveBeenCalledExactlyOnceWith(own);
  });

  it('does nothing for a pane that has no connected session: no tab is made either', async () => {
    const { tab } = openTab('one');
    const second = sessions.splitActive('columns')!;
    expect(canMoveToNewWindow({ tabId: tab.id, paneId: second.id })).toBe(false);
    await moveToNewWindow({ tabId: tab.id, paneId: second.id });
    expect(move).not.toHaveBeenCalled();
    expect(sessions.tabs).toHaveLength(1);
    expect(tab.panes).toHaveLength(2);
  });

  it('does nothing for a tab without a connected session, or one that is gone', async () => {
    const { tab } = openTab('one', false);
    expect(canMoveToNewWindow({ tabId: tab.id })).toBe(false);
    await moveToNewWindow({ tabId: tab.id });
    await moveToNewWindow({ tabId: 'gone' });
    expect(move).not.toHaveBeenCalled();
  });
});

describe('the transfer of a drag that left the window', () => {
  it('moves the terminal when it is released outside', async () => {
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id });
    expect(move).not.toHaveBeenCalled();
    await transfer.release();
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it('moves nothing when the pointer comes back', () => {
    const { tab } = openTab('one');
    beginOutsideTransfer({ tabId: tab.id }).cancel();
    expect(move).not.toHaveBeenCalled();
  });
});
