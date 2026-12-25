// @vitest-environment jsdom
/**
 * The Sync page: a real routed page. Signed out it is the sign-in form
 * (validated on blur, nothing sent while it is invalid); signed in it shows
 * the status in words, the conflicts to decide, this device and the account.
 * The status says what is true, including offline.
 */

import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SyncPage from './SyncPage.svelte';
import { notices } from '../notify.svelte';
import { network } from '../stores/network.svelte';
import { sync } from '../stores/sync.svelte';
import { click, findButton, newTarget, stubBrowserApis, type } from '../test-support/dom';
import { noticeText } from '../test-support/notices';
import { answers, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import type { ConflictView, SyncStatus } from '../types';

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    bus.handlers.set(name, handler);
    return () => bus.handlers.delete(name);
  },
}));

function status(over: Partial<SyncStatus> = {}): SyncStatus {
  return {
    settings: {
      server_url: 'https://sync.example.com',
      email: 'ops@example.com',
      device_name: 'workstation',
      device_id: 'device-1234',
    },
    signed_in: true,
    pending: 0,
    conflicts: 0,
    cursor: 5,
    last_sync_at: new Date().toISOString(),
    last_error: null,
    ...over,
  };
}

const signedOut = (): SyncStatus =>
  status({
    signed_in: false,
    last_sync_at: null,
    settings: { server_url: '', email: '', device_name: 'workstation', device_id: 'device-1234' },
  });

function conflict(over: Partial<ConflictView> = {}): ConflictView {
  return {
    record_id: 'h1',
    kind: 'host',
    server_rev: 9,
    observed_at: '2026-01-01T00:00:00Z',
    local: { id: 'h1', name: 'staging', address: '10.0.0.1', port: 22, updated_at: 'a' },
    remote: { id: 'h1', name: 'staging', address: '10.0.0.9', port: 22, updated_at: 'b' },
    ...over,
  };
}

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function give(next: SyncStatus, conflicts: ConflictView[] = []): void {
  answers.set('sync_status', next);
  answers.set('sync_conflicts', conflicts);
}

