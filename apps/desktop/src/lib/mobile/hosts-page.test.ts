// @vitest-environment jsdom
/**
 * The Hosts page of the Android shell: the first-run screen, the filter
 * chips, the search mode, the quick-action sheet of a host and the Back
 * gesture closing what is on top.
 */
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newHost } from '../host-form.svelte';
import { notices } from '../notify.svelte';
import { overlaysSettled } from '../overlay-history';
import { connectFlow } from '../stores/connect.svelte';
import { resetFiles } from '../stores/files.svelte';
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
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import { resetXtermMock } from '../test-support/xterm-mock';
import type { Group, Host } from '../types';
import MobileApp from './MobileApp.svelte';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@xterm/xterm', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-fit', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-webgl', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-search', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-web-links', () => import('../test-support/xterm-mock'));

const group = (id: string, name: string): Group => ({
  id,
  name,
  parent_id: null,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  deleted: false,
});

const prod = group('g-prod', 'Production');
const lab = group('g-lab', 'Home lab');
const web: Host = {
  ...newHost(),
  id: 'host-web',
  name: 'Web',
  address: 'web.test',
  username: 'deploy',
  group_id: prod.id,
  favorite: true,
};
const db: Host = { ...web, id: 'host-db', name: 'DB', address: 'db.test', favorite: false };
const pi: Host = {
  ...web,
  id: 'host-pi',
  name: 'Garage pi',
  address: 'pi.test',
  favorite: false,
  group_id: null,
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
  notices.reset();
  hosts.hosts = [];
  hosts.groups = [];
  hosts.tags = [];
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
  await overlaysSettled();
});

async function start(list: Host[] = [web, db, pi]): Promise<void> {
  answers.set('host_list', list);
  answers.set('identity_list', []);
  answers.set('group_list', [prod, lab]);
  answers.set('recent_list', [
    { host: pi, last_used_at: Date.now() - 3_600_000 },
    { host: db, last_used_at: Date.now() - 86_400_000 },
  ]);
  app = mount(MobileApp, { target });
  await vi.waitFor(() => expect(hosts.loaded).toBe(true));
  await vi.waitFor(() => expect(sessions.layoutLoaded).toBe(true));
}

const rowNames = () =>
  [...target.querySelectorAll('.mobile-host')].map(
    (row) => row.querySelector('strong, .name, b')?.textContent?.trim() ?? row.textContent?.trim(),
  );
const sheet = () => target.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');

function openSheet(name: string): HTMLElement {
  click(findByLabel(target, `Actions for ${name}`));
  return sheet() as HTMLElement;
}

describe('the first run', () => {
  it('shows the welcome screen with the three ways in when there are no hosts', async () => {
    await start([]);
    expect(target.querySelector('#onboarding-title')?.textContent).toContain('one tap away');
    findButton(target, 'Add your first host');
    findButton(target, 'Import from SSH config');
    findButton(target, 'Sign in to sync');
    findButton(target, 'Open local shell');
    expect(target.querySelector('.mobile-fab')).toBeNull();
  });

  it('opens the editor, the sync page and the import from the welcome screen', async () => {
    await start([]);
    click(findButton(target, 'Import from SSH config'));
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    expect(sheet()?.textContent).toMatch(/ssh config/i);
    window.history.back();
    await vi.waitFor(() => expect(sheet()).toBeNull());

    click(findButton(target, 'Sign in to sync'));
    await vi.waitFor(() => expect(route.route).toBe('sync'));
  });

  it('adds the first host from the welcome screen', async () => {
    await start([]);
    click(findButton(target, 'Add your first host'));
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
  });

  it('starts the local shell from the welcome screen', async () => {
    await start([]);
    answers.set('session_open_local', { id: 'android-local', shell: 'sh' });
    click(findButton(target, 'Open local shell'));
    await vi.waitFor(() => expect(callsOf('session_open_local')).toHaveLength(1));
    expect(route.route).toBe('sessions');
  });
});

