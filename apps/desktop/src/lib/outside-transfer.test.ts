// @vitest-environment jsdom
/**
 * A terminal dragged out of its window (the native transport, ADR 0020): the
 * move is offered and the host starts a system drag; its end is carried out
 * here. Without a system drag, releasing outside moves the terminal to a window
 * of its own, the same move as Detach.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginOutsideTransfer as begin,
  canMoveToNewWindow,
  moveToNewWindow,
  type OutsideTransfer,
} from './outside-transfer';
import { sessions, type Pane, type Tab } from './stores/sessions.svelte';
import { answers, calls, callsOf, failures, resetTauriMock } from './test-support/tauri-core-mock';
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
const transfers: OutsideTransfer[] = [];

function beginOutsideTransfer(...args: Parameters<typeof begin>): OutsideTransfer {
  const transfer = begin(...args);
  transfers.push(transfer);
  return transfer;
}

beforeEach(() => {
  resetTauriMock();
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.closeRequest = null;
  move = vi.spyOn(sessions, 'moveToNewWindow').mockResolvedValue();
});

afterEach(async () => {
  // A transfer that a test leaves going holds its terminal: let every one go.
  for (const transfer of transfers) transfer.cancel();
  transfers.length = 0;
  await new Promise((resolve) => setTimeout(resolve, 0));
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

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function hooks() {
  return { title: 'one', started: vi.fn<() => void>(), ended: vi.fn<() => void>() };
}

/** What the source window can do with its tab: only a free source can start a move. */
const locked = (tabId: string) => !sessions.canMoveAcrossWindows({ tabId });