async function mountPage(): Promise<void> {
  component = mount(SyncPage, { target });
  flushSync();
  await vi.waitFor(() => expect(callsOf('sync_status').length).toBeGreaterThan(0));
  await tick();
  await vi.waitFor(() => expect(sync.loading).toBe(false));
  flushSync();
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const text = () => target.textContent ?? '';

beforeEach(() => {
  resetTauriMock();
  stubBrowserApis();
  notices.reset();
  bus.handlers.clear();
  sync.status = null;
  sync.conflicts = [];
  sync.error = null;
  sync.busy = false;
  network.online = true;
  target = newTarget();
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  target.remove();
  document.body.replaceChildren();
});

describe('the page anatomy', () => {
  it('has a one-line header: the title and, signed in, the one primary action', async () => {
    give(status());
    await mountPage();
    expect(target.querySelector('.crumbs, nav[aria-label="Breadcrumb"], .description')).toBeNull();
    expect(target.querySelector('header.head h1')?.textContent).toBe('Sync');
    const primary = target.querySelectorAll('header.head button.primary');
    expect(Array.from(primary).map((button) => button.textContent?.trim())).toEqual(['Sync now']);
  });

  it('is a work page on the white surface, not a wrapper around a modal', async () => {
    give(status());
    await mountPage();
    expect(target.querySelector('.workpage')).not.toBeNull();
    expect(target.querySelector('[role="dialog"], .backdrop')).toBeNull();
  });
});

describe('signed out', () => {
  beforeEach(() => give(signedOut()));

  it('is the sign-in form, with no Sync now', async () => {
    await mountPage();
    expect(findButton(target, 'Sign in')).toBeTruthy();
    expect(text()).not.toContain('Sync now');
    expect(field('sync-server')).not.toBeNull();
    expect(field('sync-email')).not.toBeNull();
    expect(field('sync-password').type).toBe('password');
    expect(field('sync-device').value).toBe('workstation');
    expect(text()).toContain('Sync is off');
    // Said once: no second sentence for the same thing.
    expect(text().match(/saved on this device only|stay on this device/g)).toHaveLength(1);
    expect(text()).not.toContain('Passwords and keys are never uploaded');
    expect(text()).not.toContain('to keep hosts, folders and preferences in step');
  });

  it('explains a bad server address on blur, next to the field', async () => {
    await mountPage();
    type(field('sync-server'), 'sync.example.com');
    field('sync-server').dispatchEvent(new FocusEvent('blur'));
    flushSync();
    expect(field('sync-server').getAttribute('aria-invalid')).toBe('true');
    const message = document.getElementById(
      field('sync-server').getAttribute('aria-describedby') ?? '',
    );
    expect(message?.textContent).toContain('Enter a full address');
  });

  it('accepts plain http for a self-hosted server and warns that it is not encrypted', async () => {
    await mountPage();
    type(field('sync-server'), 'http://192.168.1.10:8787');
    field('sync-server').dispatchEvent(new FocusEvent('blur'));
    flushSync();
    expect(field('sync-server').getAttribute('aria-invalid')).toBeNull();
    expect(text()).toContain('Plain http is not encrypted');
  });

  it('sends nothing while the form is invalid, and focuses the first bad field', async () => {
    await mountPage();
    click(findButton(target, 'Sign in'));
    target
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    flushSync();
    expect(callsOf('sync_sign_in')).toHaveLength(0);
    expect(document.activeElement).toBe(field('sync-server'));
    expect(field('sync-email').getAttribute('aria-invalid')).toBe('true');
    expect(field('sync-password').getAttribute('aria-invalid')).toBe('true');
  });

  it('signs in with the typed values, then forgets the password', async () => {
    answers.set('sync_sign_in', status());
    await mountPage();
    type(field('sync-server'), 'https://sync.example.com/');
    type(field('sync-email'), 'ops@example.com');
    type(field('sync-password'), 'correct horse');
    type(field('sync-device'), 'laptop');
    target
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(callsOf('sync_sign_in')).toHaveLength(1));
    expect(callsOf('sync_sign_in')[0].args).toEqual({
      serverUrl: 'https://sync.example.com/',
      email: 'ops@example.com',
      password: 'correct horse',
      deviceName: 'laptop',
    });
    await vi.waitFor(() => expect(notices.visible.map((n) => n.key)).toContain('sync.signed-in'));
    // The password never lands in a notice.
    expect(JSON.stringify(notices.visible)).not.toContain('correct horse');
    expect(field('sync-password')?.value ?? '').toBe('');
  });

  it('signs in with a username that has no @', async () => {
    answers.set('sync_sign_in', status());
    await mountPage();
    type(field('sync-server'), 'http://192.168.1.10:8787');
    type(field('sync-email'), 'ops');
    type(field('sync-password'), 'four');
    target
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(callsOf('sync_sign_in')).toHaveLength(1));
    expect(callsOf('sync_sign_in')[0].args).toEqual({
      serverUrl: 'http://192.168.1.10:8787',
      email: 'ops',
      password: 'four',
      deviceName: 'workstation',
    });
  });

  it('shows the server’s refusal under the form and in a notice', async () => {
    failures.set('sync_sign_in', 'invalid credentials');
    await mountPage();
    type(field('sync-server'), 'https://sync.example.com');
    type(field('sync-email'), 'ops@example.com');
    type(field('sync-password'), 'nope');
    target
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(target.querySelector('.problem')?.textContent).toContain('invalid'),
    );
    expect(target.querySelector('.problem')?.getAttribute('role')).toBe('alert');
    expect(notices.visible[0].kind).toBe('error');
  });

  it('keeps what was typed when the status is read again', async () => {
    await mountPage();
    type(field('sync-server'), 'https://typed.example.com');
    sync.status = {
      ...signedOut(),
      settings: {
        server_url: 'https://stored.example.com',
        email: 's@x.io',
        device_name: 'd',
        device_id: '1',
      },
    };
    flushSync();
    expect(field('sync-server').value).toBe('https://typed.example.com');
  });
});

