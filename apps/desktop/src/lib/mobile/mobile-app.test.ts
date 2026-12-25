// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newHost } from '../host-form.svelte';
import { overlaysSettled } from '../overlay-history';
import { connectFlow } from '../stores/connect.svelte';
import { resetFiles } from '../stores/files.svelte';
import { hosts } from '../stores/hosts.svelte';
import { defaultPrefs, prefs } from '../stores/prefs.svelte';
import { route } from '../stores/route.svelte';
import { sessions } from '../stores/sessions.svelte';
import { pruneTerminals } from '../terminal/registry';
import {
  click,
  findButton,
  findByLabel,
  newTarget,
  press,
  stubBrowserApis,
  type,
} from '../test-support/dom';
import {
  answers,
  calls,
  callsOf,
  channels,
  failures,
  resetTauriMock,
} from '../test-support/tauri-core-mock';
import { resetXtermMock, terminals } from '../test-support/xterm-mock';
import type { FileEntry, Host, Identity } from '../types';
import MobileApp from './MobileApp.svelte';
import { sessionUi } from './session-ui.svelte';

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
  resetFiles();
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
  // The session screen and its Files own history steps: give them back while
  // the app is still there to hear the step go.
  sessionUi.reset();
  await overlaysSettled();
  if (app) await unmount(app);
  app = undefined;
  target.remove();
  // A sheet that was open at the end steps back out of the history: let it
  // finish before the next test sets its own address.
  await overlaysSettled();
});

async function start(ids: Identity[] = []): Promise<void> {
  answers.set('host_list', [web, db]);
  answers.set('identity_list', ids);
  app = mount(MobileApp, { target });
  await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(2));
  await vi.waitFor(() => expect(sessions.layoutLoaded).toBe(true));
}

/** A fresh install: the library has loaded and holds no hosts. */
async function startEmpty(): Promise<void> {
  answers.set('host_list', []);
  answers.set('identity_list', []);
  app = mount(MobileApp, { target });
  await vi.waitFor(() => expect(hosts.loaded).toBe(true));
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

/** Opens the quick-action sheet of a host and taps Edit. */
function editHost(name: string): void {
  click(findByLabel(target, `Actions for ${name}`));
  const sheet = target.querySelector('[role="dialog"]')!;
  click(findButton(sheet, 'Edit'));
}

/** A radio button (a segmented choice, a sheet's list) by its text. */
function findRadio(label: string): HTMLElement {
  const found = Array.from(target.querySelectorAll<HTMLElement>('[role="radio"]')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`radio "${label}" not found`);
  return found;
}

function pickFile(file: File | null): void {
  const picker = target.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: file ? [file] : [] });
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

const remoteFile: FileEntry = {
  name: 'report.txt',
  path: '/home/deploy/report.txt',
  kind: 'file',
  size: 32,
  modified: null,
  mode: null,
};

async function openReadySession(): Promise<void> {
  answers.set('secret_has', true);
  click(target.querySelector('.mobile-host')!);
  await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe('session-1'));
  channels
    .find((stream) => stream.cmd === 'session_open')
    ?.channel.onmessage({
      kind: 'status',
      status: { state: 'ready' },
    });
  flushSync();
}

async function openFiles(entries: FileEntry[]): Promise<void> {
  answers.set('sftp_list', {
    path: '/home/deploy',
    entries,
    truncated: false,
    total: entries.length,
  });
  await openReadySession();
  click(findByLabel(target, 'Files'));
  await vi.waitFor(() => expect(findButton(target, 'Upload')).not.toBeNull());
}

