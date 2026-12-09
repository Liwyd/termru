// @vitest-environment jsdom
/**
 * Account & Sync on Android. Signed out it is a sign-in form in cards (nothing
 * is sent while it is invalid); signed in it shows the account and what is
 * true about the sync, the devices of the account (rename, sign out), the
 * conflicts, Sign out and Delete account.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '../notify.svelte';
import { overlaysSettled } from '../overlay-history';
import { hosts } from '../stores/hosts.svelte';
import { network } from '../stores/network.svelte';
import { route } from '../stores/route.svelte';
import { sync } from '../stores/sync.svelte';
import { click, findButton, newTarget, stubBrowserApis, type } from '../test-support/dom';
import { answers, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import type { ConflictView, DeviceView, SyncStatus } from '../types';
import MobileSync from './MobileSync.svelte';

const opener = vi.hoisted(() => ({ openUrl: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('@tauri-apps/plugin-opener', () => opener);
vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

function status(over: Partial<SyncStatus> = {}): SyncStatus {
  return {
    settings: {
      server_url: 'https://sync.example.com',
      email: 'mira.k@example.com',
      device_name: 'Pixel 9',
      device_id: 'device-this',
    },
    signed_in: true,
    pending: 0,
    conflicts: 0,
    cursor: 5,
    last_sync_at: new Date(Date.now() - 2 * 60_000).toISOString(),
    last_error: null,
    ...over,
  };
}

const signedOut = (): SyncStatus =>
  status({
    signed_in: false,
    last_sync_at: null,
    settings: { server_url: '', email: '', device_name: 'Pixel 9', device_id: 'device-this' },
  });

const devices: DeviceView[] = [
  {
    id: 'device-this',
    name: 'Pixel 9',
    created_at: '2026-11-01T00:00:00Z',
    revoked_at: null,
    last_seen_at: new Date().toISOString(),
    current: true,
  },
  {
    id: 'device-desk',
    name: 'Fedora desktop',
    created_at: '2026-11-01T00:00:00Z',
    revoked_at: null,
    last_seen_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    current: false,
  },
];

const conflict: ConflictView = {
  record_id: 'h1',
  kind: 'host',
  server_rev: 9,
  observed_at: '2026-01-01T00:00:00Z',
  local: { id: 'h1', name: 'staging', address: '10.0.0.1', port: 22, updated_at: 'a' },
  remote: { id: 'h1', name: 'staging', address: '10.0.0.9', port: 22, updated_at: 'b' },
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

beforeEach(() => {
  resetTauriMock();
  opener.openUrl.mockReset().mockResolvedValue();
  stubBrowserApis();
  notices.reset();
  network.online = true;
  hosts.hosts = [];
  hosts.identities = [];
  sync.status = null;
  sync.conflicts = [];
  sync.devices = [];
  sync.devicesLoaded = false;
  sync.error = null;
  sync.deleteError = null;
  route.route = 'sync';
  window.history.replaceState({}, '', '/#sync');
  target = newTarget();
});

afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  target.remove();
  await overlaysSettled();
});

async function start(
  next: SyncStatus,
  extra: { conflicts?: ConflictView[]; devices?: DeviceView[] } = {},
): Promise<void> {
  answers.set('sync_status', next);
  answers.set('sync_conflicts', extra.conflicts ?? []);
  answers.set('sync_devices', extra.devices ?? devices);
  app = mount(MobileSync, { target });
  flushSync();
  await vi.waitFor(() => expect(callsOf('sync_status').length).toBeGreaterThan(0));
  await vi.waitFor(() =>
    expect(target.textContent).toContain(next.signed_in ? 'Delete account' : 'Sign in'),
  );
}

function field(id: string): HTMLInputElement {
  return target.querySelector<HTMLInputElement>(`#${id}`)!;
}

/** The submit button that belongs to a form by its `form` attribute. */
function submit(button: HTMLButtonElement): void {
  const form = document.getElementById(button.getAttribute('form') ?? '') ?? button.form;
  form?.dispatchEvent(
    new SubmitEvent('submit', { submitter: button, bubbles: true, cancelable: true }),
  );
  flushSync();
}