describe('signed in: the status', () => {
  it('says up to date, with a glyph and words, and shows server, account and device', async () => {
    give(status());
    await mountPage();
    const line = target.querySelector('.status');
    expect(line?.getAttribute('role')).toBe('status');
    expect(line?.textContent).toContain('Up to date');
    expect(line?.querySelector('.glyph')).not.toBeNull();
    expect(text()).toContain('https://sync.example.com');
    expect(text()).toContain('ops@example.com');
    expect(text()).toContain('workstation');
    // The device ID is the start of the UUID, with Copy for all of it.
    expect(text()).toContain('device-1…');
    expect(target.querySelector('.device-id')?.getAttribute('title')).toBe('device-1234');
    expect(text()).toContain('Today,');
  });

  it('copies the whole device ID, and says so', async () => {
    give(status());
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => void written.push(text) },
      configurable: true,
    });
    await mountPage();
    click(target.querySelector('button[aria-label="Copy the device ID"]') as HTMLElement);
    await vi.waitFor(() => expect(written).toEqual(['device-1234']));
    await vi.waitFor(() => expect(noticeText(notices.visible.at(-1))).toBe('Device ID copied'));
  });

  it('counts the changes waiting', async () => {
    give(status({ pending: 3 }));
    await mountPage();
    expect(target.querySelector('.status')?.textContent).toContain('3 changes waiting');
  });

  it('says the last cycle failed, with the reason', async () => {
    give(status({ last_error: 'could not reach the server' }));
    await mountPage();
    const line = target.querySelector('.status');
    expect(line?.classList.contains('failed')).toBe(true);
    expect(line?.textContent).toContain('Last sync failed');
    expect(line?.textContent).toContain('could not reach the server');
  });

  it('says how many conflicts need a decision', async () => {
    give(status({ conflicts: 1 }), [conflict()]);
    await mountPage();
    expect(target.querySelector('.status')?.textContent).toContain('1 conflict to decide');
  });

  it('says Sync offline with the last known state, and that SSH keeps running', async () => {
    give(status());
    await mountPage();
    network.online = false;
    flushSync();
    const line = target.querySelector('.status');
    expect(line?.textContent).toContain('Sync offline');
    expect(line?.textContent).toContain('Last known state');
    expect(line?.textContent).toContain('SSH sessions keep running');
    // Sync now is there, and says why it cannot run.
    const button = findButton(target, 'Sync now');
    expect(button.disabled).toBe(true);
    expect(button.title).toContain('Offline');
  });

  it('shows Never when nothing has synced yet', async () => {
    give(status({ last_sync_at: null }));
    await mountPage();
    expect(text()).toContain('Never');
  });
});

describe('signed in: actions', () => {
  it('runs a sync and reports it in a notice', async () => {
    give(status({ pending: 2 }));
    answers.set('sync_now', { pushed: 2, pulled: 1, applied: 1, conflicts: 0, cursor: 6 });
    await mountPage();
    click(findButton(target, 'Sync now'));
    await vi.waitFor(() => expect(callsOf('sync_now')).toHaveLength(1));
    await vi.waitFor(() => expect(notices.visible.map((n) => n.key)).toContain('sync.synced'));
    expect(noticeText(notices.visible[0])).toContain('2 sent · 1 received · 0 conflicts');
  });

  it('offers a retry in the notice when a sync fails', async () => {
    give(status());
    failures.set('sync_now', 'connection refused');
    await mountPage();
    click(findButton(target, 'Sync now'));
    await vi.waitFor(() => expect(notices.visible).toHaveLength(1));
    expect(notices.visible[0].kind).toBe('error');
    expect(notices.visible[0].action?.id).toBe('retry-sync');
  });

  it('signs out', async () => {
    give(status());
    await mountPage();
    click(findButton(target, 'Sign out'));
    await vi.waitFor(() => expect(callsOf('sync_sign_out')).toHaveLength(1));
  });

  it('opens the form to change the server or account, and hides it again', async () => {
    give(status());
    await mountPage();
    expect(field('sync-server')).toBeNull();
    const toggle = findButton(target, 'Change server or account');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    click(toggle);
    expect(field('sync-server').value).toBe('https://sync.example.com');
    expect(field('sync-email').value).toBe('ops@example.com');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    click(findButton(target, 'Cancel'));
    expect(field('sync-server')).toBeNull();
  });
});