describe('the system drag of a terminal that left the window', () => {
  it('offers the move, then asks the host to begin the drag with the title', async () => {
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    expect(transfer.token).toMatch(TOKEN);
    expect(transfer.active).toBe(true);
    expect(transfer.native).toBe(false);
    // The terminal is held at once: nothing else can move it.
    expect(locked(tab.id)).toBe(true);
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    expect(calls.map((call) => call.cmd)).toEqual([
      'window_dock_offer',
      'window_dock_native_begin',
    ]);
    const [offer] = callsOf('window_dock_offer');
    expect(offer.args).toMatchObject({
      token: transfer.token,
      branch: { panes: [{ session_id: 's-one' }] },
    });
    expect(callsOf('window_dock_native_begin')[0].args).toEqual({
      token: transfer.token,
      title: 'one',
    });
    expect(move).not.toHaveBeenCalled();
  });

  it('tells the page once the drag has begun', async () => {
    const { tab } = openTab('one');
    const page = hooks();
    beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(page.started).toHaveBeenCalledTimes(1));
    expect(page.ended).not.toHaveBeenCalled();
  });

  it('does not tell the page of a drag that was refused', async () => {
    const { tab } = openTab('one');
    failures.set('window_dock_native_begin', 'the system did not start the drag');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(transfer.active).toBe(false));
    expect(page.started).not.toHaveBeenCalled();
    expect(page.ended).not.toHaveBeenCalled();
  });

  it('falls back to a window of its own when the host refuses, and frees the terminal', async () => {
    const { tab } = openTab('one');
    failures.set('window_dock_native_begin', 'the system did not start the drag');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(transfer.active).toBe(false));
    expect(transfer.native).toBe(false);
    // The offer is cancelled and the terminal is free again.
    expect(callsOf('window_dock_cancel')[0].args).toEqual({ token: transfer.token });
    expect(locked(tab.id)).toBe(false);

    await transfer.release();
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it('falls back when the offer itself is refused', async () => {
    const { tab } = openTab('one');
    failures.set('window_dock_offer', 'this window already has a terminal move in progress');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await transfer.release();
    expect(callsOf('window_dock_native_begin')).toHaveLength(0);
    expect(locked(tab.id)).toBe(false);
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it('does not offer what cannot cross windows: a release tears off, and there is nothing to tear off', async () => {
    const { tab } = openTab('one', false);
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    expect(transfer.token).toBeNull();
    await transfer.release();
    expect(calls).toHaveLength(0);
    expect(move).not.toHaveBeenCalled();
  });

  it('opens a window for the terminal when the host reports a release over nothing', async () => {
    answers.set('window_dock_route', true);
    answers.set('window_dock_result', 'committed');
    const { tab } = openTab('one');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(transfer.native).toBe(true));

    await transfer.settle('release');
    expect(page.ended).toHaveBeenCalledTimes(1);
    expect(callsOf('window_dock_route')[0].args).toMatchObject({
      action: 'desktop',
      token: transfer.token,
    });
    expect(callsOf('window_dock_result')).toHaveLength(1);
    // The new window took the terminal: the source let it go.
    expect(sessions.tabs.some((entry) => entry.id === tab.id)).toBe(false);
    expect(transfer.active).toBe(false);
    // The system reports once.
    await transfer.settle('release');
    expect(callsOf('window_dock_route')).toHaveLength(1);
  });

  it('keeps the terminal when the new window cannot be opened', async () => {
    failures.set('window_dock_route', 'too many Termru windows are open');
    answers.set('window_dock_cancel', 'cancelled');
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    await transfer.settle('release');
    expect(sessions.tabs.some((entry) => entry.id === tab.id)).toBe(true);
    expect(locked(tab.id)).toBe(false);
    expect(callsOf('window_dock_cancel')).toHaveLength(1);
  });

  it('gives the terminal back when the host reports a cancel', async () => {
    const { tab } = openTab('one');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    await transfer.settle('cancel');
    expect(page.ended).toHaveBeenCalledTimes(1);
    expect(callsOf('window_dock_cancel')[0].args).toEqual({ token: transfer.token });
    expect(callsOf('window_dock_route')).toHaveLength(0);
    expect(sessions.tabs).toContain(tab);
    expect(locked(tab.id)).toBe(false);
  });

  it('waits for the window that took the drop, and lets the terminal go once it committed', async () => {
    answers.set('window_dock_result', 'committed');
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    await transfer.settle('dropped');
    expect(callsOf('window_dock_route')).toHaveLength(0);
    expect(callsOf('window_dock_result')).toHaveLength(1);
    expect(sessions.tabs.some((entry) => entry.id === tab.id)).toBe(false);
  });

  it('keeps the terminal when the window that took the drop turned it down', async () => {
    answers.set('window_dock_result', 'cancelled');
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    await transfer.settle('dropped');
    expect(sessions.tabs).toContain(tab);
    expect(locked(tab.id)).toBe(false);
  });

  it('frees the terminal for a local move when the drop is on its own window', async () => {
    const { tab } = openTab('one');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    await expect(transfer.dropHere()).resolves.toBe(true);
    expect(callsOf('window_dock_cancel')[0].args).toEqual({ token: transfer.token });
    expect(locked(tab.id)).toBe(false);
    expect(transfer.active).toBe(false);
    // Nothing else is reported for it, and it does not end twice.
    await expect(transfer.dropHere()).resolves.toBe(false);
    await transfer.settle('cancel');
    expect(page.ended).not.toHaveBeenCalled();
  });

  it('takes the drag back when the page cancels it: the host is told, the terminal stays', async () => {
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(transfer.native).toBe(true));
    transfer.cancel();
    expect(transfer.active).toBe(false);
    expect(callsOf('window_dock_native_abort')[0].args).toEqual({ token: transfer.token });
    expect(callsOf('window_dock_cancel')[0].args).toEqual({ token: transfer.token });
    expect(locked(tab.id)).toBe(false);
    expect(move).not.toHaveBeenCalled();
    transfer.cancel();
    expect(callsOf('window_dock_native_abort')).toHaveLength(1);
  });

  it('takes a drag back that began after the pointer returned', async () => {
    let began: () => void = () => {};
    answers.set(
      'window_dock_native_begin',
      () => new Promise<void>((resolve) => (began = () => resolve())),
    );
    const { tab } = openTab('one');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(callsOf('window_dock_native_begin')).toHaveLength(1));
    transfer.cancel();
    expect(callsOf('window_dock_native_abort')).toHaveLength(0);
    began();
    await vi.waitFor(() => expect(callsOf('window_dock_native_abort')).toHaveLength(1));
    expect(page.started).not.toHaveBeenCalled();
    expect(locked(tab.id)).toBe(false);
    expect(move).not.toHaveBeenCalled();
  });

  it('tears the terminal off when the button was let go before the drag began', async () => {
    let began: () => void = () => {};
    answers.set(
      'window_dock_native_begin',
      () => new Promise<void>((resolve) => (began = () => resolve())),
    );
    const { tab } = openTab('one');
    const transfer = beginOutsideTransfer({ tabId: tab.id }, hooks());
    await vi.waitFor(() => expect(callsOf('window_dock_native_begin')).toHaveLength(1));
    const released = transfer.release();
    began();
    await released;
    // The system drag has no pointer to follow: it is taken back.
    expect(callsOf('window_dock_native_abort')).toHaveLength(1);
    expect(locked(tab.id)).toBe(false);
    expect(move).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it('waits for the drag to begin before it reports how it ended', async () => {
    let began: () => void = () => {};
    answers.set(
      'window_dock_native_begin',
      () => new Promise<void>((resolve) => (began = () => resolve())),
    );
    const { tab } = openTab('one');
    const page = hooks();
    const transfer = beginOutsideTransfer({ tabId: tab.id }, page);
    await vi.waitFor(() => expect(callsOf('window_dock_native_begin')).toHaveLength(1));
    const settled = transfer.settle('cancel');
    expect(page.ended).not.toHaveBeenCalled();
    began();
    await settled;
    expect(page.ended).toHaveBeenCalledTimes(1);
    expect(locked(tab.id)).toBe(false);
  });
});
