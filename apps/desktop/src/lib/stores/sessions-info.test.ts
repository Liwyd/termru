// @vitest-environment jsdom
/**
 * A session the Hosts page shows before the Sessions page attached to it has
 * not told the store what became of its forwards: the store reads them from the
 * backend once, the way a view that attaches does, so the Hosts inspector and the
 * session toolbar tell one story.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionStore, type Pane, type Tab } from './sessions.svelte';
import { answers, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import type { Host, SessionInfo } from '../types';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));

function host(): Host {
  const now = new Date().toISOString();
  return {
    id: 'host-atlas',
    name: 'atlas-prod',
    address: 'atlas.test',
    port: 22,
    username: 'ops',
    auth: { type: 'password' },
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

function connected(store: SessionStore): Pane {
  const tab: Tab = store.open(host(), {});
  const pane = store.activePaneOf(tab) as Pane;
  pane.sessionId = 's1';
  store.applyStatus(pane, { state: 'ready' });
  return pane;
}

const info = (extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id: 's1',
  host_id: 'host-atlas',
  status: { state: 'ready' },
  ...extra,
});

beforeEach(() => resetTauriMock());

describe('SessionStore.refreshInfo', () => {
  it('applies the forwards the backend reports for the session of a ready pane', async () => {
    const store = new SessionStore();
    const pane = connected(store);
    answers.set('session_list', [
      info({
        forwards: [
          { state: 'listening', id: 0, kind: 'local', address: '127.0.0.1', port: 5433 },
          { state: 'failed', id: 1, kind: 'local', reason: 'address already in use' },
        ],
      }),
    ]);
    await store.refreshInfo(pane);
    const stored = store.activePaneOf(store.tabs[0]) as Pane;
    expect(stored.forwards?.map((forward) => forward.state)).toEqual(['listening', 'failed']);
  });

  it('marks a session that runs without the unapproved settings', async () => {
    const store = new SessionStore();
    const pane = connected(store);
    answers.set('session_list', [info({ exec_pending: true })]);
    await store.refreshInfo(pane);
    expect((store.activePaneOf(store.tabs[0]) as Pane).execPending).toBe(true);
  });

  it('asks once per connection, and again after a reconnect', async () => {
    const store = new SessionStore();
    const pane = connected(store);
    answers.set('session_list', [info()]);
    await store.refreshInfo(pane);
    await store.refreshInfo(pane);
    expect(callsOf('session_list')).toHaveLength(1);
    // A reconnect is a new connection: it clears the forwards, so they are asked for again.
    store.applyStatus(pane, { state: 'reconnecting', attempt: 1, delay_ms: 10, last_error: 'x' });
    store.applyStatus(pane, { state: 'ready' });
    (store.activePaneOf(store.tabs[0]) as Pane).connectedAt = Date.now() + 5000;
    await store.refreshInfo(pane);
    expect(callsOf('session_list')).toHaveLength(2);
  });

  it('leaves a pane that is not connected alone, and survives a backend that cannot answer', async () => {
    const store = new SessionStore();
    const tab = store.open(host(), {});
    const waiting = store.activePaneOf(tab) as Pane;
    await store.refreshInfo(waiting);
    expect(callsOf('session_list')).toHaveLength(0);

    const pane = connected(new SessionStore());
    failures.set('session_list', 'unavailable');
    await expect(new SessionStore().refreshInfo(pane)).resolves.toBeUndefined();
  });
});
