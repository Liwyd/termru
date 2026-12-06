// @vitest-environment jsdom
/**
 * The Android Settings: the list, and the pages one level down. Every change
 * is applied and saved at once; an enumeration is picked from a sheet, a number
 * is a stepper or a field that is checked when it is left, a boolean is a
 * switch. Nothing the old tabbed settings offered is gone.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '../notify.svelte';
import { overlaysSettled } from '../overlay-history';
import { hosts } from '../stores/hosts.svelte';
import { defaultPrefs, prefs } from '../stores/prefs.svelte';
import { route } from '../stores/route.svelte';
import { sync } from '../stores/sync.svelte';
import { click, newTarget, stubBrowserApis, type } from '../test-support/dom';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import type { Preferences, SyncStatus } from '../types';
import { PRIVACY_POLICY_URL } from './links';
import SettingsPage from './SettingsPage.svelte';
import { settingsUi } from './settings-ui.svelte';

// The opener plugin, as the seam (`ipc-backend.ts`) imports it.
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
  answers.set('prefs_set', null);
  prefs.prefs = defaultPrefs();
  hosts.groups = [];
  hosts.hosts = [];
  sync.status = null;
  notices.reset();
  route.route = 'preferences';
  window.history.replaceState({}, '', '/#preferences');
  target = newTarget();
  app = mount(SettingsPage, { target });
  flushSync();
});

afterEach(async () => {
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

/** A switch by its title. */
function toggle(title: string): HTMLButtonElement {
  const found = Array.from(target.querySelectorAll<HTMLButtonElement>('[role="switch"]')).find(
    (candidate) => candidate.querySelector('.t')?.textContent?.trim() === title,
  );
  if (!found) throw new Error(`switch "${title}" not found`);
  return found;
}

/** An option of the open sheet. */
function option(label: string): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]')).find(
    (candidate) => candidate.textContent?.trim().startsWith(label),
  );
  if (!found) throw new Error(`option "${label}" not found`);
  return found;
}

/** The preferences of the last save. */
function saved(): Preferences {
  const last = callsOf('prefs_set').at(-1);
  return last?.args?.prefs as Preferences;
}

async function openPage(title: string): Promise<void> {
  click(row(title));
  await vi.waitFor(() => expect(target.querySelector('.over')).not.toBeNull());
}

describe('the list', () => {
  it('has a line under every row, and Privacy opens outside the app', async () => {
    const text = target.textContent ?? '';
    for (const word of [
      'Account & Sync',
      'Not signed in',
      'Library',
      '0 folders · 0 hosts',
      'Appearance',
      'Obsidian · Dark',
      'Terminal',
      'Geist Mono 13 · 10,000 lines',
      'Keyboard',
      'Motion & accessibility',
      'Follows the system',
      'Privacy',
      'About',
    ]) {
      expect(text).toContain(word);
    }
    await vi.waitFor(() => expect(target.textContent).toContain('Version 0.6.0'));
    expect(target.textContent).toContain('Termru 0.6.0');
    click(row('Privacy'));
    await vi.waitFor(() =>
      expect(opener.openUrl).toHaveBeenCalledExactlyOnceWith(PRIVACY_POLICY_URL),
    );
  });

  it('says the state of the sync as it is', () => {
    const status: SyncStatus = {
      settings: { server_url: 'https://s.test', email: 'a@b.co', device_name: 'x', device_id: 'd' },
      signed_in: true,
      pending: 0,
      conflicts: 0,
      cursor: 1,
      last_sync_at: new Date().toISOString(),
      last_error: null,
    };
    sync.status = status;
    flushSync();
    expect(target.textContent).toContain('Synced just now');
    sync.status = { ...status, last_error: 'refused' };
    flushSync();
    expect(target.textContent).toContain('Last sync failed');
  });

  it('shows the library as the folders and hosts it holds', () => {
    hosts.groups = [
      {
        id: 'g1',
        name: 'Prod',
        parent_id: null,
        sort_order: 0,
        created_at: '',
        updated_at: '',
        deleted: false,
      },
    ];
    flushSync();
    expect(target.textContent).toContain('1 folder · 0 hosts');
  });
});

