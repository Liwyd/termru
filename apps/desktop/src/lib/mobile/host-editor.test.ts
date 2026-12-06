// @vitest-environment jsdom
/**
 * The host editor of the Android shell: grouped cards (Basics, Authentication,
 * Organize, a collapsed Advanced), a top bar with ✕ and Save, and Save host
 * pinned to the bottom edge. Every field of the old form is still there.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newHost } from '../host-form.svelte';
import { overlaysSettled } from '../overlay-history';
import { hosts } from '../stores/hosts.svelte';
import { route } from '../stores/route.svelte';
import { unsaved } from '../stores/unsaved.svelte';
import { click, findButton, newTarget, stubBrowserApis, type } from '../test-support/dom';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import type { Group, Host, Identity, Tag } from '../types';
import HostEditor from './HostEditor.svelte';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

const stamp = '2026-01-01T00:00:00Z';
const folder: Group = {
  id: 'g-prod',
  name: 'Production',
  parent_id: null,
  sort_order: 0,
  created_at: stamp,
  updated_at: stamp,
  deleted: false,
};
const tag = (id: string, name: string): Tag => ({
  id,
  name,
  color: null,
  created_at: stamp,
  updated_at: stamp,
  deleted: false,
});
const key: Identity = {
  id: 'key-1',
  name: 'work-ed25519',
  comment: null,
  fingerprint: 'SHA256:abc',
  created_at: stamp,
  updated_at: stamp,
  deleted: false,
};
const web: Host = {
  ...newHost(),
  id: 'host-web',
  name: 'Web',
  address: 'web.test',
  username: 'deploy',
};
const db: Host = { ...web, id: 'host-db', name: 'DB', address: 'db.test' };

let target: HTMLElement;
let app: ReturnType<typeof mount> | undefined;

beforeEach(() => {
  resetTauriMock();
  stubBrowserApis();
  answers.set('host_save', (args: { host: Host }) => args.host);
  answers.set('secret_has', false);
  hosts.hosts = [web, db];
  hosts.groups = [folder];
  hosts.tags = [tag('t-prod', 'prod'), tag('t-api', 'api')];
  hosts.identities = [key];
  hosts.passwordStored = {};
  route.route = 'host-edit';
  window.history.replaceState({}, '', '/#host-edit');
  target = newTarget();
});

afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  target.remove();
  await overlaysSettled();
});

function edit(host: Host | null): void {
  app = mount(HostEditor, { target, props: { host } });
  flushSync();
}

const field = (id: string): HTMLInputElement => target.querySelector<HTMLInputElement>(`#${id}`)!;

/** Submits the editor's form from one of its buttons, as a tap does. */
function submit(button: HTMLButtonElement): void {
  document
    .getElementById('he-form')!
    .dispatchEvent(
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

function radio(label: string, root: ParentNode = document): HTMLElement {
  const found = Array.from(root.querySelectorAll<HTMLElement>('[role="radio"]')).find((candidate) =>
    candidate.textContent?.trim().startsWith(label),
  );
  if (!found) throw new Error(`radio "${label}" not found`);
  return found;
}

const saveHost = (): HTMLButtonElement => findButton(target, 'Save host');
const savedHost = (index = 0): Host => callsOf('host_save')[index]?.args?.host as Host;

describe('the layout', () => {
  it('groups the fields in cards under a bar with ✕ and Save', () => {
    edit(web);
    const text = target.textContent ?? '';
    expect(text).toContain('Edit host');
    for (const group of ['Basics', 'Authentication', 'Organize', 'Advanced']) {
      expect(text).toContain(group);
    }
    expect(target.querySelectorAll('.m-card').length).toBeGreaterThanOrEqual(4);
    expect(target.querySelector('[aria-label="Cancel"]')).not.toBeNull();
    expect(findButton(target, 'Save')).toBeTruthy();
    // Save host is in the foot that rests on the bottom edge.
    expect(saveHost().closest('.foot')).not.toBeNull();
    expect(field('he-name').value).toBe('Web');
    expect(field('he-address').value).toBe('web.test');
    expect(field('he-port').value).toBe('22');
    expect(field('he-user').value).toBe('deploy');
  });

  it('is called New host for a host that does not exist yet', () => {
    edit(null);
    expect(target.querySelector('h1')?.textContent).toBe('New host');
    expect(target.textContent).not.toContain('Remove host…');
  });

  it('keeps Advanced closed until it is asked for', () => {
    edit(web);
    const header = document.getElementById('he-adv')!;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('he-adv-body')).toBeNull();
    click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    for (const part of [
      'Terminal type',
      'Keepalive (s)',
      'Jump hosts',
      'Authentication order',
      'Port forwards',
      'Remote startup',
    ]) {
      expect(target.textContent).toContain(part);
    }
  });
});

describe('saving', () => {
  it('refuses an empty host with a reason next to each field, and sends nothing', () => {
    edit(null);
    submit(saveHost());
    expect(target.textContent).toContain('Name is required.');
    expect(target.textContent).toContain('Address is required.');
    expect(target.textContent).toContain('Username is required.');
    expect(field('he-name').getAttribute('aria-invalid')).toBe('true');
    expect(callsOf('host_save')).toHaveLength(0);
  });

  it('saves the typed values from Save host and leaves the editor', async () => {
    edit(null);
    type(field('he-name'), 'Atlas');
    type(field('he-address'), 'atlas.test');
    type(field('he-user'), 'ops');
    type(field('he-port'), '2222');
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost()).toMatchObject({
      name: 'Atlas',
      address: 'atlas.test',
      username: 'ops',
      port: 2222,
      auth: { type: 'password' },
    });
  });

  it('says a bad port next to the port, not as a toast', () => {
    edit(web);
    type(field('he-port'), '220000');
    submit(saveHost());
    expect(target.textContent).toContain('Port must be a whole number from 1 to 65535.');
    // The reason is said once, next to the field, and the field takes the focus.
    expect(target.textContent?.split('Port must be a whole number').length).toBe(2);
    expect(field('he-port').getAttribute('aria-invalid')).toBe('true');
    expect(callsOf('host_save')).toHaveLength(0);
  });
});

