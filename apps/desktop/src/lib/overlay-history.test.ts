// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterOverlay, openOverlays, overlaysSettled } from './overlay-history';

const stateOf = () => window.history.state as { termruOverlay?: number } | null;

beforeEach(() => {
  window.history.replaceState(null, '', '/#hosts');
});

afterEach(async () => {
  await overlaysSettled();
});

describe('overlays and the Back gesture', () => {
  it('gives an open overlay a history step and closes it when Back removes the step', async () => {
    const onback = vi.fn();
    const entry = enterOverlay(onback);
    expect(openOverlays()).toBe(1);
    expect(stateOf()?.termruOverlay).toBeTypeOf('number');

    window.history.back();
    await vi.waitFor(() => expect(onback).toHaveBeenCalledTimes(1));
    expect(openOverlays()).toBe(0);
    expect(stateOf()).toBeNull();
    // The overlay's own cleanup afterwards must not step back again.
    entry.release();
    await overlaysSettled();
    expect(window.location.hash).toBe('#hosts');
  });

  it('removes its step when it closes by itself, without reporting a Back', async () => {
    const onback = vi.fn();
    const entry = enterOverlay(onback);
    expect(stateOf()?.termruOverlay).toBeTypeOf('number');

    entry.release();
    await overlaysSettled();
    expect(onback).not.toHaveBeenCalled();
    expect(openOverlays()).toBe(0);
    expect(stateOf()).toBeNull();
  });

  it('closes only the topmost of two overlays per Back', async () => {
    const lower = vi.fn();
    const upper = vi.fn();
    const first = enterOverlay(lower);
    const second = enterOverlay(upper);
    expect(openOverlays()).toBe(2);

    window.history.back();
    await vi.waitFor(() => expect(upper).toHaveBeenCalledTimes(1));
    expect(lower).not.toHaveBeenCalled();
    expect(openOverlays()).toBe(1);

    window.history.back();
    await vi.waitFor(() => expect(lower).toHaveBeenCalledTimes(1));
    expect(openOverlays()).toBe(0);
    first.release();
    second.release();
  });

  it('steps over the leftover step of an overlay that closed while the page navigated', async () => {
    const entry = enterOverlay(() => {});
    // The sheet's action navigated in the same moment it closed: the page's
    // step sits above the overlay's, so the overlay's cannot be removed.
    window.history.pushState(null, '', '#sessions');
    entry.release();
    await overlaysSettled();
    expect(window.location.hash).toBe('#sessions');

    // Back lands on the leftover step (it shows the page it was pushed from)
    // and goes straight on to the one below it.
    window.history.back();
    await vi.waitFor(() => expect(stateOf()).toBeNull());
    await vi.waitFor(() => expect(window.location.hash).toBe('#hosts'));
  });

  it('lets a caller wait until a closed overlay has left the history', async () => {
    const entry = enterOverlay(() => {});
    entry.release();
    let settled = false;
    const waiting = overlaysSettled().then(() => (settled = true));
    expect(settled).toBe(false);
    await waiting;
    expect(settled).toBe(true);
    expect(stateOf()).toBeNull();
  });
});

describe('a sheet that was closed a moment ago', () => {
  it('is waited for even before its effect has given the step back', async () => {
    const entry = enterOverlay(() => {});
    // The caller closed the sheet and asks to wait at once; the effect that
    // releases the step runs in the same flush, right after the call.
    queueMicrotask(() => entry.release());
    await overlaysSettled();
    expect(stateOf()).toBeNull();
    expect(openOverlays()).toBe(0);
  });
});

describe('an overlay that opens while another is still leaving the history', () => {
  it('waits for the leaving step to go before adding its own', async () => {
    const first = enterOverlay(() => {});
    first.release();
    const onback = vi.fn();
    const second = enterOverlay(onback);
    await overlaysSettled();
    expect(openOverlays()).toBe(1);
    // The second one's step survived the first one's traversal.
    expect(stateOf()?.termruOverlay).toBeTypeOf('number');
    window.history.back();
    await vi.waitFor(() => expect(onback).toHaveBeenCalledTimes(1));
    second.release();
  });

  it('adds no step for an overlay that closed before its turn', async () => {
    const first = enterOverlay(() => {});
    first.release();
    const second = enterOverlay(() => {});
    second.release();
    await overlaysSettled();
    expect(openOverlays()).toBe(0);
    expect(stateOf()).toBeNull();
  });
});