function row(title: string): HTMLButtonElement {
  const found = Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.querySelector('.t')?.textContent?.trim() === title,
  );
  if (!found) throw new Error(`row "${title}" not found`);
  return found;
}

/** A button in the open sheet or dialog. */
function inSheet(label: string): HTMLButtonElement {
  const found = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role$="dialog"] button'),
  ).find((candidate) => candidate.textContent?.trim().startsWith(label));
  if (!found) throw new Error(`"${label}" not found in a sheet`);
  return found;
}

describe('signed out', () => {
  it('is the sign-in form with the button where the thumb is, and says what sync is', async () => {
    await start(signedOut());
    expect(target.textContent).toContain('you point it at a server you run yourself');
    for (const id of ['ms-server', 'ms-email', 'ms-password', 'ms-device']) {
      expect(field(id)).not.toBeNull();
    }
    expect(field('ms-password').type).toBe('password');
    expect(field('ms-password').getAttribute('autocomplete')).toBe('current-password');
    expect(target.textContent).not.toContain('Sync now');
    // The button sits in the sticky foot, linked to the form.
    const button = target.querySelector<HTMLButtonElement>('.foot button[type="submit"]')!;
    expect(button.getAttribute('form')).toBe('ms-form');
  });

  it('explains a bad address next to its field and sends nothing', async () => {
    await start(signedOut());
    type(field('ms-server'), 'sync.example.com');
    field('ms-server').dispatchEvent(new FocusEvent('blur'));
    flushSync();
    expect(target.textContent).toContain('Enter a full address, such as https://sync.example.com.');
    submit(target.querySelector<HTMLButtonElement>('.foot button[type="submit"]')!);
    expect(callsOf('sync_sign_in')).toHaveLength(0);
    expect(target.textContent).toContain('Email or username is required.');
    expect(target.textContent).toContain('Password is required.');
  });

  it('accepts plain http and warns that it is not encrypted', async () => {
    await start(signedOut());
    type(field('ms-server'), 'http://192.168.1.10:8787');
    field('ms-server').dispatchEvent(new FocusEvent('blur'));
    flushSync();
    expect(field('ms-server').getAttribute('aria-invalid')).toBeNull();
    expect(target.textContent).toContain('Plain http is not encrypted');
  });

  it('signs in with a username that has no @', async () => {
    await start(signedOut());
    answers.set('sync_sign_in', status());
    type(field('ms-server'), 'http://192.168.1.10:8787');
    type(field('ms-email'), 'mira');
    type(field('ms-password'), 'four');
    submit(target.querySelector<HTMLButtonElement>('.foot button[type="submit"]')!);
    await vi.waitFor(() => expect(callsOf('sync_sign_in')).toHaveLength(1));
    expect(callsOf('sync_sign_in')[0].args).toEqual({
      serverUrl: 'http://192.168.1.10:8787',
      email: 'mira',
      password: 'four',
      deviceName: 'Pixel 9',
    });
  });

  it('signs in with the typed values and forgets the password', async () => {
    await start(signedOut());
    answers.set('sync_sign_in', status());
    type(field('ms-server'), 'https://sync.example.com');
    type(field('ms-email'), 'mira.k@example.com');
    type(field('ms-password'), 'correct horse');
    submit(target.querySelector<HTMLButtonElement>('.foot button[type="submit"]')!);
    await vi.waitFor(() => expect(callsOf('sync_sign_in')).toHaveLength(1));
    expect(callsOf('sync_sign_in')[0].args).toEqual({
      serverUrl: 'https://sync.example.com',
      email: 'mira.k@example.com',
      password: 'correct horse',
      deviceName: 'Pixel 9',
    });
    await vi.waitFor(() => expect(notices.visible.map((n) => n.key)).toContain('sync.signed-in'));
    expect(JSON.stringify(notices.visible)).not.toContain('correct horse');
  });

  it('shows the server’s refusal under the form', async () => {
    await start(signedOut());
    failures.set('sync_sign_in', 'the sync server refused the request: wrong password');
    type(field('ms-server'), 'https://sync.example.com');
    type(field('ms-email'), 'mira.k@example.com');
    type(field('ms-password'), 'nope');
    submit(target.querySelector<HTMLButtonElement>('.foot button[type="submit"]')!);
    await vi.waitFor(() =>
      expect(target.querySelector('[role="alert"]')?.textContent).toContain('wrong password'),
    );
  });

  it('opens the self-hosting guide in the browser', async () => {
    await start(signedOut());
    click(row('How to run a sync server'));
    expect(opener.openUrl).toHaveBeenCalledOnce();
    expect(opener.openUrl.mock.calls[0][0]).toMatch(/^https:\/\/github\.com\/Liwyd\/termru\//);
  });
});

describe('signed in', () => {
  it('shows the account, what is true, and the counts', async () => {
    hosts.hosts = [{ id: 'a' }, { id: 'b' }] as never;
    await start(status());
    const text = target.textContent ?? '';
    expect(text).toContain('mira.k@example.com');
    expect(text).toContain('sync.example.com');
    expect(text).toContain('All synced');
    expect(text).toContain('Last sync 2 min ago');
    expect(text).toContain('2 hosts, 0 keys');
    expect(text).not.toContain('Sync is off');
  });

  it('runs a sync from the hero button, and says offline when there is no network', async () => {
    answers.set('sync_now', { pushed: 1, pulled: 0, applied: 0, conflicts: 0, cursor: 6 });
    await start(status());
    click(findButton(target, 'Sync now'));
    await vi.waitFor(() => expect(callsOf('sync_now')).toHaveLength(1));
    await vi.waitFor(() => expect(findButton(target, 'Sync now').disabled).toBe(false));

    network.online = false;
    flushSync();
    expect(findButton(target, 'Sync now').disabled).toBe(true);
    expect(target.textContent).toContain('Offline');
    expect(target.textContent).toContain('Local work and SSH sessions keep running.');
  });

  it('says the last cycle failed, with the reason', async () => {
    await start(status({ last_error: 'the sync server is unreachable' }));
    expect(target.textContent).toContain('Sync failed');
    expect(target.querySelector('[role="alert"]')?.textContent).toBe(
      'the sync server is unreachable',
    );
  });

  it('lists the devices with this one marked', async () => {
    await start(status());
    await vi.waitFor(() => expect(target.textContent).toContain('Fedora desktop'));
    expect(target.textContent).toContain('This device');
    expect(target.textContent).toContain('Active now');
    expect(target.textContent).toContain('Last seen 3 h ago');
  });

  it('renames a device', async () => {
    await start(status());
    await vi.waitFor(() => expect(target.textContent).toContain('Fedora desktop'));
    click(row('Fedora desktop'));
    await vi.waitFor(() => expect(inSheet('Rename')).toBeTruthy());
    click(inSheet('Rename'));
    const input = await vi.waitFor(() => {
      const el = document.getElementById('ms-rename') as HTMLInputElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    expect(input.value).toBe('Fedora desktop');
    type(input, '');
    submit(inSheet('Save'));
    expect(callsOf('sync_rename_device')).toHaveLength(0);
    expect(document.body.textContent).toContain('Enter a name.');
    type(input, 'Work laptop');
    submit(inSheet('Save'));
    await vi.waitFor(() => expect(callsOf('sync_rename_device')).toHaveLength(1));
    expect(callsOf('sync_rename_device')[0].args).toEqual({
      deviceId: 'device-desk',
      name: 'Work laptop',
    });
  });

  it('signs another device out after a question, and never offers it for this one', async () => {
    await start(status());
    await vi.waitFor(() => expect(target.textContent).toContain('Pixel 9'));
    click(row('Pixel 9'));
    await vi.waitFor(() => expect(inSheet('Rename')).toBeTruthy());
    expect(() => inSheet('Sign out this device')).toThrow();
    // Close that sheet and open the other device's.
    window.history.back();
    await overlaysSettled();
    await vi.waitFor(() => expect(document.querySelector('[role$="dialog"]')).toBeNull());

    click(row('Fedora desktop'));
    await vi.waitFor(() => expect(inSheet('Sign out this device')).toBeTruthy());
    click(inSheet('Sign out this device'));
    await vi.waitFor(() => expect(inSheet('Sign out device')).toBeTruthy());
    expect(callsOf('sync_revoke_device')).toHaveLength(0);
    click(inSheet('Sign out device'));
    await vi.waitFor(() => expect(callsOf('sync_revoke_device')).toHaveLength(1));
    expect(callsOf('sync_revoke_device')[0].args).toEqual({ deviceId: 'device-desk' });
  });

  it('says why the devices could not be read, and tries again', async () => {
    failures.set('sync_devices', 'the sync server is unreachable');
    await start(status());
    await vi.waitFor(() => expect(target.textContent).toContain('the sync server is unreachable'));
    failures.delete('sync_devices');
    click(findButton(target, 'Try again'));
    await vi.waitFor(() => expect(target.textContent).toContain('Fedora desktop'));
  });

  it('lists the conflicts with only the fields that differ, and resolves them', async () => {
    await start(status({ conflicts: 1 }), { conflicts: [conflict] });
    const text = target.textContent ?? '';
    expect(text).toContain('1 conflict to decide');
    expect(text).toContain('staging');
    expect(text).toContain('10.0.0.1');
    expect(text).toContain('10.0.0.9');
    expect(text).not.toContain('port');
    click(findButton(target, 'Keep this device’s copy'));
    await vi.waitFor(() => expect(callsOf('sync_resolve_conflict')).toHaveLength(1));
    expect(callsOf('sync_resolve_conflict')[0].args).toEqual({ recordId: 'h1', keepLocal: true });
  });

  it('signs out', async () => {
    await start(status());
    click(row('Sign out'));
    await vi.waitFor(() => expect(callsOf('sync_sign_out')).toHaveLength(1));
  });

  it('opens the form to change the server or account, and hides it again', async () => {
    await start(status());
    expect(field('ms-server')).toBeNull();
    click(row('Change server or account'));
    expect(field('ms-server').value).toBe('https://sync.example.com');
    click(row('Hide the form'));
    expect(field('ms-server')).toBeNull();
  });
});

describe('deleting the account', () => {
  async function ask(): Promise<HTMLInputElement> {
    click(findButton(target, 'Delete account…'));
    return vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>(
        '[role$="dialog"] input[type="password"]',
      );
      expect(input).not.toBeNull();
      return input!;
    });
  }

  it('is a danger card that says what goes and what stays', async () => {
    await start(status());
    const card = target.querySelector('.m-card.danger')!;
    const words = card.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(words).toContain('Permanently removes your account');
    expect(words).toContain('Data stored on your devices stays.');
  });

  it('asks for the password, keeps the account when it is wrong, and deletes with the right one', async () => {
    await start(status(), { conflicts: [] });
    const input = await ask();
    expect(input.getAttribute('autocomplete')).toBe('current-password');
    expect(inSheet('Delete account').disabled).toBe(true);
    expect(callsOf('sync_delete_account')).toHaveLength(0);

    failures.set(
      'sync_delete_account',
      'the sync server refused the request: the password is not correct',
    );
    type(input, 'wrong');
    click(inSheet('Delete account'));
    await vi.waitFor(() =>
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        'the password is not correct',
      ),
    );
    expect(sync.signedIn).toBe(true);

    failures.delete('sync_delete_account');
    answers.set('sync_delete_account', signedOut());
    type(input, 'right');
    click(inSheet('Delete account'));
    await vi.waitFor(() => expect(callsOf('sync_delete_account')).toHaveLength(2));
    expect(callsOf('sync_delete_account')[1].args).toEqual({ password: 'right' });
    await vi.waitFor(() => expect(sync.signedIn).toBe(false));
    await vi.waitFor(() =>
      expect(notices.visible.map((n) => n.key)).toContain('sync.account-deleted'),
    );
    // The page is the sign-in form again; no host was touched.
    await vi.waitFor(() => expect(target.textContent).toContain('Sync your library'));
    expect(callsOf('host_delete')).toHaveLength(0);
  });

  it('cannot be asked for while offline', async () => {
    await start(status());
    network.online = false;
    flushSync();
    expect(findButton(target, 'Delete account…').disabled).toBe(true);
  });
});