describe('authentication', () => {
  it('is a segmented choice, and a key is picked from a sheet', async () => {
    edit(web);
    const password = radio('Password');
    expect(password.getAttribute('aria-checked')).toBe('true');
    click(radio('Private key'));
    expect(radio('Private key').getAttribute('aria-checked')).toBe('true');
    // The only key is chosen for the user.
    expect(row('Private key').textContent).toContain('work-ed25519');

    click(row('Private key'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain('SHA256:abc');
    click(radio('work-ed25519', sheet));
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost().auth).toEqual({ type: 'private_key', identity_id: 'key-1' });
  });

  it('sends the user to Keys when there is no key yet', () => {
    hosts.identities = [];
    edit(web);
    click(radio('Private key'));
    expect(target.textContent).toContain('Import or generate a key from Keys first.');
    submit(saveHost());
    expect(callsOf('host_save')).toHaveLength(0);
  });

  it('offers to forget a saved password', async () => {
    answers.set('secret_has', true);
    edit(web);
    await vi.waitFor(() => expect(() => row('Forget saved password')).not.toThrow());
    click(row('Forget saved password'));
    await vi.waitFor(() => expect(callsOf('secret_delete')).toHaveLength(1));
    expect(callsOf('secret_delete')[0].args).toEqual({ hostId: 'host-web', kind: 'password' });
  });
});

describe('organizing', () => {
  it('picks the folder from a sheet', async () => {
    edit(web);
    expect(row('Folder').textContent).toContain('No folder');
    click(row('Folder'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    click(radio('Production', document.querySelector('[role="dialog"]')!));
    expect(row('Folder').textContent).toContain('Production');
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost().group_id).toBe('g-prod');
  });

  it('shows the tags as chips that can be removed, and adds from a sheet', async () => {
    edit({ ...web, tags: ['t-prod'] });
    const chips = () => Array.from(target.querySelectorAll('.m-chip:not(.add)'));
    expect(chips().map((chip) => chip.textContent?.trim())).toEqual(['#prod']);

    click(findButton(target, 'Add tag'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const checkbox = Array.from(
      document.querySelectorAll<HTMLElement>('[role="dialog"] [role="checkbox"]'),
    ).find((candidate) => candidate.textContent?.includes('#api'))!;
    click(checkbox);
    expect(chips().map((chip) => chip.textContent?.trim())).toEqual(['#prod', '#api']);

    click(target.querySelector('[aria-label="Remove tag prod"]')!);
    expect(chips().map((chip) => chip.textContent?.trim())).toEqual(['#api']);
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost().tags).toEqual(['t-api']);
  });

  it('has no tag row while the library has no tags', () => {
    hosts.tags = [];
    edit(web);
    expect(target.textContent).not.toContain('Add tag');
  });

  it('switches favorite, and keeps notes', async () => {
    edit(web);
    const favorite = target.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(favorite.getAttribute('aria-checked')).toBe('false');
    click(favorite);
    expect(favorite.getAttribute('aria-checked')).toBe('true');
    type(target.querySelector<HTMLInputElement>('#he-notes')!, 'Primary web server');
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost()).toMatchObject({ favorite: true, description: 'Primary web server' });
  });
});

describe('advanced', () => {
  it('adds a jump host, an environment variable and a port forward, and saves them', async () => {
    edit(web);
    click(document.getElementById('he-adv')!);

    const hop = document.getElementById('he-hop') as HTMLSelectElement;
    expect(Array.from(hop.options).map((option) => option.text)).toEqual(['Choose a host…', 'DB']);
    type(hop, 'host-db');
    expect(target.textContent).toContain('DB');
    expect(target.querySelector('[aria-label="Move jump host up"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Remove jump host"]')).not.toBeNull();

    click(row('Add environment variable'));
    const name = target.querySelector<HTMLInputElement>('[id^="he-envn-"]')!;
    const value = target.querySelector<HTMLInputElement>('[id^="he-envv-"]')!;
    type(name, 'LANG');
    type(value, 'C.UTF-8');

    click(row('Add port forward'));
    expect(target.querySelector('[aria-label="Remove forward"]')).not.toBeNull();
    expect(target.textContent).toContain('Bind address');
    expect(target.textContent).toContain('Target host');
    click(target.querySelector('[aria-label="Remove forward"]')!);
    expect(target.querySelector('[aria-label="Remove forward"]')).toBeNull();

    type(field('he-startup'), 'tmux attach');
    submit(saveHost());
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect(savedHost()).toMatchObject({
      jump_chain: ['host-db'],
      env: [{ name: 'LANG', value: 'C.UTF-8' }],
      startup_command: 'tmux attach',
    });
  });

  it('reorders the authentication methods when the order is customised', () => {
    edit(web);
    click(document.getElementById('he-adv')!);
    const custom = Array.from(target.querySelectorAll<HTMLElement>('[role="switch"]')).find(
      (candidate) => candidate.textContent?.includes('Customize order'),
    )!;
    click(custom);
    expect(target.querySelector('[aria-label="Move method down"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Remove method"]')).not.toBeNull();
  });

  it('opens Advanced when a save is refused for a field inside it', async () => {
    edit({ ...web, term: 'x'.repeat(200) });
    expect(document.getElementById('he-adv')!.getAttribute('aria-expanded')).toBe('false');
    submit(saveHost());
    await vi.waitFor(() =>
      expect(document.getElementById('he-adv')!.getAttribute('aria-expanded')).toBe('true'),
    );
    expect(callsOf('host_save')).toHaveLength(0);
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('he-term'));
  });
});

describe('leaving', () => {
  it('asks before discarding edits', async () => {
    edit(web);
    type(field('he-name'), 'Unsaved');
    click(target.querySelector('[aria-label="Cancel"]')!);
    expect(document.body.textContent).toContain('Discard changes?');
    click(findButton(document.body, 'Keep editing'));
    expect(unsaved.question).toBeNull();
    expect(route.route).toBe('host-edit');
  });

  it('removes a host only after a question', async () => {
    answers.set('host_delete', true);
    edit(web);
    click(row('Remove host…'));
    expect(target.textContent).toContain('Remove Web from saved hosts?');
    expect(callsOf('host_delete')).toHaveLength(0);
    click(findButton(target, 'Keep host'));
    expect(target.textContent).not.toContain('Remove Web from saved hosts?');
  });
});
