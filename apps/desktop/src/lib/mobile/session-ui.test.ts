// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlaysSettled } from '../overlay-history';
import { sessionUi } from './session-ui.svelte';

beforeEach(() => {
  window.history.replaceState(null, '', '/#sessions');
});

afterEach(async () => {
  sessionUi.reset();
  await overlaysSettled();
});

describe('the session screen state', () => {
  it('opens over the list, and Back peels Files off before the terminal', async () => {
    sessionUi.enter();
    sessionUi.showFiles('pane-1');
    expect(sessionUi.open).toBe(true);
    expect(sessionUi.filesPaneId).toBe('pane-1');
    expect(sessionUi.filesMounted['pane-1']).toBe(true);

    window.history.back();
    await vi.waitFor(() => expect(sessionUi.filesPaneId).toBeNull());
    expect(sessionUi.open).toBe(true);
    // The Files page stays mounted: a transfer lives in it.
    expect(sessionUi.filesMounted['pane-1']).toBe(true);

    window.history.back();
    await vi.waitFor(() => expect(sessionUi.open).toBe(false));
  });

  it('gives its history steps back when it closes on its own', async () => {
    sessionUi.enter();
    sessionUi.showFiles('pane-1');
    sessionUi.leave();
    await overlaysSettled();
    expect(sessionUi.open).toBe(false);
    expect(sessionUi.filesPaneId).toBeNull();
    await vi.waitFor(() => expect(window.history.state).toBeNull());
  });

  it('forgets the Files of a pane that is gone', () => {
    sessionUi.showFiles('pane-1');
    sessionUi.showFiles('pane-2');
    sessionUi.forgetFiles('pane-2');
    expect(sessionUi.filesPaneId).toBeNull();
    expect(sessionUi.filesMounted['pane-2']).toBeUndefined();
    expect(sessionUi.filesMounted['pane-1']).toBe(true);
  });

  it('notes when a session went down, and forgets it when it is back or gone', () => {
    const down = {
      id: 'a',
      status: { state: 'failed', message: 'x' },
      restored: false,
      awaitingReconnect: false,
    };
    const up = { ...down, status: { state: 'ready' } };
    sessionUi.trackEnded([down] as never);
    expect(sessionUi.ended.has('a')).toBe(true);
    const at = sessionUi.ended.get('a');
    sessionUi.trackEnded([down] as never);
    expect(sessionUi.ended.get('a')).toBe(at);
    sessionUi.trackEnded([up] as never);
    expect(sessionUi.ended.has('a')).toBe(false);
    sessionUi.trackEnded([down] as never);
    sessionUi.trackEnded([]);
    expect(sessionUi.ended.size).toBe(0);
  });
});
