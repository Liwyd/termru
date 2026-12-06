// @vitest-environment jsdom
/**
 * The Android shell walks the WebView history: Back goes page by page, ends on
 * Hosts, and a tab of the bottom navigation takes the place of the one before.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { RouteStore } from './route.svelte';
import { unsaved } from './unsaved.svelte';

function mobileStore(): RouteStore {
  const store = new RouteStore();
  store.browserHistory = true;
  return store;
}

const hash = () => window.location.hash;
const back = () => window.history.back();

beforeEach(() => {
  window.history.replaceState(null, '', '/#hosts');
});

afterEach(() => {
  unsaved.hold(() => false)();
});

describe('route history on Android', () => {
  it('leaves a page with one step back through the history', async () => {
    const store = mobileStore();
    store.edit(null);
    expect(store.route).toBe('host-edit');
    const length = window.history.length;

    store.back('hosts');
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
    expect(hash()).toBe('#hosts');
    // It stepped back: no new entry was added on the way.
    expect(window.history.length).toBe(length);
  });

  it('follows the system Back the same way, page by page', async () => {
    const store = mobileStore();
    store.go('sessions');
    store.go('folders');
    back();
    await vi.waitFor(() => expect(store.route).toBe('sessions'));
    back();
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
  });

  it('puts the fallback in the place of a page that has nothing to go back to', () => {
    // The app started on this page (a restored session): no step below it.
    window.history.replaceState(null, '', '/#sync');
    const store = mobileStore();
    expect(store.route).toBe('sync');
    const length = window.history.length;
    store.back('hosts');
    expect(store.route).toBe('hosts');
    expect(window.history.length).toBe(length);
    expect(hash()).toBe('#hosts');
  });

  it('moves between tabs of the bottom navigation without stacking them', async () => {
    const store = mobileStore();
    store.switchRoot('sessions');
    expect(store.route).toBe('sessions');
    const length = window.history.length;

    store.switchRoot('identities');
    expect(store.route).toBe('identities');
    store.switchRoot('preferences');
    expect(store.route).toBe('preferences');
    expect(hash()).toBe('#preferences');
    // Two replacements: still one step above Hosts.
    expect(window.history.length).toBe(length);

    back();
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
  });

  it('returns to Hosts from a deeper page in one move', async () => {
    const store = mobileStore();
    store.switchRoot('preferences');
    store.go('sync');
    store.go('folders');
    store.switchRoot('hosts');
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
    expect(hash()).toBe('#hosts');
  });

  it('asks before the Back gesture leaves a page with unsaved work, and keeps the page', async () => {
    const store = mobileStore();
    let dirty = true;
    unsaved.hold(() => dirty);
    store.edit(null, { force: true });
    expect(store.route).toBe('host-edit');

    back();
    await vi.waitFor(() => expect(unsaved.question).not.toBeNull());
    expect(store.route).toBe('host-edit');
    await vi.waitFor(() => expect(hash()).toBe('#host-edit'));

    // "Discard" goes back for real; the page below is Hosts again.
    dirty = false;
    unsaved.discard();
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
    expect(hash()).toBe('#hosts');
  });

  it('gives an app that starts on another page Hosts to go back to', async () => {
    window.history.replaceState(null, '', '/#sessions');
    const store = mobileStore();
    expect(store.route).toBe('sessions');
    store.anchorHome();
    expect(hash()).toBe('#sessions');

    back();
    await vi.waitFor(() => expect(store.route).toBe('hosts'));
  });

  it('keeps the desktop behaviour when the history is not walked', () => {
    const store = new RouteStore();
    store.go('sessions');
    store.back('hosts');
    expect(store.route).toBe('hosts');
    expect(hash()).toBe('#hosts');
  });
});