describe('the host list', () => {
  it('groups hosts by folder, names the live and total count and offers the new-host button', async () => {
    await start();
    expect(target.querySelector('h1')?.textContent).toBe('Hosts');
    expect(target.textContent).toMatch(/3\s+hosts/);
    expect(target.querySelector('[aria-label="Production"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Unfiled"]')).not.toBeNull();
    // The mono line under a name: user@address:port.
    expect(target.textContent).toContain('deploy@web.test:22');
    click(findButton(target, 'New host'));
    expect(route.route).toBe('host-edit');
  });

  it('filters with the chips: favorites, a folder, and back to all', async () => {
    await start();
    expect(target.querySelectorAll('.mobile-host')).toHaveLength(3);

    click(findButton(target, 'Favorites'));
    await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(1));
    expect(target.querySelector('.mobile-host')?.textContent).toContain('web.test');

    click(findButton(target, 'Production'));
    await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(2));

    // The chip that is on turns it off again.
    click(findButton(target, 'Production'));
    await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(3));
    expect(findButton(target, 'All').getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when a chip leaves nothing, and shows all hosts again on request', async () => {
    await start([db, pi]);
    click(findButton(target, 'Favorites'));
    await vi.waitFor(() => expect(target.textContent).toContain('No matching hosts'));
    click(findButton(target, 'Show all hosts'));
    await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(2));
  });

  it('connects on a tap and opens the sheet on a long press (the context menu)', async () => {
    await start();
    answers.set('secret_has', true);
    answers.set('session_open', (args: { hostId: string }) => `session-${args.hostId}`);
    const row = [...target.querySelectorAll('.mobile-host')].find((entry) =>
      entry.textContent?.includes('db.test'),
    ) as HTMLElement;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    expect(sheet()?.textContent).toContain('DB');
    expect(callsOf('session_open')).toHaveLength(0);
    window.history.back();
    await vi.waitFor(() => expect(sheet()).toBeNull());

    click(row);
    await vi.waitFor(() => expect(callsOf('session_open')).toHaveLength(1));
  });

  it('says "Connected to <host>" once the first pane is up, and only once', async () => {
    await start();
    answers.set('secret_has', true);
    answers.set('session_open', (args: { hostId: string }) => `session-${args.hostId}`);
    const row = [...target.querySelectorAll('.mobile-host')].find((entry) =>
      entry.textContent?.includes('db.test'),
    ) as HTMLElement;
    click(row);
    await vi.waitFor(() => expect(sessions.activePane?.sessionId).toBe('session-host-db'));
    expect(notices.visible.map((notice) => notice.title)).not.toContain('Connected to DB');

    const pane = sessions.activePane as NonNullable<typeof sessions.activePane>;
    sessions.applyStatus(pane, { state: 'ready' });
    await vi.waitFor(() =>
      expect(notices.visible.map((notice) => notice.title)).toContain('Connected to DB'),
    );
    expect(notices.visible[0]?.kind).toBe('success');

    // A reconnect of the same pane is not announced again.
    notices.reset();
    sessions.applyStatus(pane, { state: 'closed', reason: 'lost' });
    sessions.applyStatus(pane, { state: 'ready' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(notices.visible).toHaveLength(0);
  });
});

describe('the search', () => {
  it('opens a search view that is never blank and closes with Cancel or Back', async () => {
    await start();
    click(findByLabel(target, 'Search hosts'));
    await vi.waitFor(() =>
      expect(target.querySelector('section[aria-label="Search hosts"]')).not.toBeNull(),
    );
    const view = target.querySelector('section[aria-label="Search hosts"]') as HTMLElement;
    // With nothing typed: the hosts used last and the favorites.
    expect(view.querySelector('[aria-label="Recent hosts"]')).not.toBeNull();
    expect(view.querySelector('[aria-label="Favorite hosts"]')).not.toBeNull();
    expect(view.textContent).toContain('web.test');

    click(findButton(view, 'Cancel'));
    await vi.waitFor(() =>
      expect(target.querySelector('section[aria-label="Search hosts"]')).toBeNull(),
    );

    click(findByLabel(target, 'Search hosts'));
    await vi.waitFor(() =>
      expect(target.querySelector('section[aria-label="Search hosts"]')).not.toBeNull(),
    );
    // A finger is slower than the step out of the history that Cancel started.
    await overlaysSettled();
    window.history.back();
    await vi.waitFor(() =>
      expect(target.querySelector('section[aria-label="Search hosts"]')).toBeNull(),
    );
    expect(route.route).toBe('hosts');
  });

  it('filters the list while typing', async () => {
    await start();
    click(findByLabel(target, 'Search hosts'));
    await vi.waitFor(() =>
      expect(target.querySelector('input[aria-label="Search hosts"]')).not.toBeNull(),
    );
    type(target.querySelector('input[aria-label="Search hosts"]') as HTMLInputElement, 'pi.test');
    await vi.waitFor(() => {
      const found = [...target.querySelectorAll('.mobile-host')].map((entry) => entry.textContent);
      expect(found).toHaveLength(1);
      expect(found[0]).toContain('pi.test');
    });
  });
});

