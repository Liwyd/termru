import { describe, expect, it, vi } from 'vitest';
import type { SessionUpdate } from './types';
import { discardDockChannel, stageDockChannel, takeDockChannel } from './window-docking';

vi.mock('@tauri-apps/api/core', () => import('./test-support/tauri-core-mock'));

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
