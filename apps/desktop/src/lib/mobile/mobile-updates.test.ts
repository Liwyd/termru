// @vitest-environment jsdom
/**
 * Updates on Android live in Settings > About only: no banner over the app. A
 * self-distributed build checks in the background and lights a dot on the
 * Settings item of the navigation; the Google Play build is updated by Play and
 * never asks (`VITE_TERMRU_DISTRIBUTION=play`).
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlaysSettled } from '../overlay-history';
import { hosts } from '../stores/hosts.svelte';
import { route } from '../stores/route.svelte';
import { sessions } from '../stores/sessions.svelte';
import { updates } from '../stores/updates.svelte';
import { pruneTerminals } from '../terminal/registry';
import { newTarget, stubBrowserApis } from '../test-support/dom';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import { resetXtermMock } from '../test-support/xterm-mock';
import BottomNav from './BottomNav.svelte';
import MobileApp from './MobileApp.svelte';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@xterm/xterm', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-fit', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-webgl', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-search', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-web-links', () => import('../test-support/xterm-mock'));

const release = {
  currentVersion: '0.6.0',
  release: {
    version: '0.7.0',
    kind: 'android',
    assetName: 'Termru_0.7.0_arm64-v8a.apk',
    size: 1024,
  },
  downloaded: false,
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

function asMainWindow(): void {
  (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    metadata: { currentWebview: { label: 'main' } },
  };
}

beforeEach(() => {
  resetTauriMock();
  pruneTerminals(new Set());
  resetXtermMock();
  stubBrowserApis();
  asMainWindow();
  answers.set('host_list', []);
  answers.set('identity_list', []);
  answers.set('update_check', release);
  hosts.hosts = [];
  hosts.loaded = false;
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.layoutLoaded = false;
  route.route = 'hosts';
  window.history.replaceState({}, '', '/#hosts');
  // The updater is one store for the whole app (it checks once per run): start from no release.
  Object.assign(updates, {
    release: null,
    checked: false,
    ready: false,
    dismissedVersion: undefined,
  });
  target = newTarget();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  if (app) await unmount(app);
  app = undefined;
  target.remove();
  await overlaysSettled();
});

describe('the navigation dot', () => {
  it('shows on Settings only while an update waits, and is announced', () => {
    const nav = mount(BottomNav, {
      target,
      props: { current: 'hosts', update: true, onselect() {} },
    });
    flushSync();
    expect(target.querySelectorAll('.dot')).toHaveLength(1);
    expect(target.querySelector('.dot')?.closest('.item')?.textContent).toContain('Settings');
    expect(target.textContent).toContain('update available');
    void unmount(nav);
  });

  it('is not there without an update', () => {
    const nav = mount(BottomNav, { target, props: { current: 'hosts', onselect() {} } });
    flushSync();
    expect(target.querySelector('.dot')).toBeNull();
    void unmount(nav);
  });
});

describe('the Android app', () => {
  it('checks in the background, lights the dot, and has no banner over the app', async () => {
    app = mount(MobileApp, { target });
    await vi.waitFor(() => expect(callsOf('update_check')).toHaveLength(1));
    await vi.waitFor(() => expect(target.querySelector('.mobile-nav .dot')).not.toBeNull());
    expect(target.querySelector('.update-banner')).toBeNull();
    expect(target.querySelector('.mobile-banner')).toBeNull();
    expect(target.textContent).not.toContain('0.7.0');
  });

  it('never asks for an update in the Google Play build, and shows no dot', async () => {
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', 'play');
    app = mount(MobileApp, { target });
    await vi.waitFor(() => expect(sessions.layoutLoaded).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(callsOf('update_check')).toHaveLength(0);
    expect(target.querySelector('.mobile-nav .dot')).toBeNull();
  });
});