describe('Appearance', () => {
  it('picks the theme from a sheet and saves it at once', async () => {
    await openPage('Appearance');
    expect(target.querySelector('[data-testid="preview-screen"]')).not.toBeNull();
    click(row('Theme'));
    await vi.waitFor(() => expect(option('Light')).toBeTruthy());
    expect(option('Dark').getAttribute('aria-checked')).toBe('true');
    click(option('Light'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().theme).toBe('light');
    expect(row('Theme').textContent).toContain('Light');
  });

  it('steps the size, and refuses a typed one out of range without saving it', async () => {
    await openPage('Appearance');
    click(target.querySelector('[aria-label="Increase size"]')!);
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.font_size).toBe(14);

    const field = target.querySelectorAll<HTMLInputElement>('input.n')[0];
    type(field, '99');
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      'Size is a whole number from 6 to 72.',
    );
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(callsOf('prefs_set')).toHaveLength(1);
    expect(prefs.prefs.terminal.font_size).toBe(14);

    type(field, '16');
    expect(target.querySelector('[role="alert"]')).toBeNull();
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(2));
    expect(saved().terminal.font_size).toBe(16);
  });

  it('does not step past the ends', async () => {
    prefs.prefs = { ...defaultPrefs(), terminal: { ...defaultPrefs().terminal, font_size: 6 } };
    await openPage('Appearance');
    expect(target.querySelector<HTMLButtonElement>('[aria-label="Decrease size"]')!.disabled).toBe(
      true,
    );
  });

  it('steps the line height by a twentieth', async () => {
    await openPage('Appearance');
    click(target.querySelector('[aria-label="Increase line height"]')!);
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.line_height).toBe(1.35);
  });

  it('asks for a CSS font list after Other…, and checks it', async () => {
    await openPage('Appearance');
    click(row('Font family'));
    await vi.waitFor(() => expect(option('Other…')).toBeTruthy());
    click(option('Other…'));
    const field = await vi.waitFor(() => {
      const input = target.querySelector<HTMLInputElement>('#ap-font-custom');
      expect(input).not.toBeNull();
      return input!;
    });
    type(field, 'a'.repeat(129));
    expect(target.textContent).toContain('Font family must be at most 128 characters.');
    expect(callsOf('prefs_set')).toHaveLength(0);
    type(field, 'Iosevka, monospace');
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.font_family).toBe('Iosevka, monospace');
  });

  it('picks a listed font', async () => {
    await openPage('Appearance');
    click(row('Font family'));
    await vi.waitFor(() => expect(option('IBM Plex Mono')).toBeTruthy());
    click(option('IBM Plex Mono'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.font_family).toBe('IBM Plex Mono, monospace');
  });

  it('goes back to the list with the arrow', async () => {
    await openPage('Appearance');
    click(target.querySelector('[aria-label="Back"]')!);
    expect(settingsUi.page).toBeNull();
    expect(target.querySelector('.over')).toBeNull();
  });
});

describe('Terminal', () => {
  it('picks the cursor shape, and switches the blink', async () => {
    await openPage('Terminal');
    click(row('Cursor shape'));
    await vi.waitFor(() => expect(option('Bar')).toBeTruthy());
    click(option('Bar'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.cursor_style).toBe('bar');

    const blink = toggle('Cursor blink');
    expect(blink.getAttribute('aria-checked')).toBe('true');
    click(blink);
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(2));
    expect(saved().terminal.cursor_blink).toBe(false);
    expect(toggle('Cursor blink').getAttribute('aria-checked')).toBe('false');
  });

  it('checks the scrollback when it is left', async () => {
    await openPage('Terminal');
    const field = target.querySelector<HTMLInputElement>('input.n')!;
    expect(field.value).toBe('10,000');
    type(field, '500');
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      'Scrollback is a whole number from 1,000 to 1,000,000 lines.',
    );
    expect(callsOf('prefs_set')).toHaveLength(0);
    type(field, '25,000');
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.scrollback).toBe(25_000);
    expect(field.value).toBe('25,000');
  });
});

describe('Keyboard', () => {
  it('switches copy on select and the multi-line paste question', async () => {
    await openPage('Keyboard');
    click(toggle('Copy on select'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().terminal.copy_on_select).toBe(true);
    click(toggle('Confirm multi-line paste'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(2));
    expect(saved().terminal.confirm_multiline_paste).toBe(false);
  });

  it('describes the extra keys, which have no setting', async () => {
    await openPage('Keyboard');
    expect(target.textContent).toContain('Esc, Tab, Ctrl, Alt and the arrows');
  });
});

describe('Motion & accessibility', () => {
  it('picks the motion, and switches the focus ring and the notices', async () => {
    await openPage('Motion & accessibility');
    click(row('Reduce motion'));
    await vi.waitFor(() => expect(option('Reduce')).toBeTruthy());
    click(option('Reduce'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(saved().reduced_motion).toBe('on');

    click(toggle('High-visibility focus'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(2));
    expect(saved().focus_visibility).toBe(true);

    click(toggle('Routine notices'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(3));
    expect(saved().routine_notices).toBe(false);
  });

  it('previews a notice', async () => {
    await openPage('Motion & accessibility');
    click(row('Preview notice'));
    expect(notices.visible.map((notice) => notice.key)).toContain('prefs.preview');
  });
});

describe('a refused save', () => {
  it('shows what is really saved and says why', async () => {
    answers.set('prefs_set', () => {
      throw new Error('disk full');
    });
    answers.set('prefs_get', defaultPrefs());
    await openPage('Terminal');
    click(toggle('Cursor blink'));
    await vi.waitFor(() =>
      expect(notices.visible.map((n) => n.key)).toContain('prefs.save-failed'),
    );
    await vi.waitFor(() =>
      expect(toggle('Cursor blink').getAttribute('aria-checked')).toBe('true'),
    );
  });
});