describe('the Android workspace', () => {
  it('uses Persian and RTL only for the Myket edition', async () => {
    vi.stubEnv('VITE_TERMRU_DISTRIBUTION', 'myket');
    await start();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('fa');
  });
  it('renders files in batches and filters the whole loaded folder', async () => {
    await start();
    const entries = Array.from({ length: 240 }, (_, index) => ({
      ...remoteFile,
      name: `report-${index}.txt`,
      path: `/home/deploy/report-${index}.txt`,
    }));
    await openFiles(entries);
    const browser = target.querySelector('[aria-label="Remote files"]')!;
    const rows = () => browser.querySelectorAll('.entries li');
    const count = () =>
      browser.querySelector('.count[role="status"]')?.textContent?.replace(/\s+/g, ' ');
    click(findByLabel(browser, 'Search this folder'));
    const filter = browser.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')!;

    expect(rows()).toHaveLength(100);
    expect(count()).toContain('Showing 100 of 240 entries');
    click(findButton(browser, 'Show 100 more'));
    expect(rows()).toHaveLength(200);
    expect(count()).toContain('Showing 200 of 240 entries');
    expect(browser.textContent).not.toContain('report-239.txt');

    type(filter, 'report-239.txt');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('report-239.txt');
    expect(callsOf('sftp_list')).toHaveLength(1);
    type(filter, '');
    expect(rows()).toHaveLength(100);
  });

  it('prevents pointer focus on terminal keys while keeping button activation', async () => {
    await start();
    await openReadySession();
    Object.assign(terminals[0], { modes: { applicationCursorKeysMode: false } });
    const keys = target.querySelector('[aria-label="Terminal keys"]')!;
    const ctrl = findButton(keys, 'Ctrl');
    const enter = findByLabel(keys, 'Enter');

    for (const button of [ctrl, enter]) {
      const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      button.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
    }
    click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');
    click(enter);
    await vi.waitFor(() => expect(callsOf('session_write')).toHaveLength(1));
    expect(callsOf('session_write')[0]?.args).toEqual({ id: 'session-1', data: [13] });
  });

  it('selects terminal text after a steady long press and copies it from the action', async () => {
    await start();
    await openReadySession();
    const term = terminals[0]!;
    const element = term.element!;
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 480, width: 800, height: 480 }) as DOMRect;
    const touch = { clientX: 120, clientY: 100 };
    const startEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(startEvent, 'touches', { value: [touch] });
    element.dispatchEvent(startEvent);
    await new Promise((resolve) => setTimeout(resolve, 460));
    const moveEvent = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(moveEvent, 'touches', { value: [{ clientX: 200, clientY: 140 }] });
    element.dispatchEvent(moveEvent);
    expect(term.selections.at(-1)?.length).toBeGreaterThan(1);
    expect(moveEvent.defaultPrevented).toBe(true);
    const endEvent = new Event('touchend', { bubbles: true, cancelable: true });
    Object.defineProperty(endEvent, 'touches', { value: [] });
    element.dispatchEvent(endEvent);
    expect(endEvent.defaultPrevented).toBe(true);
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const context = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    element.dispatchEvent(context);
    expect(context.defaultPrevented).toBe(true);
    expect(findButton(target, 'Copy')).not.toBeNull();

    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => writes.push(text) },
    });
    term.selection = 'selected output';
    click(findButton(target, 'Copy'));
    await vi.waitFor(() => expect(writes).toEqual(['selected output']));
  });

  it('keeps the long-press anchor fixed while edge scrolling the selection', async () => {
    await start();
    await openReadySession();
    const term = terminals[0]!;
    const element = term.element!;
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 480, width: 800, height: 480 }) as DOMRect;
    term.viewportY = 10;
    const startEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(startEvent, 'touches', { value: [{ clientX: 120, clientY: 100 }] });
    element.dispatchEvent(startEvent);
    await new Promise((resolve) => setTimeout(resolve, 460));
    const moveEvent = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(moveEvent, 'touches', { value: [{ clientX: 220, clientY: 476 }] });
    element.dispatchEvent(moveEvent);
    expect(term.scrolls.at(-1)).toBe(1);
    expect(term.selections.at(-1)?.row).toBe(15);
    const endEvent = new Event('touchend', { bubbles: true, cancelable: true });
    Object.defineProperty(endEvent, 'touches', { value: [] });
    element.dispatchEvent(endEvent);
    expect(findButton(target, 'Copy')).not.toBeNull();
  });

  it('pinches terminal text both larger and smaller and persists one final size', async () => {
    await start();
    await openReadySession();
    const element = terminals[0]!.element!;
    const pair = (distance: number) => [
      { clientX: 100, clientY: 100 },
      { clientX: 100 + distance, clientY: 100 },
    ];
    const startEvent = new Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(startEvent, 'touches', { value: pair(100) });
    element.dispatchEvent(startEvent);
    const zoomIn = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(zoomIn, 'touches', { value: pair(160) });
    element.dispatchEvent(zoomIn);
    expect(prefs.prefs.terminal.font_size).toBe(21);
    const zoomOut = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(zoomOut, 'touches', { value: pair(70) });
    element.dispatchEvent(zoomOut);
    expect(prefs.prefs.terminal.font_size).toBe(9);
    const endEvent = new Event('touchend', { bubbles: true, cancelable: true });
    Object.defineProperty(endEvent, 'touches', { value: [] });
    element.dispatchEvent(endEvent);
    await vi.waitFor(() => expect(callsOf('prefs_set').length).toBeGreaterThan(0));
    expect(prefs.prefs.terminal.font_size).toBe(9);
  });

  it('uses a picked document reference, asks before overwrite, and cancels an upload', async () => {
    await start();
    await openFiles([remoteFile]);
    answers.set('sftp_pick_document', { id: 'android-document-1', name: 'report.txt' });
    answers.set('sftp_upload_document', (args: { overwrite: boolean }) => {
      if (!args.overwrite) throw { code: 'exists', message: 'report.txt already exists' };
      return 'transfer-1';
    });
    click(findButton(target, 'Upload'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"] input')).toBeTruthy());
    const dialog = target.querySelector('[role="alertdialog"]')!;
    submit(findButton(dialog, 'Upload'));
    await vi.waitFor(() => expect(dialog.textContent).toContain('Replace existing file?'));
    submit(findButton(dialog, 'Replace'));
    await vi.waitFor(() => expect(callsOf('sftp_upload_document')).toHaveLength(2));
    expect(callsOf('sftp_pick_document')[0]?.args).toEqual({ sessionId: 'session-1' });
    expect(callsOf('sftp_upload_document')[1]?.args).toMatchObject({
      sessionId: 'session-1',
      documentId: 'android-document-1',
      remotePath: '/home/deploy/report.txt',
      overwrite: true,
    });
    expect(callsOf('sftp_upload_document')[1]?.args).not.toHaveProperty('localPath');
    const transfer = channels.filter((stream) => stream.cmd === 'sftp_upload_document').at(-1)!;
    transfer.channel.onmessage({ kind: 'phase', phase: 'uploading' });
    transfer.channel.onmessage({ kind: 'progress', done: 16, total: 32 });
    flushSync();
    expect(target.querySelector('progress')?.value).toBe(16);
    await vi.waitFor(() => expect(findButton(target, 'Cancel transfer').disabled).toBe(false));
    click(findButton(target, 'Cancel transfer'));
    expect(callsOf('sftp_cancel')[0]?.args).toEqual({ transferId: 'transfer-1' });
    transfer.channel.onmessage({ kind: 'cancelled' });
    flushSync();
    expect(target.textContent).toContain('Transfer cancelled');
    expect(target.querySelector('progress')).toBeNull();
  });

  it('requires a second confirmation before recursively removing a folder', async () => {
    await start();
    const directory = {
      ...remoteFile,
      name: 'reports',
      path: '/home/deploy/reports',
      kind: 'dir',
    } as const;
    await openFiles([directory]);
    answers.set('sftp_delete', (args: { recursive: boolean }) => {
      if (!args.recursive) throw { code: 'not_empty', message: 'Folder is not empty' };
      return { removed: 2 };
    });
    click(findByLabel(target, 'Actions for reports'));
    click(findButton(target.querySelector('[role="dialog"]')!, 'Delete'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"]')).not.toBeNull());
    submit(findButton(target.querySelector('[role="alertdialog"]')!, 'Delete'));
    await vi.waitFor(() => expect(target.textContent).toContain('Delete folder and contents?'));
    expect(callsOf('sftp_delete').map((call) => call.args?.recursive)).toEqual([false]);
    submit(findButton(target.querySelector('[role="alertdialog"]')!, 'Delete'));
    await vi.waitFor(() =>
      expect(callsOf('sftp_delete').map((call) => call.args?.recursive)).toEqual([false, true]),
    );
  });

  it('keeps download phases on the session and never requests a desktop path', async () => {
    await start();
    await openFiles([remoteFile]);
    answers.set('sftp_download_document', 'download-1');
    click(findByLabel(target, 'Actions for report.txt'));
    click(findButton(target.querySelector('[role="dialog"]')!, 'Download'));
    await vi.waitFor(() => expect(callsOf('sftp_download_document')).toHaveLength(1));
    expect(callsOf('sftp_download_document')[0]?.args).toMatchObject({
      sessionId: 'session-1',
      remotePath: '/home/deploy/report.txt',
    });
    expect(callsOf('sftp_download_document')[0]?.args).not.toHaveProperty('localPath');
    const transfer = channels.find((stream) => stream.cmd === 'sftp_download_document')!;
    transfer.channel.onmessage({ kind: 'phase', phase: 'choosing_destination' });
    flushSync();
    expect(target.textContent).toContain('Choose where to save the file');
    transfer.channel.onmessage({ kind: 'phase', phase: 'saving_document' });
    transfer.channel.onmessage({ kind: 'done', bytes: 32 });
    flushSync();
    expect(target.textContent).toContain('Download saved');
    click(findByLabel(target, 'Back to terminal'));
    expect(sessions.activePane?.sessionId).toBe('session-1');
    expect(sessionUi.filesPaneId).toBeNull();
    expect(target.querySelector('[aria-label="Remote files"]')?.closest('[hidden]')).not.toBeNull();
  });

  it('starts the Android sandbox shell from Sessions', async () => {
    await start();
    answers.set('session_open_local', { id: 'android-local', shell: 'sh' });
    click(findButton(target.querySelector('.mobile-nav')!, 'Sessions'));
    click(findButton(target, 'Local shell'));
    await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe('android-local'));
    expect(sessions.activePane?.local).toBe(true);
    expect(callsOf('session_open_local')).toHaveLength(1);
  });

  it('keeps synced desktop shortcuts when Android preferences are restored', async () => {
    const keybindings = { palette: 'Ctrl+Alt+P' };
    answers.set('prefs_get', { ...defaultPrefs(), theme: 'light', keybindings });
    await start();
    click(findButton(target.querySelector('.mobile-nav')!, 'Settings'));
    // The desktop shortcut table is not part of the Android settings.
    expect(target.textContent).not.toContain('Keyboard shortcuts');
    expect(target.textContent).toContain('Appearance');
    click(findButton(target, 'Restore defaults'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"]')).not.toBeNull());
    click(findButton(target.querySelector('[role="alertdialog"]')!, 'Restore defaults'));
    await vi.waitFor(() => expect(callsOf('prefs_set')).toHaveLength(1));
    expect(callsOf('prefs_set')[0]?.args?.prefs).toMatchObject({ theme: 'dark', keybindings });
  });

  it('confirms detaching a private key and leaves the identity in the library', async () => {
    await start([key]);
    answers.set('identity_public_key_android', {
      public_key: 'ssh-ed25519 example Work key',
      fingerprint: key.fingerprint,
      algorithm: 'ssh-ed25519',
      encrypted: false,
    });
    click(findButton(target.querySelector('.mobile-nav')!, 'Keys'));
    await vi.waitFor(() => expect(callsOf('identity_public_key_android')).toHaveLength(1));
    click(findByLabel(target, 'Open Work key'));
    await vi.waitFor(() => expect(findButton(target, 'Detach from Android')).toBeTruthy());
    click(findButton(target, 'Detach from Android'));
    expect(callsOf('identity_unlink_android')).toHaveLength(0);
    const dialog = target.querySelector('[role="alertdialog"]')!;
    click(findButton(dialog, 'Remove from Android'));
    await vi.waitFor(() => expect(callsOf('identity_unlink_android')).toHaveLength(1));
    expect(hosts.identities).toContainEqual(key);
  });
  it('opens SSH sessions and keeps their terminal instances when switching tabs', async () => {
    await start();
    answers.set('secret_has', true);
    answers.set('session_open', (args: { hostId: string }) => `session-${args.hostId}`);

    for (const [index, host] of [web, db].entries()) {
      // The session screen has no bottom navigation: Back reaches the list.
      if (!target.querySelector('.mobile-nav')) {
        click(findByLabel(target, 'Back to sessions'));
        await overlaysSettled();
      }
      click(findButton(target.querySelector('.mobile-nav')!, 'Hosts'));
      await vi.waitFor(() => expect(route.route).toBe('hosts'));
      const connect = [...target.querySelectorAll('.mobile-host')].find((row) =>
        row.textContent?.includes(host.address),
      )!;
      click(connect);
      await vi.waitFor(() => expect(callsOf('session_open')).toHaveLength(index + 1));
      await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe(`session-${host.id}`));
    }

    const visitedTerminals = [...terminals];
    const card = (name: string) =>
      target.querySelector<HTMLElement>(`[aria-label^="Open ${name},"]`)!;
    click(findByLabel(target, 'Back to sessions'));
    await overlaysSettled();
    click(card('Web'));
    expect(sessions.activePane?.sessionId).toBe('session-host-web');
    expect(target.querySelector('.mobile-nav')).toBeNull();
    click(findByLabel(target, 'Back to sessions'));
    await overlaysSettled();
    click(card('DB'));
    expect(sessions.activePane?.sessionId).toBe('session-host-db');
    expect(terminals).toEqual(visitedTerminals);
    expect(visitedTerminals).toHaveLength(2);
    expect(visitedTerminals.every((term) => !term.disposed)).toBe(true);
    expect(callsOf('session_open')).toHaveLength(2);
    expect(
      calls.filter(({ cmd }) =>
        /^(sync_(?!status$|conflicts$)|window_|sftp_)|^session_open_local$/u.test(cmd),
      ),
    ).toEqual([]);
  });

  it('saves a password host, then binds that host to an imported identity', async () => {
    await start([key]);
    answers.set('host_save', (args: { host: Host }) => args.host);
    editHost('Web');
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    const fields = target.querySelectorAll<HTMLInputElement>('.mobile-form input');
    type(fields[0], 'Updated web');
    submit(findButton(target, 'Save'));
    await vi.waitFor(() => expect(route.route).toBe('hosts'));
    expect(callsOf('host_save')[0].args?.host).toMatchObject({
      id: web.id,
      name: 'Updated web',
      auth: { type: 'password' },
    });

    editHost('Updated web');
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    click(findRadio('Private key'));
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
    editHost('Web');
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    type(target.querySelector('.mobile-form input')!, 'Unsaved');
    click(findByLabel(target, 'Cancel'));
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
    click(findButton(target.querySelector('.mobile-nav')!, 'Keys'));
    click(findButton(target, 'Import a key'));
    const privateMaterial = 'test-private-key-content';
    const file = new File([privateMaterial], 'work');
    Object.defineProperty(file, 'text', { value: async () => privateMaterial });
    await vi.waitFor(() => expect(target.querySelector('input[type=file]')).toBeTruthy());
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
    expect(target.textContent).not.toContain(privateMaterial);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(privateMaterial);
    // The key opens on its own sheet (the import sheet leaves first); close it,
    // then use the card's menu.
    await vi.waitFor(() => expect(target.querySelectorAll('[role="dialog"]')).toHaveLength(1));
    press(target.querySelector('[role="dialog"]')!, 'Escape');
    await overlaysSettled();
    await vi.waitFor(() => expect(target.querySelector('[role="dialog"]')).toBeNull());

    click(findByLabel(target, 'Actions for Work key'));
    click(findButton(target.querySelector('[role="dialog"]')!, 'Delete'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"]')).not.toBeNull());
    click(findButton(target.querySelector('[role="alertdialog"]')!, 'Remove key'));
    await vi.waitFor(() => expect(hosts.identities).toHaveLength(0));
    expect(callsOf('identity_forget')[0].args).toEqual({ id: key.id });
  });

  it('shows the Sessions list with a card per tab, a preview, and focus mode on a tap', async () => {
    await start();
    await openReadySession();
    // A new session opens its screen; Back reaches the list (no bottom bar in focus).
    expect(target.querySelector('.mobile-nav')).toBeNull();
    expect(target.querySelector('[aria-label="Terminal keys"]')).not.toBeNull();
    terminals[0].screen = ['deploy@db.test ~ $ uptime', ' 10:02 up 4 days', 'deploy@db.test ~ $'];
    click(findByLabel(target, 'Back to sessions'));
    await overlaysSettled();
    expect(target.querySelector('.mobile-nav')).not.toBeNull();
    // The terminal stays mounted behind the list (its connection and scrollback live there).
    expect(target.querySelector('.mobile-focus')?.hasAttribute('hidden')).toBe(true);

    const card = target.querySelector<HTMLElement>('[aria-label^="Open DB,"]')!;
    expect(card.getAttribute('aria-label')).toContain('Connected');
    expect(target.textContent).toContain('1 live');
    await vi.waitFor(() => expect(card.textContent).toContain('10:02 up 4 days'));

    click(card);
    expect(target.querySelector('.mobile-nav')).toBeNull();
    expect(findByLabel(target, 'Back to sessions')).toBeTruthy();
    expect(target.querySelector('.focus-bar')?.textContent ?? target.textContent).toContain('DB');
  });

  it('lets the system Back leave the session screen for the list', async () => {
    await start();
    await openReadySession();
    expect(sessionUi.open).toBe(true);
    window.history.back();
    await vi.waitFor(() => expect(sessionUi.open).toBe(false));
    expect(target.querySelector('.mobile-nav')).not.toBeNull();
    expect(route.route).toBe('sessions');
  });

  it('guides an empty list to a new session or a local shell', async () => {
    await start();
    click(findButton(target.querySelector('.mobile-nav')!, 'Sessions'));
    expect(target.textContent).toContain('Nothing running yet');
    expect(findButton(target, 'New session')).toBeTruthy();
    expect(findButton(target, 'Local shell')).toBeTruthy();
    answers.set('secret_has', true);
    click(findButton(target, 'New session'));
    await vi.waitFor(() => expect(target.querySelector('[role="dialog"]')).not.toBeNull());
    const sheet = target.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain('DB');
    const row = [...sheet.querySelectorAll<HTMLButtonElement>('button.pick')].find((entry) =>
      entry.textContent?.includes('db.test'),
    )!;
    click(row);
    await vi.waitFor(() => expect(callsOf('session_open')).toHaveLength(1));
  });

  it('adds the first host from the empty Sessions screen instead of the local shell', async () => {
    await startEmpty();
    click(findButton(target.querySelector('.mobile-nav')!, 'Sessions'));
    expect(target.textContent).toContain('Nothing running yet');
    // Nothing to connect to: the primary action opens the host editor.
    expect(findButton(target, 'Add your first host')).toBeTruthy();
    expect(findButton(target, 'Local shell')).toBeTruthy();
    click(findButton(target, 'Add your first host'));
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    expect(route.editHost).toBeNull();
    expect(target.querySelector('h1')?.textContent).toBe('New host');
  });

  it('offers Add host in the new-session sheet when no host is saved', async () => {
    await startEmpty();
    answers.set('session_open_local', { id: 'android-local', shell: 'sh' });
    // A local shell gives the Sessions page its New session button back.
    click(findButton(target.querySelector('.mobile-nav')!, 'Sessions'));
    click(findButton(target, 'Local shell'));
    await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe('android-local'));
    click(findByLabel(target, 'Back to sessions'));
    await overlaysSettled();
    click(findButton(target, 'New session'));
    await vi.waitFor(() => expect(target.querySelector('[role="dialog"]')).not.toBeNull());
    const sheet = target.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain('Local shell');
    expect(sheet.textContent).toContain('No hosts yet.');
    click(findButton(sheet, 'Add host'));
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    // The sheet and the session screen gave their history steps back.
    expect(target.querySelector('[role="dialog"]')).toBeNull();
    expect(sessionUi.open).toBe(false);
    expect(target.querySelector('h1')?.textContent).toBe('New host');
  });

  it('writes the symbol keys through the latched modifiers', async () => {
    await start();
    await openReadySession();
    Object.assign(terminals[0], { modes: { applicationCursorKeysMode: false } });
    const keys = target.querySelector('[aria-label="Terminal keys"]')!;
    click(findByLabel(keys, 'Pipe'));
    await vi.waitFor(() => expect(callsOf('session_write')).toHaveLength(1));
    expect(callsOf('session_write')[0]?.args).toEqual({ id: 'session-1', data: [0x7c] });
    click(findButton(keys, 'Alt'));
    expect(findButton(keys, 'Alt').getAttribute('aria-pressed')).toBe('true');
    click(findByLabel(keys, 'Slash'));
    // Alt + / is Escape then the slash; the latch is spent.
    await vi.waitFor(() => expect(callsOf('session_write')).toHaveLength(2));
    expect(callsOf('session_write')[1]?.args).toEqual({ id: 'session-1', data: [0x1b, 0x2f] });
    expect(findButton(keys, 'Alt').getAttribute('aria-pressed')).toBe('false');
  });

  it('puts "Connection lost" over a session that went down, and reconnects from it', async () => {
    await start();
    await openReadySession();
    const stream = channels.find((entry) => entry.cmd === 'session_open')!;
    stream.channel.onmessage({
      kind: 'status',
      status: { state: 'closed', reason: 'connection lost' },
    });
    flushSync();
    expect(target.textContent).toContain('Connection lost');
    expect(target.textContent).toContain('deploy@db.test');
    expect(findButton(target, 'Close session')).toBeTruthy();
    answers.set('session_open', 'session-2');
    click(findButton(target, 'Reconnect'));
    await vi.waitFor(() => expect(callsOf('session_open').length).toBeGreaterThan(1));
  });

  it('opens the actions of a session from its card', async () => {
    await start();
    await openReadySession();
    click(findByLabel(target, 'Back to sessions'));
    await overlaysSettled();
    click(findByLabel(target, 'Actions for DB'));
    await vi.waitFor(() => expect(target.querySelector('[role="dialog"]')).not.toBeNull());
    const sheet = target.querySelector('[role="dialog"]')!;
    for (const label of ['Open', 'Files', 'Add pane', 'Duplicate']) {
      expect(findButton(sheet, label)).toBeTruthy();
    }
    click(findButton(sheet, 'Add pane'));
    await vi.waitFor(() => expect(sessions.active?.panes).toHaveLength(2));
  });
});
