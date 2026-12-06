// @vitest-environment jsdom
/**
 * The Android sheet: the dialogs of the shell drawn as bottom sheets (a handle,
 * a scrim, Escape / Back / a swipe down close them, the focus stays inside).
 * The connect dialog stands for them all: it is the same `SessionDialog` that
 * switches to `BottomSheet` under `SHEET_CONTEXT`.
 */

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectDialog from './ConnectDialog.svelte';
import { newHost } from '../host-form.svelte';
import { overlaysSettled, openOverlays } from '../overlay-history';
import { SHEET_CONTEXT } from '../sheet-context';
import { click, newTarget, press, stubBrowserApis } from '../test-support/dom';
import { resetTauriMock } from '../test-support/tauri-core-mock';
import type { ConnectRequest } from '../stores/connect.svelte';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
let panelHeight = 400;

function show(asSheet = true) {
  const oncancel = vi.fn();
  const request: ConnectRequest = {
    host: { ...newHost(), id: 'h1', name: 'atlas-prod', address: 'atlas.test', username: 'ops' },
    secretStored: false,
    askTarget: true,
    hops: [],
    pane: null,
    reconnecting: false,
  };
  component = mount(ConnectDialog, {
    target,
    props: { request, onsubmit: vi.fn(), oncancel },
    context: asSheet ? new Map([[SHEET_CONTEXT, true]]) : undefined,
  });
  flushSync();
  return { oncancel };
}

const sheet = () => target.querySelector<HTMLElement>('.sheet');
const grab = () => target.querySelector<HTMLElement>('.grab') as HTMLElement;

/** A touch event at a height, `t` ms into the gesture (the release speed reads the times). */
function pointer(type: string, y: number, t = 0): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.assign(event, { clientY: y, pointerId: 1, pointerType: 'touch', button: 0 });
  Object.defineProperty(event, 'timeStamp', { value: 1000 + t });
  return event;
}

beforeEach(() => {
  resetTauriMock();
  stubBrowserApis();
  window.history.replaceState(null, '', '/#hosts');
  target = newTarget();
  panelHeight = 400;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => panelHeight,
  });
  HTMLElement.prototype.setPointerCapture = () => {};
});

afterEach(async () => {
  if (component) unmount(component);
  component = null;
  document.body.replaceChildren();
  await overlaysSettled();
});

describe('a dialog drawn as a bottom sheet', () => {
  it('keeps the words and the roles of the dialog and adds a handle and a scrim', () => {
    show();
    const panel = sheet();
    expect(panel?.getAttribute('role')).toBe('dialog');
    expect(panel?.getAttribute('aria-modal')).toBe('true');
    expect(panel?.querySelector('.handle')).not.toBeNull();
    expect(target.querySelector('.scrim')).not.toBeNull();
    expect(panel?.querySelector('h2')?.textContent).toBe('Connect to atlas-prod');
    expect(panel?.textContent).toContain('ops@atlas.test:22');
    expect(panel?.querySelector('button[aria-label="Close"]')).not.toBeNull();
  });

  it('is the desktop dialog without the shell context', () => {
    show(false);
    expect(sheet()).toBeNull();
    expect(target.querySelector('[role="dialog"], [role="alertdialog"]')).not.toBeNull();
  });

  it('closes on Escape, on the scrim and on the close button', () => {
    const { oncancel } = show();
    press(sheet() as HTMLElement, 'Escape');
    expect(oncancel).toHaveBeenCalledTimes(1);
    click(target.querySelector('.scrim') as HTMLElement);
    expect(oncancel).toHaveBeenCalledTimes(2);
    click(target.querySelector('button[aria-label="Close"]') as HTMLElement);
    expect(oncancel).toHaveBeenCalledTimes(3);
  });

  it('takes a history step while open, so the Back gesture closes it first', async () => {
    const { oncancel } = show();
    expect(openOverlays()).toBe(1);
    window.history.back();
    await vi.waitFor(() => expect(oncancel).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe('#hosts');
  });

  it('leaves no step behind when it is closed another way', async () => {
    const { oncancel } = show();
    unmount(component as ReturnType<typeof mount>);
    component = null;
    await overlaysSettled();
    expect(openOverlays()).toBe(0);
    expect(oncancel).not.toHaveBeenCalled();
    expect(window.history.state).toBeNull();
  });

  it('is dismissed by a swipe down past a third of its height, and springs back from a short one', () => {
    const { oncancel } = show();
    // Slow and short: 40 px over 400 ms.
    grab().dispatchEvent(pointer('pointerdown', 500, 0));
    grab().dispatchEvent(pointer('pointermove', 540, 400));
    flushSync();
    expect(sheet()?.style.transform).toBe('translateY(40px)');
    grab().dispatchEvent(pointer('pointerup', 540, 400));
    flushSync();
    expect(oncancel).not.toHaveBeenCalled();
    expect(sheet()?.style.transform).toBe('');

    // Slow and far: 200 px (half of 400) over a second.
    grab().dispatchEvent(pointer('pointerdown', 500, 0));
    grab().dispatchEvent(pointer('pointermove', 700, 1000));
    grab().dispatchEvent(pointer('pointerup', 700, 1000));
    flushSync();
    expect(oncancel).toHaveBeenCalledTimes(1);
  });

  it('is dismissed by a fast flick even when it is short', () => {
    const { oncancel } = show();
    grab().dispatchEvent(pointer('pointerdown', 500, 0));
    grab().dispatchEvent(pointer('pointermove', 560, 50));
    grab().dispatchEvent(pointer('pointerup', 560, 50));
    flushSync();
    expect(oncancel).toHaveBeenCalledTimes(1);
  });

  it('does not start a drag on its own buttons', () => {
    const { oncancel } = show();
    const close = target.querySelector('button[aria-label="Close"]') as HTMLElement;
    close.dispatchEvent(pointer('pointerdown', 10));
    grab().dispatchEvent(pointer('pointermove', 900));
    grab().dispatchEvent(pointer('pointerup', 900));
    expect(oncancel).not.toHaveBeenCalled();
  });

  it('moves the focus into the sheet', async () => {
    show();
    await vi.waitFor(() => expect(sheet()?.contains(document.activeElement)).toBe(true));
  });
});
