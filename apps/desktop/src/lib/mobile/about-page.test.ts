// @vitest-environment jsdom
/**
 * Settings > About, the one place updates show on Android. The Google Play
 * build (`VITE_TERMRU_DISTRIBUTION=play`) is updated by Play: it has no update
 * UI and never asks the backend for one. Everything else keeps the updater.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { overlaysSettled } from '../overlay-history';
import { click, findButton, newTarget, stubBrowserApis } from '../test-support/dom';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import AboutPage from './AboutPage.svelte';
import { PRIVACY_POLICY_URL, SOURCE_URL } from './links';
import { settingsUi } from './settings-ui.svelte';

const opener = vi.hoisted(() => ({ openUrl: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('@tauri-apps/plugin-opener', () => opener);
vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

beforeEach(() => {
  resetTauriMock();
  opener.openUrl.mockReset().mockResolvedValue();
  stubBrowserApis();
  answers.set('app_info', { name: 'termru-desktop', version: '0.6.0' });
  answers.set('update_check', { currentVersion: '0.6.0', release: null, downloaded: false });
  window.history.replaceState({}, '', '/#preferences');
  target = newTarget();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  delete window.TermruAssets;
  delete window.TermruMarket;
  settingsUi.close();
  await overlaysSettled();
  if (app) await unmount(app);
  app = undefined;
  target.remove();
  await overlaysSettled();
});

/** A row of a list (a button) by its title. */
function row(title: string): HTMLButtonElement {
  const found = Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.querySelector('.t')?.textContent?.trim() === title,
  );
  if (!found) throw new Error(`row "${title}" not found`);
  return found;
}

async function start(): Promise<void> {
  app = mount(AboutPage, { target });
  flushSync();
  await vi.waitFor(() => expect(target.textContent).toContain('0.6.0'));
}

describe('the version and the links', () => {
  it('shows the version and the build', async () => {
    await start();
    expect(target.textContent).toContain('Version');
    expect(target.textContent).toContain('0.6.0');
    expect(target.textContent).toContain('termru-desktop');
  });

  it('opens the source and the privacy policy in the browser', async () => {
    await start();
    click(row('Source code'));
    expect(opener.openUrl).toHaveBeenLastCalledWith(SOURCE_URL);
    click(row('Privacy policy'));
    expect(opener.openUrl).toHaveBeenLastCalledWith(PRIVACY_POLICY_URL);
  });
});

describe('the update section', () => {
  it('checks for updates in a build that updates itself', async () => {
    await start();
    expect(target.textContent).not.toContain('delivered by Google Play');
    // Opening About does not check: only the button does.
    expect(callsOf('update_check')).toHaveLength(0);
    // The panel is its own module, loaded after the page appears.
    await vi.waitFor(() => findButton(target, 'Check for updates'));
    click(findButton(target, 'Check for updates'));
    await vi.waitFor(() => expect(callsOf('update_check')).toHaveLength(1));
    await vi.waitFor(() => expect(target.textContent).toContain('Termru is up to date'));
  });

  it('says Google Play delivers the updates, and has no update UI, in the Play build', async () => {
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', 'play');
    await start();
    expect(target.textContent).toContain('Updates are delivered by Google Play');
    expect(
      [...target.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === 'Check for updates',
      ),
    ).toBe(false);
    expect(target.querySelector('.update-panel')).toBeNull();
    expect(callsOf('update_check')).toHaveLength(0);
  });

  it('says Myket delivers updates and omits the self-updater in the Myket build', async () => {
    vi.stubEnv('TAURI_ENV_PLATFORM', 'android');
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', 'myket');
    await start();
    expect(target.textContent).toContain('Updates are delivered by Myket');
    expect(
      [...target.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === 'Check for updates',
      ),
    ).toBe(false);
    expect(target.querySelector('.update-panel')).toBeNull();
    expect(callsOf('update_check')).toHaveLength(0);
  });
});

describe('Myket actions', () => {
  it('offers explicit actions only on Android outside the Play build', async () => {
    vi.stubEnv('TAURI_ENV_PLATFORM', 'android');
    const open = vi.fn();
    window.TermruMarket = { open };
    await start();
    expect(open).not.toHaveBeenCalled();
    click(row('Open in Myket'));
    click(row('Rate and review in Myket'));
    click(row('Check for updates in Myket'));
    expect(open.mock.calls).toEqual([['details'], ['comment'], ['check-update']]);
  });

  it.each([
    ['android', 'play'],
    ['linux', ''],
  ])('hides Myket on %s with distribution %s', async (platform, distribution) => {
    vi.stubEnv('TAURI_ENV_PLATFORM', platform);
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', distribution);
    await start();
    expect(target.textContent).not.toContain('Myket');
  });

  it('explains missing bridges and native launch failures', async () => {
    vi.stubEnv('TAURI_ENV_PLATFORM', 'android');
    await start();
    click(row('Open in Myket'));
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toContain('Could not open Myket'),
    );
    window.TermruMarket = {
      open: () => {
        throw new Error('Bridge failed');
      },
    };
    click(row('Open in Myket'));
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')).not.toBeNull());
    window.TermruMarket = { open: vi.fn() };
    click(row('Rate and review in Myket'));
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')).toBeNull());
    window.dispatchEvent(new Event('termru-market-unavailable'));
    await vi.waitFor(() => expect(target.querySelector('[role="alert"]')).not.toBeNull());
  });
});

describe('the licenses', () => {
  async function openLicenses(): Promise<void> {
    click(row('Licenses'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('SIL Open Font License'));
  }

  it('lists the three that ship in the APK and shows the text the app bundles', async () => {
    const asked: string[] = [];
    window.TermruAssets = {
      license: (name) => {
        asked.push(name);
        return `The text of ${name}`;
      },
    };
    await start();
    await openLicenses();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Termru');
    expect(text).toContain('Apache License 2.0');
    expect(text).toContain('Geist and Geist Mono');
    expect(text).toContain('IBM Plex Mono');
    // Nothing is read until one is opened.
    expect(asked).toEqual([]);

    const apache = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-expanded]')).find(
      (button) => button.textContent?.includes('Apache License 2.0'),
    )!;
    click(apache);
    expect(document.querySelector('pre.license')?.textContent).toBe('The text of LICENSE');
    expect(asked).toEqual(['LICENSE']);
    click(apache);
    expect(document.querySelector('pre.license')).toBeNull();
  });

  it('says so when the text cannot be read, instead of showing nothing', async () => {
    await start();
    await openLicenses();
    const open = document.querySelector<HTMLButtonElement>('[aria-expanded]')!;
    click(open);
    expect(document.querySelector('pre.license')?.textContent).toContain('not available');
  });
});
