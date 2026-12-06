import { describe, expect, it } from 'vitest';
import { newHost } from '../host-form.svelte';
import type { Host } from '../types';
import {
  durationText,
  lostCopy,
  paneDot,
  statusLine,
  summarize,
  summaryText,
  tabDot,
  userAtHost,
  worstPane,
  type PaneFacts,
} from './sessions-view';

const host: Host = { ...newHost(), id: 'h', name: 'atlas', address: 'atlas.test', username: 'ops' };
const NOW = Date.parse('2026-12-06T10:00:00Z');

function pane(over: Partial<PaneFacts> = {}, id = 'p'): PaneFacts & { id: string } {
  return {
    id,
    host,
    local: false,
    status: { state: 'ready' },
    dead: false,
    restored: false,
    awaitingReconnect: false,
    hadReady: true,
    connectedAt: NOW - 12 * 60_000,
    errorMessage: null,
    exitCode: null,
    ...over,
  };
}
const tab = (...panes: ReturnType<typeof pane>[]) => ({
  panes: panes as never,
  activePaneId: panes[0]?.id ?? null,
});

describe('the Sessions list wording', () => {
  it('says how long a session has been up', () => {
    expect(durationText(NOW - 20_000, NOW)).toBe('just now');
    expect(durationText(NOW - 12 * 60_000, NOW)).toBe('12 min');
    expect(durationText(NOW - 3 * 3_600_000, NOW)).toBe('3 h');
    expect(durationText(NOW - 50 * 3_600_000, NOW)).toBe('2 d');
    expect(durationText(null, NOW)).toBe('');
  });

  it('writes the status line and picks the dot of every state', () => {
    expect(statusLine(pane(), NOW)).toEqual({ dot: 'live', text: 'Connected · 12 min' });
    expect(statusLine(pane({ local: true, host: null }), NOW).text).toBe('Running · 12 min');
    expect(statusLine(pane({ status: { state: 'connecting' }, connectedAt: null }), NOW)).toEqual({
      dot: 'busy',
      text: 'Connecting…',
    });
    expect(
      statusLine(
        pane({
          status: { state: 'reconnecting', attempt: 2, delay_ms: 4000, last_error: 'no route' },
        }),
        NOW,
      ),
    ).toEqual({ dot: 'busy', text: 'Reconnecting · attempt 2' });
    expect(statusLine(pane({ status: { state: 'closed', reason: 'gone' } }), NOW, NOW).dot).toBe(
      'down',
    );
    expect(
      statusLine(pane({ status: { state: 'closed', reason: 'x' }, restored: true }), NOW).text,
    ).toBe('Not connected');
    expect(paneDot(pane({ host: null }))).toBe('idle');
    expect(statusLine(pane({ host: null }), NOW).text).toBe('Choose a host');
  });

  it('keeps the worst pane of a tab, and counts tabs for the subtitle', () => {
    const up = pane({}, 'a');
    const lost = pane({ status: { state: 'closed', reason: 'x' } }, 'b');
    const retrying = pane(
      { status: { state: 'reconnecting', attempt: 1, delay_ms: 1000, last_error: 'no route' } },
      'c',
    );
    expect(worstPane(tab(up, lost))?.id).toBe('b');
    expect(tabDot(tab(up, lost))).toBe('down');
    expect(tabDot(tab(up))).toBe('live');
    const summary = summarize([tab(up), tab(retrying), tab(lost)]);
    expect(summary).toEqual({ live: 1, connecting: 0, reconnecting: 1, offline: 1 });
    expect(summaryText(summary)).toBe('1 live · 1 reconnecting · 1 offline');
    expect(summaryText({ live: 0, connecting: 2, reconnecting: 0, offline: 0 })).toBe(
      '2 connecting',
    );
  });

  it('writes user@host with the port only when it is not 22', () => {
    expect(userAtHost(host)).toBe('ops@atlas.test');
    expect(userAtHost({ ...host, port: 2222 })).toBe('ops@atlas.test:2222');
  });

  it('words the card over a session that is not running', () => {
    const lost = lostCopy(pane({ status: { state: 'closed', reason: 'connection lost' } }), NOW);
    expect(lost.title).toBe('Connection lost');
    expect(lost.retry).toBe('Reconnect');
    expect(lost.body).toContain('atlas stopped responding');
    expect(lost.body).toContain('Your scrollback is kept.');

    const exited = lostCopy(pane({ status: { state: 'closed', reason: 'x' }, exitCode: 1 }));
    expect(exited.body).toContain('Process exited with code 1');

    const refused = lostCopy(
      pane({
        status: { state: 'failed', category: 'network', message: 'host key changed' },
        hadReady: false,
      }),
    );
    expect(refused).toMatchObject({ title: 'Could not connect', retry: 'Try again' });
    expect(refused.body).toBe('Host key changed.');

    expect(
      lostCopy(pane({ restored: true, status: { state: 'closed', reason: '' } })),
    ).toMatchObject({ title: 'Not connected', retry: 'Connect' });
    expect(
      lostCopy(pane({ local: true, host: null, status: { state: 'closed', reason: 'code 0' } })),
    ).toMatchObject({ title: 'Shell exited', retry: 'Restart' });
  });
});
