import { describe, expect, it } from 'vitest';
import { rowNote, rowSession, sessionSignals, viaLabel } from './host-signals';
import type { Pane } from './stores/sessions.svelte';
import type { ForwardUpdate, Host, SessionStatus } from './types';

function host(id: string, over: Partial<Host> = {}): Host {
  return {
    id,
    name: id,
    address: `${id}.test`,
    port: 22,
    username: 'ops',
    auth: { type: 'agent' },
    group_id: null,
    tags: [],
    favorite: false,
    description: null,
    term: 'xterm-256color',
    keepalive_seconds: 0,
    sort_order: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted: false,
    ...over,
  };
}

function pane(
  h: Host | null,
  status: SessionStatus,
  extra: Partial<Pane> & { forwards?: ForwardUpdate[] } = {},
): Pane {
  return {
    id: `p-${Math.random()}`,
    sessionId: 's',
    host: h,
    title: h?.name ?? '',
    status,
    secrets: {},
    generation: 0,
    exitCode: null,
    dead: false,
    errorMessage: null,
    awaitingReconnect: false,
    hadReady: false,
    lastFailure: null,
    duplicateFrom: null,
    restored: false,
    attachTo: null,
    rememberSecret: false,
    ...extra,
  };
}

describe('the route in the address line', () => {
  const names = (id: string) => ({ bastion: 'bastion', gateway: 'gateway' })[id];

  it('names the first jump host, and how many more', () => {
    expect(viaLabel(host('a', { jump_chain: ['bastion'] }), names)).toBe('via bastion');
    expect(viaLabel(host('a', { jump_chain: ['gateway', 'bastion'] }), names)).toBe(
      'via gateway +1',
    );
  });

  it('says nothing for a direct route, and says so for a hop that is gone', () => {
    expect(viaLabel(host('a'), names)).toBeNull();
    expect(viaLabel(host('a', { jump_chain: [] }), names)).toBeNull();
    expect(viaLabel(host('a', { jump_chain: ['deleted'] }), names)).toBe('via missing host');
  });
});

describe('the sessions of a host, for its row', () => {
  const atlas = host('atlas');

  it('is Live (with the number of panes) while every session is connected', () => {
    const signals = sessionSignals([
      pane(atlas, { state: 'ready' }),
      pane(atlas, { state: 'ready' }),
    ]);
    expect(rowSession(signals.get('atlas'))).toEqual({ tone: 'live', text: 'Live · 2' });
    expect(rowSession(sessionSignals([pane(atlas, { state: 'ready' })]).get('atlas'))?.text).toBe(
      'Live',
    );
  });

  it('is never a green Live for a connection that dropped, is retried or failed', () => {
    const one = (status: SessionStatus, extra: Partial<Pane> = {}) =>
      rowSession(sessionSignals([pane(atlas, status, extra)]).get('atlas'));
    expect(one({ state: 'closed', reason: 'gave up' }, { dead: true })).toEqual({
      tone: 'warn',
      text: 'Disconnected',
    });
    expect(one({ state: 'reconnecting', attempt: 1, delay_ms: 1, last_error: 'x' })).toEqual({
      tone: 'warn',
      text: 'Reconnecting',
    });
    expect(one({ state: 'failed', category: 'network', message: 'down' })).toEqual({
      tone: 'err',
      text: 'Failed',
    });
  });

  it('shows the worst pane when a split is partly over', () => {
    const signals = sessionSignals([
      pane(atlas, { state: 'ready' }),
      pane(atlas, { state: 'closed', reason: 'x' }, { dead: true }),
    ]);
    expect(rowSession(signals.get('atlas'))).toEqual({ tone: 'warn', text: 'Disconnected' });
  });

  it('has nothing for a host without a pane, or one restored and never connected', () => {
    expect(sessionSignals([]).size).toBe(0);
    const restored = pane(atlas, { state: 'closed', reason: 'x' }, { restored: true });
    expect(sessionSignals([restored]).has('atlas')).toBe(false);
    expect(rowSession(undefined)).toBeNull();
  });

  it('counts the forwards that failed in a connected session', () => {
    const withForwards = host('atlas', {
      forwards: [
        { kind: 'local', bind_port: 5433, target_host: 'db', target_port: 5432, enabled: true },
        { kind: 'local', bind_port: 5434, target_host: 'db', target_port: 5432, enabled: true },
      ],
    });
    const signal = sessionSignals([
      pane(
        withForwards,
        { state: 'ready' },
        {
          forwards: [
            { state: 'listening', id: 0, kind: 'local', address: '127.0.0.1', port: 5433 },
            { state: 'failed', id: 1, kind: 'local', reason: 'in use' },
          ],
        },
      ),
    ]).get('atlas');
    expect(signal?.failedForwards).toBe(1);
    expect(rowNote(signal, 'none')).toEqual({ tone: 'err', text: '1 forward failed' });
  });
});

describe('the quiet line under the session', () => {
  it('says what needs approval, in amber, when nothing failed', () => {
    expect(rowNote(undefined, 'pending')).toEqual({ tone: 'warn', text: 'Needs approval' });
    expect(rowNote(undefined, 'approved')).toBeNull();
    expect(rowNote(undefined, 'checking')).toBeNull();
    expect(rowNote(undefined, 'none')).toBeNull();
    // A session that runs without the settings says it too.
    const running = sessionSignals([
      pane(host('atlas'), { state: 'ready' }, { execPending: true }),
    ]).get('atlas');
    expect(rowNote(running, 'approved')).toEqual({ tone: 'warn', text: 'Needs approval' });
  });

  it('puts a failed forward (red) before the approval (amber)', () => {
    const signal = {
      health: { tone: 'ready' as const, word: 'Connected', count: 1, of: 1 },
      live: 1,
      failedForwards: 2,
      execPending: false,
    };
    expect(rowNote(signal, 'pending')).toEqual({ tone: 'err', text: '2 forwards failed' });
  });
});
