// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newHost } from '../host-form.svelte';
import { connectFlow } from '../stores/connect.svelte';
import { hosts } from '../stores/hosts.svelte';
import { route } from '../stores/route.svelte';
import { sessions } from '../stores/sessions.svelte';
import { pruneTerminals } from '../terminal/registry';
import {
  click,
  findButton,
  findByLabel,
  newTarget,
  stubBrowserApis,
  type,
} from '../test-support/dom';
import { answers, calls, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import { resetXtermMock, terminals } from '../test-support/xterm-mock';
import type { Host, Identity } from '../types';
import MobileApp from './MobileApp.svelte';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@xterm/xterm', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-fit', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-webgl', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-search', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-web-links', () => import('../test-support/xterm-mock'));

const web: Host = {
  ...newHost(),
  id: 'host-web',
  name: 'Web',
  address: 'web.test',
  username: 'deploy',
};
const db: Host = { ...web, id: 'host-db', name: 'DB', address: 'db.test' };
const key: Identity = {
  id: 'imported-key',
  name: 'Work key',
  comment: null,
  fingerprint: 'SHA256:abc',
  created_at: web.created_at,
  updated_at: web.updated_at,
  deleted: false,
};

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

beforeEach(() => {
  resetTauriMock();
  pruneTerminals(new Set());
  resetXtermMock();
  stubBrowserApis();
  connectFlow.cancel();
  hosts.hosts = [];
  hosts.identities = [];
  hosts.loaded = false;
  hosts.query = '';
  hosts.passwordStored = {};
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.windowLabel = null;
  sessions.layoutLoaded = false;
  route.route = 'hosts';
  route.editHost = null;
  window.history.replaceState({}, '', '/#hosts');
  localStorage.clear();
  sessionStorage.clear();
  target = newTarget();
});

afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  target.remove();
});

async function start(ids: Identity[] = []): Promise<void> {
  answers.set('host_list', [web, db]);
  answers.set('identity_list', ids);
  app = mount(MobileApp, { target });
  await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(2));
  await vi.waitFor(() => expect(sessions.layoutLoaded).toBe(true));
}

function submit(button: HTMLButtonElement): void {
  button.form?.dispatchEvent(
    new SubmitEvent('submit', {
      submitter: button,
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

function pickFile(file: File | null): void {
  const picker = target.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: file ? [file] : [] });
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

describe('the Android workspace', () => {
  it('opens SSH sessions and keeps their terminal instances when switching tabs', async () => {
    await start();
    answers.set('secret_has', true);
    answers.set('session_open', (args: { hostId: string }) => `session-${args.hostId}`);

    for (const [index, host] of [web, db].entries()) {
      click(findButton(target.querySelector('.mobile-nav')!, 'Hosts'));
      const connect = [...target.querySelectorAll('.mobile-host')].find((row) =>
        row.textContent?.includes(host.address),
      )!;
      click(connect);
      await vi.waitFor(() => expect(callsOf('session_open')).toHaveLength(index + 1));
      await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe(`session-${host.id}`));
    }

    const visitedTerminals = [...terminals];
    click(findButton(target.querySelector('.mobile-tabs')!, 'Web'));
    expect(sessions.activePane?.sessionId).toBe('session-host-web');
    click(findButton(target.querySelector('.mobile-tabs')!, 'DB'));
    expect(sessions.activePane?.sessionId).toBe('session-host-db');
    expect(terminals).toEqual(visitedTerminals);
    expect(visitedTerminals).toHaveLength(2);
    expect(visitedTerminals.every((term) => !term.disposed)).toBe(true);
    expect(callsOf('session_open')).toHaveLength(2);
    expect(
      calls.filter(({ cmd }) => /^(sync_|window_|sftp_)|^session_open_local$/u.test(cmd)),
    ).toEqual([]);
  });

  it('saves a password host, then binds that host to an imported identity', async () => {
    await start([key]);
    answers.set('host_save', (args: { host: Host }) => args.host);
    click(findByLabel(target, 'Edit Web'));
    const fields = target.querySelectorAll<HTMLInputElement>('.mobile-form input');
    type(fields[0], 'Updated web');
    submit(findButton(target, 'Save'));
    await vi.waitFor(() => expect(route.route).toBe('hosts'));
    expect(callsOf('host_save')[0].args?.host).toMatchObject({
      id: web.id,
      name: 'Updated web',
      auth: { type: 'password' },
    });

    click(findByLabel(target, 'Edit Updated web'));
    type(target.querySelector('select')!, 'key');
    submit(findButton(target, 'Save'));
    await vi.waitFor(() => expect(route.route).toBe('hosts'));
    expect(callsOf('host_save')[1].args?.host).toMatchObject({
      id: web.id,
      auth: { type: 'private_key', identity_id: key.id },
    });
    expect(callsOf('secret_set')).toHaveLength(0);
  });

  it('asks before discarding edits and keeps a failed password removal from deleting its host', async () => {
    await start();
    click(findByLabel(target, 'Edit Web'));
    type(target.querySelector('.mobile-form input')!, 'Unsaved');
    click(findButton(target, 'Cancel'));
    expect(target.textContent).toContain('Discard changes?');
    click(findButton(target, 'Keep editing'));
    click(findButton(target, 'Remove host…'));
    failures.set('secret_delete', 'Keystore unavailable');
    click(findButton(target, 'Remove host'));
    await vi.waitFor(() => expect(target.textContent).toContain('Keystore unavailable'));
    expect(callsOf('host_delete')).toHaveLength(0);
    expect(hosts.hosts.some((host) => host.id === web.id)).toBe(true);
    failures.delete('secret_delete');
    click(findButton(target, 'Remove host'));
    await vi.waitFor(() => expect(route.route).toBe('hosts'));
    expect(callsOf('host_delete')).toHaveLength(1);
    expect(hosts.hosts.some((host) => host.id === web.id)).toBe(false);
  });

  it('imports a chosen file through IPC, shows vault errors and forgets its identity on request', async () => {
    await start();
    click(findButton(target, 'Keys'));
    const privateMaterial = 'test-private-key-content';
    const file = new File([privateMaterial], 'work');
    Object.defineProperty(file, 'text', { value: async () => privateMaterial });
    type(target.querySelector('.mobile-form input')!, key.name);
    pickFile(file);
    pickFile(null);
    expect(findButton(target, 'Import key').disabled).toBe(true);
    expect(callsOf('identity_import')).toHaveLength(0);

    pickFile(file);
    failures.set('identity_import', 'Keystore unavailable');
    submit(findButton(target, 'Import key'));
    await vi.waitFor(() => expect(target.textContent).toContain('Keystore unavailable'));
    expect(hosts.identities).toHaveLength(0);
    failures.delete('identity_import');
    answers.set('identity_import', key);
    submit(findButton(target, 'Import key'));
    await vi.waitFor(() => expect(hosts.identities).toEqual([key]));
    expect(callsOf('identity_import').at(-1)?.args).toEqual({
      name: key.name,
      key: privateMaterial,
    });
    expect(findButton(target, 'Import key').disabled).toBe(true);
    expect(target.textContent).not.toContain(privateMaterial);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(privateMaterial);

    click(findByLabel(target, 'Remove key Work key'));
    click(findButton(target, 'Remove key'));
    await vi.waitFor(() => expect(hosts.identities).toHaveLength(0));
    expect(callsOf('identity_forget')[0].args).toEqual({ id: key.id });
  });
});