describe('the quick-action sheet of a host', () => {
  it('shows the host, its address and the three tiles', async () => {
    await start();
    const open = openSheet('Web');
    expect(open.querySelector('h2')?.textContent).toBe('Web');
    expect(open.textContent).toContain('deploy@web.test:22');
    findButton(open, 'Connect');
    findButton(open, 'Files');
    findButton(open, 'Edit');
  });

  it('is closed first by the Back gesture, which does not leave the page', async () => {
    await start();
    openSheet('DB');
    expect(sheet()).not.toBeNull();
    window.history.back();
    await vi.waitFor(() => expect(sheet()).toBeNull());
    expect(route.route).toBe('hosts');
    expect(target.querySelectorAll('.mobile-host')).toHaveLength(3);
  });

  it('opens the editor from the Edit tile', async () => {
    await start();
    click(findButton(openSheet('DB'), 'Edit'));
    await vi.waitFor(() => expect(route.route).toBe('host-edit'));
    expect(route.editHost?.id).toBe('host-db');
  });

  it('toggles the favorite and says which way it goes', async () => {
    await start();
    answers.set('host_set_favorite', undefined);
    click(findButton(openSheet('DB'), 'Add to favorites'));
    await vi.waitFor(() => expect(callsOf('host_set_favorite')).toHaveLength(1));
    expect(callsOf('host_set_favorite')[0]?.args).toMatchObject({ id: 'host-db', favorite: true });

    await vi.waitFor(() => expect(sheet()).toBeNull());
    click(findButton(openSheet('Web'), 'Remove from favorites'));
    await vi.waitFor(() => expect(callsOf('host_set_favorite')).toHaveLength(2));
    expect(callsOf('host_set_favorite')[1]?.args).toMatchObject({
      id: 'host-web',
      favorite: false,
    });
  });

  it('duplicates a host as a copy with its own id', async () => {
    await start();
    answers.set('host_save', (args: { host: Host }) => args.host);
    click(findButton(openSheet('DB'), 'Duplicate'));
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    const saved = callsOf('host_save')[0]?.args?.host as Host;
    expect(saved.name).toBe('DB (copy)');
    expect(saved.id).not.toBe('host-db');
    expect(saved.address).toBe('db.test');
  });

  it('moves a host to another folder through a second page of the sheet', async () => {
    await start();
    answers.set('host_save', (args: { host: Host }) => args.host);
    const open = openSheet('Garage pi');
    // The row also shows where the host is now: match its label's start.
    click(
      [...open.querySelectorAll('button')].find((button) =>
        button.textContent?.trim().startsWith('Move to folder'),
      ) as HTMLElement,
    );
    await vi.waitFor(() =>
      expect(sheet()?.querySelector('h2')?.textContent).toBe('Move to folder'),
    );
    click(findButton(sheet() as HTMLElement, 'Home lab'));
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(callsOf('host_save')[0]?.args?.host).toMatchObject({ id: 'host-pi', group_id: lab.id });
  });

  it('asks before deleting, and deletes the host and its saved password on confirmation', async () => {
    await start();
    answers.set('host_delete', undefined);
    answers.set('secret_delete', undefined);
    click(findButton(openSheet('DB'), 'Delete host'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"]')).not.toBeNull());
    expect(target.querySelector('[role="alertdialog"] h2')?.textContent).toBe('Delete DB?');
    expect(callsOf('host_delete')).toHaveLength(0);

    // Cancel keeps the host.
    click(findButton(target.querySelector('[role="alertdialog"]') as HTMLElement, 'Cancel'));
    await vi.waitFor(() => expect(sheet()).toBeNull());
    expect(callsOf('host_delete')).toHaveLength(0);

    click(findButton(openSheet('DB'), 'Delete host'));
    await vi.waitFor(() => expect(target.querySelector('[role="alertdialog"]')).not.toBeNull());
    click(findButton(target.querySelector('[role="alertdialog"]') as HTMLElement, 'Delete host'));
    await vi.waitFor(() => expect(callsOf('host_delete')).toHaveLength(1));
    expect(callsOf('secret_delete')[0]?.args).toMatchObject({
      hostId: 'host-db',
      kind: 'password',
    });
    await vi.waitFor(() => expect(target.querySelectorAll('.mobile-host')).toHaveLength(2));
  });
});

describe('the bottom navigation', () => {
  it('has four destinations and marks the current one', async () => {
    await start();
    const nav = target.querySelector('.mobile-nav') as HTMLElement;
    for (const label of ['Hosts', 'Sessions', 'Keys', 'Settings']) findButton(nav, label);
    expect(findButton(nav, 'Hosts').getAttribute('aria-current')).toBe('page');
    click(findButton(nav, 'Keys'));
    await vi.waitFor(() => expect(route.route).toBe('identities'));
    expect(findButton(nav, 'Keys').getAttribute('aria-current')).toBe('page');
  });
});