describe('signed in: conflicts', () => {
  it('lists each record with only the fields that differ', async () => {
    give(status({ conflicts: 1 }), [conflict()]);
    await mountPage();
    const section = target.querySelector('.conflicts') as HTMLElement;
    expect(section.textContent).toContain('staging');
    const rows = Array.from(section.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('address');
    expect(rows[0].textContent).toContain('10.0.0.1');
    expect(rows[0].textContent).toContain('10.0.0.9');
    // Bookkeeping fields are not a difference.
    expect(section.textContent).not.toContain('updated_at');
  });

  it('resolves for the server’s copy or this device’s copy', async () => {
    give(status({ conflicts: 2 }), [conflict(), conflict({ record_id: 'h2' })]);
    await mountPage();
    const buttons = target.querySelectorAll('.conflicts li');
    click(findButton(buttons[0] as HTMLElement, 'Take the server’s copy'));
    await vi.waitFor(() => expect(callsOf('sync_resolve_conflict')).toHaveLength(1));
    expect(callsOf('sync_resolve_conflict')[0].args).toEqual({
      recordId: 'h1',
      keepLocal: false,
    });
    click(findButton(buttons[1] as HTMLElement, 'Keep this device’s copy'));
    await vi.waitFor(() => expect(callsOf('sync_resolve_conflict')).toHaveLength(2));
    expect(callsOf('sync_resolve_conflict')[1].args).toEqual({ recordId: 'h2', keepLocal: true });
  });

  it('says so when one side was deleted', async () => {
    give(status({ conflicts: 1 }), [conflict({ remote: null })]);
    await mountPage();
    expect(target.querySelector('.conflicts')?.textContent).toContain('Deleted on the server');
  });

  it('shows no conflicts section when there are none', async () => {
    give(status());
    await mountPage();
    expect(target.querySelector('.conflicts')).toBeNull();
  });

  it('shows a record name as plain text', async () => {
    give(status({ conflicts: 1 }), [
      conflict({
        local: { name: '<img src=x onerror=alert(1)>', a: 1 },
        remote: { name: 'x', a: 2 },
      }),
    ]);
    await mountPage();
    expect(target.querySelector('img')).toBeNull();
    expect(target.querySelector('.record-name')?.textContent).toContain('<img src=x');
  });
});

describe('signed in: devices', () => {
  const other = {
    id: '00000000-0000-4000-8000-0000000000aa',
    name: 'pixel-7',
    created_at: '2026-12-01T10:00:00Z',
    revoked_at: null,
    last_seen_at: new Date().toISOString(),
    current: false,
  };

  it('shows this device and the other devices of the account', async () => {
    give(status());
    answers.set('sync_devices', [{ ...other, name: 'workstation', current: true }, other]);
    await mountPage();
    const devices = target.querySelector('.devices') as HTMLElement;
    await vi.waitFor(() => expect(devices.textContent).toContain('pixel-7'));
    expect(devices.textContent).toContain('workstation');
    expect(devices.textContent).toContain('This device');
    expect(devices.textContent).toContain('Active now');
    expect(text()).not.toContain('cannot list');
  });

  it('says when no other device is signed in', async () => {
    give(status());
    answers.set('sync_devices', []);
    await mountPage();
    await vi.waitFor(() => expect(text()).toContain('No other device is signed in'));
  });

  it('says why the other devices could not be read, and offers to try again', async () => {
    give(status());
    failures.set('sync_devices', 'the server is not reachable');
    await mountPage();
    await vi.waitFor(() => expect(text()).toContain('could not be read'));
    expect(findButton(target, 'Try again')).toBeTruthy();
  });
});

describe('what the page reads', () => {
  it('reads the status again when a sync was applied', async () => {
    give(status());
    await mountPage();
    const before = callsOf('sync_status').length;
    await vi.waitFor(() => expect(bus.handlers.has('sync-applied')).toBe(true));
    bus.handlers.get('sync-applied')?.({ payload: null });
    await vi.waitFor(() => expect(callsOf('sync_status').length).toBeGreaterThan(before));
  });

  it('stops listening when the page is left', async () => {
    give(status());
    await mountPage();
    await vi.waitFor(() => expect(bus.handlers.has('sync-applied')).toBe(true));
    unmount(component as ReturnType<typeof mount>);
    component = null;
    expect(bus.handlers.has('sync-applied')).toBe(false);
  });

  it('says what syncs and what stays on the device', async () => {
    give(status());
    await mountPage();
    expect(text()).toContain('What syncs');
    expect(text()).toContain(
      'Saved SSH passwords when the server has encrypted password backup enabled',
    );
    expect(text()).toContain('Stays on this device');
  });
});

describe('signed in: deleting the account', () => {
  const dialog = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;

  async function ask(): Promise<HTMLInputElement> {
    click(findButton(target, 'Delete account…'));
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    return dialog()!.querySelector('input[type="password"]') as HTMLInputElement;
  }

  it('has a Delete account section that says what goes and what stays', async () => {
    give(status());
    await mountPage();
    expect(text()).toContain('Delete account');
    expect(text()).toContain('Permanently erases the account');
    expect(text()).toContain('Hosts, identities and preferences stay on this device.');
  });

  it('has none while signed out', async () => {
    give(signedOut());
    await mountPage();
    expect(text()).not.toContain('Delete account');
  });

  it('asks for the password first, and the question can be cancelled', async () => {
    give(status());
    await mountPage();
    const input = await ask();
    expect(input.getAttribute('autocomplete')).toBe('current-password');
    expect(dialog()!.textContent).toContain('This cannot be undone');
    click(findButton(dialog()!, 'Cancel'));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(callsOf('sync_delete_account')).toHaveLength(0);
    expect(sync.signedIn).toBe(true);
  });

  it('deletes with the right password and leaves the sign-in form', async () => {
    give(status());
    await mountPage();
    const input = await ask();
    expect((findButton(dialog()!, 'Delete account') as HTMLButtonElement).disabled).toBe(true);

    failures.set(
      'sync_delete_account',
      'the sync server refused the request: the password is not correct',
    );
    type(input, 'wrong');
    click(findButton(dialog()!, 'Delete account'));
    await vi.waitFor(() =>
      expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain(
        'the password is not correct',
      ),
    );
    expect(sync.signedIn).toBe(true);

    failures.delete('sync_delete_account');
    answers.set('sync_delete_account', signedOut());
    type(input, 'right');
    click(findButton(dialog()!, 'Delete account'));
    await vi.waitFor(() => expect(callsOf('sync_delete_account')).toHaveLength(2));
    expect(callsOf('sync_delete_account')[1].args).toEqual({ password: 'right' });
    await vi.waitFor(() => expect(sync.signedIn).toBe(false));
    await vi.waitFor(() =>
      expect(notices.visible.map((n) => n.key)).toContain('sync.account-deleted'),
    );
    expect(JSON.stringify(notices.visible)).not.toContain('right');
  });

  it('is not offered while offline', async () => {
    give(status());
    await mountPage();
    network.online = false;
    flushSync();
    expect((findButton(target, 'Delete account…') as HTMLButtonElement).disabled).toBe(true);
  });
});
