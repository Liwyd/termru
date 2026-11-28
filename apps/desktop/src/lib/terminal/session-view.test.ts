import { describe, expect, it } from 'vitest';
import type { Pane, Tab } from '../stores/sessions.svelte';
import type { Host, SessionStatus } from '../types';
import {
  inputLine,
  paneReason,
  paneTone,
  reconnectState,
  relativeAge,
  shellLabel,
  sizeLabel,
  sshCommand,
  sshTarget,
  statusLabel,
  statusTone,
  tabHealth,
} from './session-view';

const host = {
  id: 'h1',
  name: 'atlas-prod',
  address: '192.0.2.10',
  port: 22,
  username: 'ops',
  auth: { type: 'private_key', identity_id: 'i1' },
} as unknown as Host;

function pane(status: SessionStatus, extra: Partial<Pane> = {}): Pane {
  return {
    id: 'p1',
    sessionId: 's1',
    host,
    title: 'atlas-prod',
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

describe('status words', () => {
  it('names every state and gives it a tone', () => {
    const cases: [SessionStatus, string, string][] = [
      [{ state: 'ready' }, 'Connected', 'ready'],
      [{ state: 'connecting' }, 'Connecting', 'busy'],
      [{ state: 'authenticating' }, 'Authenticating', 'busy'],
      [
        { state: 'reconnecting', attempt: 2, delay_ms: 500, last_error: 'x' },
        'Reconnecting',
        'busy',
      ],
      [{ state: 'failed', category: 'auth', message: 'x' }, 'Failed', 'failed'],
      [{ state: 'closed', reason: 'x' }, 'Disconnected', 'closed'],
    ];
    for (const [status, label, tone] of cases) {
      expect(statusLabel(pane(status))).toBe(label);
      expect(statusTone(status)).toBe(tone);
    }
  });

  it('says a restored pane is not connected, and an empty one is empty', () => {
    expect(statusLabel(pane({ state: 'closed', reason: 'x' }, { restored: true }))).toBe(
      'Not connected',
    );
    expect(statusLabel(pane({ state: 'connecting' }, { host: null }))).toBe('Empty');
  });
});

describe('the pane footer line', () => {
  it('says Ready with the encoding while the session takes input', () => {
    expect(inputLine(pane({ state: 'ready' }))).toBe('Ready · UTF-8');
  });

  it('says why there is no input otherwise', () => {
    expect(inputLine(pane({ state: 'connecting' }))).toBe('Connecting · input off');
    expect(inputLine(pane({ state: 'authenticating' }))).toBe('Authenticating · input off');
    expect(
      inputLine(pane({ state: 'reconnecting', attempt: 3, delay_ms: 1000, last_error: 'x' })),
    ).toBe('Reconnecting · attempt 3');
    expect(inputLine(pane({ state: 'failed', category: 'network', message: 'timed out' }))).toBe(
      'Failed · timed out',
    );
    expect(inputLine(pane({ state: 'failed', category: 'network', message: ' ' }))).toBe(
      'Failed · input off',
    );
    expect(
      inputLine(pane({ state: 'closed', reason: 'gave up after 5 attempts' }, { dead: true })),
    ).toBe('Disconnected · gave up after 5 attempts');
    expect(inputLine(pane({ state: 'closed', reason: 'x' }, { dead: true, exitCode: 130 }))).toBe(
      'Disconnected · Process exited with code 130',
    );
    expect(inputLine(pane({ state: 'closed', reason: 'x' }, { awaitingReconnect: true }))).toBe(
      'Connection lost · retrying',
    );
    expect(inputLine(pane({ state: 'closed', reason: 'x' }, { restored: true, dead: true }))).toBe(
      'Not connected · input off',
    );
    expect(inputLine(pane({ state: 'closed', reason: 'x' }, { host: null }))).toBe('No session');
  });

  it('does not offer input to a ready pane that is marked dead', () => {
    expect(inputLine(pane({ state: 'ready' }, { dead: true }))).toBe('Disconnected · input off');
  });
});

describe('Reconnect', () => {
  it('is for a session that is over, and says why not otherwise', () => {
    expect(reconnectState(pane({ state: 'ready' }))).toEqual({
      can: false,
      reason: 'The session is connected',
    });
    expect(reconnectState(pane({ state: 'connecting' }))).toEqual({
      can: false,
      reason: 'The session is still connecting',
    });
    expect(reconnectState(pane({ state: 'failed', category: 'network', message: 'x' })).can).toBe(
      true,
    );
    expect(reconnectState(pane({ state: 'closed', reason: 'x' })).can).toBe(true);
    expect(reconnectState(pane({ state: 'ready' }, { dead: true })).can).toBe(true);
  });

  it('has nothing to reconnect in an empty pane', () => {
    expect(reconnectState(pane({ state: 'closed', reason: 'x' }, { host: null }))).toEqual({
      can: false,
      reason: 'There is no session to reconnect',
    });
    expect(reconnectState(null).can).toBe(false);
  });
});

describe('small labels', () => {
  it('formats the grid, and says nothing before it is measured', () => {
    expect(sizeLabel(132, 32)).toBe('132 × 32');
    expect(sizeLabel(0, 0)).toBe('');
  });

  it('uses the remote title for the shell segment', () => {
    expect(shellLabel({ terminalTitle: null })).toBe('shell');
    expect(shellLabel({ terminalTitle: 'ops@atlas: /srv' })).toBe('ops@atlas: /srv');
  });

  it('writes the SSH target and command', () => {
    expect(sshTarget(host)).toBe('ops@192.0.2.10:22');
    expect(sshTarget({ ...host, address: 'fe80::1', port: 2222 })).toBe('ops@[fe80::1]:2222');
    expect(sshCommand(host)).toBe('ssh ops@192.0.2.10');
    expect(sshCommand({ ...host, port: 2222 })).toBe('ssh -p 2222 ops@192.0.2.10');
  });

  it('says how long ago, in the coarsest honest unit', () => {
    const now = 10_000_000_000;
    expect(relativeAge(now - 5_000, now)).toBe('just now');
    expect(relativeAge(now - 12 * 60_000, now)).toBe('12 min ago');
    expect(relativeAge(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(relativeAge(now - 2 * 86_400_000, now)).toBe('2 d ago');
    // A clock that went backwards is not a negative age.
    expect(relativeAge(now + 5_000, now)).toBe('just now');
  });
});

describe('the state of a tab is its worst pane', () => {
  const tab = (...panes: Pane[]): Pick<Tab, 'panes'> => ({ panes });

  it('is connected only when every pane is', () => {
    expect(tabHealth(tab(pane({ state: 'ready' }), pane({ state: 'ready' })))).toMatchObject({
      tone: 'ready',
      word: 'Connected',
      of: 2,
    });
  });

  it('turns amber and says Disconnected when a pane lost its connection, whichever has the focus', () => {
    const health = tabHealth(
      tab(pane({ state: 'ready' }), pane({ state: 'closed', reason: 'gave up' }, { dead: true })),
    );
    expect(health).toEqual({ tone: 'closed', word: 'Disconnected', count: 1, of: 2 });
  });

  it('says Reconnecting for a retry and Failed in red, the worse one winning', () => {
    const retry = pane({ state: 'reconnecting', attempt: 1, delay_ms: 500, last_error: 'x' });
    expect(tabHealth(tab(pane({ state: 'ready' }), retry))).toMatchObject({
      tone: 'busy',
      word: 'Reconnecting',
    });
    const failed = pane({ state: 'failed', category: 'network', message: 'x' });
    expect(tabHealth(tab(retry, failed, pane({ state: 'closed', reason: 'x' })))).toMatchObject({
      tone: 'failed',
      word: 'Failed',
    });
  });

  it('keeps a pane restored from a saved layout grey: it was never connected here', () => {
    const restored = pane({ state: 'closed', reason: 'x' }, { restored: true });
    expect(paneTone(restored)).toBe('idle');
    expect(tabHealth(tab(restored))).toMatchObject({ tone: 'idle', word: 'Not connected' });
  });

  it('ignores empty panes, and a tab of nothing else is empty', () => {
    const empty = pane({ state: 'connecting' }, { host: null });
    expect(tabHealth(tab(pane({ state: 'ready' }), empty)).tone).toBe('ready');
    expect(tabHealth(tab(empty))).toEqual({ tone: 'idle', word: 'Empty', count: 0, of: 0 });
  });
});

describe('the reason a session is not connected', () => {
  it('is what the backend said, or the exit code of the remote process', () => {
    expect(paneReason(pane({ state: 'failed', category: 'auth', message: 'denied' }))).toBe(
      'denied',
    );
    expect(paneReason(pane({ state: 'closed', reason: 'gave up after 5 attempts' }))).toBe(
      'gave up after 5 attempts',
    );
    expect(paneReason(pane({ state: 'closed', reason: 'x' }, { exitCode: 2 }))).toBe(
      'Process exited with code 2',
    );
    expect(paneReason(pane({ state: 'ready' }))).toBeNull();
    expect(paneReason(pane({ state: 'closed', reason: 'x' }, { restored: true }))).toBeNull();
  });
});
