import { describe, expect, it, vi } from 'vitest';
import type { SessionUpdate } from './types';
import { callsOf, resetTauriMock } from './test-support/tauri-core-mock';
import {
  abortNativeDock,
  beginNativeDock,
  discardDockChannel,
  offerDock,
  stageDockChannel,
  takeDockChannel,
  type DockBranch,
} from './window-docking';

vi.mock('@tauri-apps/api/core', () => import('./test-support/tauri-core-mock'));

describe('the commands of the system drag', () => {
  it('offer the branch, begin with the name on the icon, and abort by token', async () => {
    resetTauriMock();
    const branch = { tab: { id: 't' }, panes: [] } as unknown as DockBranch;
    await offerDock('token-1', branch);
    await beginNativeDock('token-1', 'web-1');
    await abortNativeDock('token-1');
    expect(callsOf('window_dock_offer')[0].args).toEqual({ token: 'token-1', branch });
    expect(callsOf('window_dock_native_begin')[0].args).toEqual({
      token: 'token-1',
      title: 'web-1',
    });
    expect(callsOf('window_dock_native_abort')[0].args).toEqual({ token: 'token-1' });
  });
});

describe('staging the terminal channel for a handoff', () => {
  it('refuses to commit after overflowing during attachment', () => {
    const stage = stageDockChannel('oversized');
    stage.channel.onmessage({ kind: 'data', base64: 'A'.repeat(2 * 1024 * 1024 + 4) });

    expect(stage.seal()).toBe(false);
    stage.discard();
    expect(takeDockChannel('oversized', () => {})).toBeUndefined();
  });

  it('keeps the current status and newest output while acknowledgment is in flight', async () => {
    const stage = stageDockChannel('in-flight');
    const status = { kind: 'status', status: { state: 'ready' } } as const;
    const first = { kind: 'data', base64: 'A'.repeat(2 * 1024 * 1024 - 4) } as const;
    const newest = { kind: 'data', base64: 'bmV3ZXN0' } as const;
    stage.channel.onmessage(status);
    stage.channel.onmessage(first);
    expect(stage.seal()).toBe(true);

    stage.channel.onmessage(newest);
    const seen: SessionUpdate[] = [];
    expect(takeDockChannel('in-flight', (update) => seen.push(update))).toBe(stage.channel);
    await Promise.resolve();

    expect(seen).toEqual([status, newest]);
    expect(takeDockChannel('in-flight', () => {})).toBeUndefined();
  });

  it('clears a staged channel when its pane closes before mounting', () => {
    stageDockChannel('closed');
    discardDockChannel('closed');

    expect(takeDockChannel('closed', () => {})).toBeUndefined();
  });
});
