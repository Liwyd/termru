// @vitest-environment jsdom
/**
 * The folders page (frame 5): the tree with its counts, the list of what is
 * in the selected folder, Move, the edit rail with the cycle guard (in the
 * page and again from the backend) and the delete confirmation.
 */

import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FoldersPage from './FoldersPage.svelte';
import Sidebar from '../components/Sidebar.svelte';
import { hosts } from '../stores/hosts.svelte';
import { route } from '../stores/route.svelte';
import { sessions, type Pane } from '../stores/sessions.svelte';
import { notices } from '../notify.svelte';
import { noticeText } from '../test-support/notices';
import { click, findButton, newTarget, stubBrowserApis, type } from '../test-support/dom';
import { answers, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import type { Group, Host } from '../types';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

function group(id: string, name: string, parent: string | null = null, sort = 0): Group {
  return {
    id,
    name,
    parent_id: parent,
    sort_order: sort,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted: false,
  };
}

function host(id: string, groupId: string | null): Host {
  return {
    id,
    name: id,
    address: `${id}.test`,
    port: 22,
    username: 'ops',
    auth: { type: 'agent' },
    group_id: groupId,
    tags: [],
    favorite: false,
    description: null,
    term: 'xterm-256color',
    keepalive_seconds: 0,
    sort_order: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    deleted: false,
  };
}

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;

function mountPage(): void {
  component = mount(FoldersPage, { target });
  flushSync();
}

function treeItem(label: string): HTMLButtonElement {
  const found = Array.from(target.querySelectorAll<HTMLButtonElement>('button.item')).find(
    (button) => button.querySelector('.label')?.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no tree item "${label}"`);
  return found;
}

function field(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

function dialog(): HTMLElement | null {
  return document.body.querySelector('[role="alertdialog"]');
}

beforeEach(() => {
  resetTauriMock();
  stubBrowserApis();
  hosts.groups = [
    group('prod', 'Production', null, 0),
    group('eu', 'Europe', 'prod', 1),
    group('edge', 'Edge', 'prod', 2),
    group('sand', 'Sandbox', null, 3),
  ];
  hosts.hosts = [
    host('atlas', 'eu'),
    host('relay', 'edge'),
    host('staging', 'sand'),
    host('build', 'sand'),
    host('archive', null),
  ];
  hosts.identities = [];
  hosts.tags = [];
  hosts.saveError = null;
  hosts.folderSelection = 'all';
  notices.reset();
  target = newTarget();
  answers.set('group_save', (args: unknown) => (args as { group: Group }).group);
  answers.set('host_save', (args: unknown) => (args as { host: Host }).host);
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  target.remove();
  document.body.replaceChildren();
});

describe('the page', () => {
  it('has the page anatomy: the tree, the hosts, the inspector', () => {
    mountPage();
    expect(target.querySelector('nav[aria-label="Breadcrumb"], .description')).toBeNull();
    expect(target.querySelector('header.head h1')?.textContent).toBe('Folders');
    expect(target.textContent).not.toContain('Organize connections in a small');
    expect(target.querySelector('header.head')?.contains(findButton(target, 'New folder'))).toBe(
      true,
    );
    expect(target.querySelector('nav[aria-label="Folders"]')).not.toBeNull();
    expect(target.querySelector('section.detail')).not.toBeNull();
    expect(target.querySelector('aside.insp[aria-label="Edit folder"]')).not.toBeNull();
    // No modal covers the nav.
    expect(target.querySelector('[aria-modal]')).toBeNull();
  });

  it('draws the tree with its counts and the unfiled hosts', () => {
    mountPage();
    const rows = Array.from(target.querySelectorAll('button.item')).map((button) =>
      [
        button.querySelector('.label')?.textContent,
        button.querySelector('.count')?.textContent,
      ].join(':'),
    );
    expect(rows).toEqual([
      'All hosts:5',
      'Production:2',
      'Europe:1',
      'Edge:1',
      'Sandbox:2',
      'Unfiled:1',
    ]);
    expect(treeItem('All hosts').getAttribute('aria-current')).toBe('true');
  });

  it('selecting a folder lists its hosts and fills the inspector', () => {
    mountPage();
    click(treeItem('Europe'));
    expect(target.querySelector('h2')?.textContent).toBe('Europe');
    expect(target.querySelector('.trail')?.textContent).toBe('Production');
    expect(target.querySelector('.count-label')?.textContent).toBe('1 host');
    const names = Array.from(target.querySelectorAll('.hostlist .host-name')).map(
      (el) => el.textContent,
    );
    expect(names).toEqual(['atlas']);
    expect(field('folder-name').value).toBe('Europe');
    expect(field('folder-parent').value).toBe('prod');
    expect(target.querySelector('aside.insp .insp-title')?.textContent?.trim()).toBe('Europe');
    expect(target.querySelector('aside.insp')?.getAttribute('aria-label')).toBe('Edit folder');
  });

  it('a parent folder lists the hosts of its subfolders too, as its count says', () => {
    mountPage();
    click(treeItem('Production'));
    expect(target.querySelector('.count-label')?.textContent).toContain('2 hosts');
    expect(target.querySelector('.count-label')?.textContent).toContain('2 subfolders');
    const lines = Array.from(target.querySelectorAll('.hostlist .target')).map(
      (el) => el.textContent,
    );
    expect(lines).toEqual([
      'ops@atlas.test:22 · Production / Europe',
      'ops@relay.test:22 · Production / Edge',
    ]);
  });

  it('Unfiled lists the hosts without a folder', () => {
    mountPage();
    click(treeItem('Unfiled'));
    expect(
      Array.from(target.querySelectorAll('.hostlist .host-name')).map((el) => el.textContent),
    ).toEqual(['archive']);
  });

  it('the inspector of "All hosts" explains that it is a view, not a folder', () => {
    mountPage();
    expect(target.querySelector('aside.insp form')).toBeNull();
    expect(target.querySelector('aside.insp')?.textContent).toContain(
      'is a view of your hosts, not a folder',
    );
  });

  it('says so when the folder is empty', () => {
    hosts.groups = [...hosts.groups, group('empty', 'Empty')];
    mountPage();
    click(treeItem('Empty'));
    expect(target.textContent).toContain('No hosts in “Empty” yet.');
  });

  it('lists many hosts a page at a time', () => {
    hosts.hosts = Array.from({ length: 120 }, (_, i) =>
      host(`h${String(i).padStart(3, '0')}`, null),
    );
    mountPage();
    expect(target.querySelectorAll('.hostlist .host').length).toBe(50);
    click(treeItem('All hosts'));
    click(findButton(target, 'Show 70 more of 70'));
    expect(target.querySelectorAll('.hostlist .host').length).toBe(120);
  });
});

describe('the inspector content arrives', () => {
  const content = () => target.querySelector('aside.insp .content');
  const choose = (label: string, detail: number) => {
    treeItem(label).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    flushSync();
  };

  it('cross-fades when a click chooses a folder, and not when a key does', () => {
    mountPage();
    choose('Sandbox', 1);
    expect(content()?.classList.contains('fade')).toBe(true);
    // Enter and Space click with a detail of 0: nothing a key starts is animated.
    choose('Europe', 0);
    expect(content()?.classList.contains('fade')).toBe(false);
  });

  it('does not move when the page opens on a folder', () => {
    hosts.folderSelection = 'sand';
    mountPage();
    expect(target.querySelector('aside.insp form')).not.toBeNull();
    // The first paint is not "a click chose it".
    expect(content()?.classList.contains('fade')).toBe(false);
    hosts.folderSelection = 'all';
  });

  it("replaces the form with the next folder's own values", () => {
    mountPage();
    choose('Sandbox', 1);
    expect(field('folder-name').value).toBe('Sandbox');
    choose('Europe', 1);
    expect(field('folder-name').value).toBe('Europe');
    expect(field('folder-parent').value).toBe('prod');
  });
});

describe('the status of a host in the list', () => {
  function openSession(name: string, status: Pane['status'] = { state: 'ready' }): Pane {
    const tab = sessions.open(hosts.hosts.find((entry) => entry.id === name) as Host, {});
    const pane = sessions.activePaneOf(tab) as Pane;
    pane.sessionId = `s-${name}`;
    sessions.applyStatus(pane, status);
    flushSync();
    return pane;
  }

  afterEach(() => {
    for (const tab of [...sessions.tabs]) sessions.tabs = sessions.tabs.filter((t) => t !== tab);
  });

  it('is a green dot and the word Live, as on the Hosts page, not a champagne pill', () => {
    openSession('atlas');
    mountPage();
    click(treeItem('Europe'));
    const word = target.querySelector('.host .status .word');
    expect(word?.textContent?.trim()).toBe('Live');
    expect(word?.classList.contains('live')).toBe(true);
    expect(word?.querySelector('.dot')).not.toBeNull();
    expect(target.querySelector('.badge')).toBeNull();
    expect(target.textContent).not.toContain('Connected');
  });

  it('says Disconnected in amber and Failed in red', () => {
    const lost = openSession('atlas');
    sessions.applyStatus(lost, { state: 'closed', reason: 'gave up' });
    openSession('relay', { state: 'failed', category: 'network', message: 'down' });
    mountPage();
    click(treeItem('Production'));
    const words = Array.from(target.querySelectorAll('.host .status .word')).map((el) => [
      el.textContent?.trim(),
      el.classList.contains('warn') ? 'warn' : el.classList.contains('err') ? 'err' : 'live',
    ]);
    expect(words).toEqual([
      ['Disconnected', 'warn'],
      ['Failed', 'err'],
    ]);
  });
});

describe('the tree and the sidebar point at one folder', () => {
  let side: ReturnType<typeof mount> | null = null;

  afterEach(() => {
    if (side) unmount(side);
    side = null;
  });

  const sideItem = (label: string) =>
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('aside nav button.item')).find(
      (button) => button.getAttribute('aria-label')?.startsWith(`${label},`),
    ) as HTMLButtonElement;

  it('shows the folder chosen here as the current one in the sidebar, and the other way round', () => {
    route.route = 'folders';
    const sideTarget = newTarget();
    side = mount(Sidebar, { target: sideTarget, props: { onpalette: () => {} } });
    mountPage();
    click(treeItem('Europe'));
    flushSync();
    expect(sideItem('Production / Europe').getAttribute('aria-current')).toBe('page');
    expect(treeItem('Europe').getAttribute('aria-current')).toBe('true');

    // A folder of the sidebar selects it on this page (it does not leave for Hosts).
    click(sideItem('Sandbox'));
    flushSync();
    expect(route.route).toBe('folders');
    expect(hosts.folderSelection).toBe('sand');
    expect(treeItem('Sandbox').getAttribute('aria-current')).toBe('true');
    expect(sideItem('Sandbox').getAttribute('aria-current')).toBe('page');
    expect(sideItem('Production / Europe').getAttribute('aria-current')).toBeNull();
    route.route = 'hosts';
  });

  it('gives a form for a new folder way to the folder the sidebar chose', () => {
    route.route = 'folders';
    const sideTarget = newTarget();
    side = mount(Sidebar, { target: sideTarget, props: { onpalette: () => {} } });
    mountPage();
    click(findButton(target, 'New folder'));
    expect(target.querySelector('aside.insp')?.textContent).toContain('New folder');
    click(sideItem('Sandbox'));
    flushSync();
    expect(target.querySelector('aside.insp')?.getAttribute('aria-label')).toBe('Edit folder');
    route.route = 'hosts';
  });

  it('away from the Folders page, the sidebar still shows a folder’s hosts', () => {
    route.route = 'sessions';
    const sideTarget = newTarget();
    side = mount(Sidebar, { target: sideTarget, props: { onpalette: () => {} } });
    click(sideItem('Sandbox'));
    flushSync();
    expect(route.route).toBe('hosts');
    expect(hosts.folderFilter).toBe('sand');
    hosts.folderFilter = '';
    route.route = 'hosts';
  });
});

describe('the tree keeps its selection in view', () => {
  it('scrolls the selected folder into view, on opening and on a new choice', async () => {
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.querySelector('.label')?.textContent?.trim() ?? '?');
    };
    try {
      hosts.folderSelection = 'sand';
      mountPage();
      await tick();
      expect(scrolled).toContain('Sandbox');
      click(treeItem('Europe'));
      await tick();
      expect(scrolled.at(-1)).toBe('Europe');
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
      hosts.folderSelection = 'all';
    }
  });
});

describe('moving hosts', () => {
  it('has one way to move a host: choose it where it is going', async () => {
    mountPage();
    click(treeItem('Sandbox'));
    // No second mechanism: no Move menu on a row, no list of examples.
    expect(target.querySelector('select[aria-label^="Move "]')).toBeNull();
    expect(target.querySelector('#available-label')).toBeNull();
    expect(target.textContent).not.toContain('examples');
    expect(target.querySelector('.pick-list')).toBeNull();

    // Choose hosts opens the searchable list; "Move here" moves one and says where.
    click(findButton(target, 'Choose hosts'));
    expect(target.querySelector('#available-label')?.textContent).toBe('Hosts in other folders');
    type(
      target.querySelector('input[aria-label="Search hosts to move"]') as HTMLInputElement,
      'atl',
    );
    expect(Array.from(target.querySelectorAll('.pick-name')).map((el) => el.textContent)).toEqual([
      'atlas',
    ]);
    click(target.querySelector('button[aria-label="Move atlas here"]') as HTMLElement);
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect((callsOf('host_save')[0].args?.host as Host).group_id).toBe('sand');
    await vi.waitFor(() =>
      expect(noticeText(notices.visible.at(-1))).toBe('Host moved. atlas · Sandbox'),
    );
    // The tree follows.
    await vi.waitFor(() =>
      expect(treeItem('Sandbox').querySelector('.count')?.textContent).toBe('3'),
    );
    expect(treeItem('Europe').querySelector('.count')?.textContent).toBe('0');
  });

  it('says the one-folder rule once, in one sentence, where the move is made', () => {
    mountPage();
    click(treeItem('Europe'));
    const text = target.textContent ?? '';
    expect(text.match(/exactly one folder/g)).toHaveLength(1);
    expect(text).toContain('A host lives in exactly one folder: choosing one moves it here.');
    expect(text).not.toContain('navigation, not copies');
    expect(text).not.toContain('credentials and active sessions are not changed');
    click(treeItem('Unfiled'));
    expect(target.textContent).toContain(
      'A host lives in exactly one folder: choosing one takes it out of its folder.',
    );
  });

  it('takes a host out of its folder, from Unfiled', async () => {
    mountPage();
    click(treeItem('Unfiled'));
    click(findButton(target, 'Choose hosts'));
    click(target.querySelector('button[aria-label="Move build here"]') as HTMLElement);
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect((callsOf('host_save')[0].args?.host as Host).group_id).toBeNull();
    await vi.waitFor(() =>
      expect(treeItem('Unfiled').querySelector('.count')?.textContent).toBe('2'),
    );
  });

  it('offers a host from another folder with "Move here" after "Choose hosts"', async () => {
    mountPage();
    click(treeItem('Europe'));
    // The list is there when asked for, not before.
    expect(target.querySelector('#available-label')).toBeNull();
    click(findButton(target, 'Choose hosts'));
    type(
      target.querySelector('input[aria-label="Search hosts to move"]') as HTMLInputElement,
      'arch',
    );
    const names = Array.from(target.querySelectorAll('.pick-name')).map((el) => el.textContent);
    expect(names).toEqual(['archive']);
    click(target.querySelector('button[aria-label="Move archive here"]') as HTMLElement);
    await vi.waitFor(() => expect(callsOf('host_save')).toHaveLength(1));
    expect((callsOf('host_save')[0].args?.host as Host).group_id).toBe('eu');
  });

  it('reports a store that refuses the move', async () => {
    mountPage();
    click(treeItem('Europe'));
    click(findButton(target, 'Choose hosts'));
    failures.set('host_save', 'the store is read-only');
    click(target.querySelector('button[aria-label="Move archive here"]') as HTMLElement);
    await vi.waitFor(() => expect(notices.visible.at(-1)?.kind).toBe('error'));
    expect(noticeText(notices.visible.at(-1))).toContain('the store is read-only');
    expect(treeItem('Europe').querySelector('.count')?.textContent).toBe('1');
  });

  it('has no "Choose hosts" for "All hosts": there is no "here"', () => {
    mountPage();
    expect(() => findButton(target, 'Choose hosts')).toThrow();
    expect(target.textContent).toContain('Choose a folder in the tree to move hosts into it.');
  });
});

describe('the edit rail and the cycle guard', () => {
  it('offers only legal parents: not itself, not its own subfolders', () => {
    mountPage();
    click(treeItem('Production'));
    const options = Array.from(
      (field('folder-parent') as unknown as HTMLSelectElement).options,
    ).map((option) => [option.value, option.disabled]);
    expect(options).toEqual([
      ['', false],
      ['prod', true],
      ['eu', true],
      ['edge', true],
      ['sand', false],
    ]);
    // One sentence for the rule, under the field it is about.
    const text = target.querySelector('aside.insp')?.textContent ?? '';
    expect(text).toContain('A folder cannot go inside itself or one of its subfolders.');
    expect(text).not.toContain('Or choose No parent');
    expect(text).not.toContain('cannot be its own parent');
  });

  it('refuses a forced illegal parent in the page, without asking the backend', async () => {
    mountPage();
    click(treeItem('Production'));
    // Even if a disabled option was somehow chosen, the page checks again.
    const select = field('folder-parent') as unknown as HTMLSelectElement;
    select.value = 'eu';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    click(findButton(target, 'Save folder'));
    await tick();
    expect(callsOf('group_save')).toHaveLength(0);
    expect(target.querySelector('aside.insp')?.textContent).toContain(
      'cannot move into one of its own subfolders',
    );
  });

  it('shows the backend refusal when the page offered something the backend refuses', async () => {
    mountPage();
    click(treeItem('Sandbox'));
    failures.set('group_save', 'group hierarchy contains a cycle');
    type(field('folder-name'), 'Sandbox 2');
    click(findButton(target, 'Save folder'));
    await vi.waitFor(() =>
      expect(target.querySelector('.form-error')?.textContent).toBe(
        'group hierarchy contains a cycle',
      ),
    );
  });

  it('renames a folder and moves it under another', async () => {
    mountPage();
    click(treeItem('Sandbox'));
    type(field('folder-name'), 'Staging');
    type(field('folder-parent'), 'prod');
    click(findButton(target, 'Save folder'));
    await vi.waitFor(() => expect(callsOf('group_save')).toHaveLength(1));
    expect(callsOf('group_save')[0].args?.group).toMatchObject({
      id: 'sand',
      name: 'Staging',
      parent_id: 'prod',
    });
    await vi.waitFor(() =>
      expect(noticeText(notices.visible.at(-1))).toBe('Folder saved. Staging'),
    );
    expect(treeItem('Staging').getAttribute('aria-current')).toBe('true');
  });

  it('does not save an empty name', async () => {
    mountPage();
    click(treeItem('Sandbox'));
    type(field('folder-name'), '   ');
    click(findButton(target, 'Save folder'));
    await tick();
    expect(callsOf('group_save')).toHaveLength(0);
    expect(field('folder-name').getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('folder-name-message')?.textContent).toBe(
      'A folder needs a name.',
    );
  });

  it('keeps Save folder disabled, with its reason, while nothing changed', () => {
    mountPage();
    click(treeItem('Sandbox'));
    const save = findButton(target, 'Save folder');
    expect(save.disabled).toBe(true);
    expect(save.title).toBe('No changes to save');
    type(field('folder-name'), 'Other');
    expect(save.disabled).toBe(false);
    click(findButton(target, 'Cancel'));
    expect(field('folder-name').value).toBe('Sandbox');
  });

  it('"New folder" opens the rail blank, with the selected folder as the parent', async () => {
    mountPage();
    click(treeItem('Production'));
    click(findButton(target, 'New folder'));
    await tick();
    expect(target.querySelector('aside.insp')?.getAttribute('aria-label')).toBe('New folder');
    expect(target.querySelector('aside.insp .insp-title')?.textContent?.trim()).toBe('New folder');
    expect(field('folder-name').value).toBe('');
    expect(field('folder-parent').value).toBe('prod');
    expect(document.activeElement).toBe(field('folder-name'));

    type(field('folder-name'), 'Asia');
    click(findButton(target, 'Create folder'));
    await vi.waitFor(() => expect(callsOf('group_save')).toHaveLength(1));
    expect(callsOf('group_save')[0].args?.group).toMatchObject({ name: 'Asia', parent_id: 'prod' });
    await vi.waitFor(() => expect(noticeText(notices.visible.at(-1))).toBe('Folder created. Asia'));
    // The new folder is selected and its rail edits it.
    expect(treeItem('Asia').getAttribute('aria-current')).toBe('true');
    expect(target.querySelector('aside.insp')?.getAttribute('aria-label')).toBe('Edit folder');
    expect(target.querySelector('aside.insp .insp-title')?.textContent?.trim()).toBe('Asia');
  });

  it('a refreshed list does not wipe what is being typed', () => {
    mountPage();
    click(treeItem('Sandbox'));
    type(field('folder-name'), 'Typing…');
    hosts.groups = hosts.groups.map((entry) => ({ ...entry }));
    flushSync();
    expect(field('folder-name').value).toBe('Typing…');
  });
});

describe('deleting a folder', () => {
  it('asks first, and says what happens to the hosts and the subfolders', async () => {
    mountPage();
    click(treeItem('Production'));
    click(findButton(target, 'Delete folder'));
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('Delete “Production”?');
    expect(text).toContain('2 subfolders in “Production” move to the top level');
    expect(text).toContain('No host is deleted and running sessions are not affected.');
    // The safe answer holds the focus.
    await vi.waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe('Cancel'));
    expect(callsOf('group_delete')).toHaveLength(0);
  });

  it('names the folder the hosts move up to', async () => {
    mountPage();
    click(treeItem('Europe'));
    click(findButton(target, 'Delete folder'));
    await vi.waitFor(() =>
      expect(dialog()?.textContent).toContain('1 host in “Europe” moves up to “Production”'),
    );
  });

  it('deletes only after the confirmation, and not at all when cancelled', async () => {
    mountPage();
    click(treeItem('Europe'));
    click(findButton(target, 'Delete folder'));
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    click(findButton(dialog() as HTMLElement, 'Cancel'));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(callsOf('group_delete')).toHaveLength(0);

    answers.set('group_list', [
      group('prod', 'Production'),
      group('edge', 'Edge', 'prod'),
      group('sand', 'Sandbox'),
    ]);
    answers.set('host_list', [host('atlas', 'prod'), host('relay', 'edge'), host('archive', null)]);
    click(findButton(target, 'Delete folder'));
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    click(findButton(dialog() as HTMLElement, 'Delete folder'));
    await vi.waitFor(() => expect(callsOf('group_delete')).toHaveLength(1));
    expect(callsOf('group_delete')[0].args).toEqual({ id: 'eu' });
    await vi.waitFor(() =>
      expect(noticeText(notices.visible.at(-1))).toBe('Folder deleted. Europe'),
    );
    // The selection moved up to the parent, and the lists were read again.
    expect(target.querySelector('h2')?.textContent).toBe('Production');
    expect(() => treeItem('Europe')).toThrow();
  });

  it('reports a store that refuses the delete', async () => {
    mountPage();
    click(treeItem('Sandbox'));
    failures.set('group_delete', 'the store is read-only');
    click(findButton(target, 'Delete folder'));
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    click(findButton(dialog() as HTMLElement, 'Delete folder'));
    await vi.waitFor(() => expect(notices.visible.at(-1)?.kind).toBe('error'));
    expect(noticeText(notices.visible.at(-1))).toContain('the store is read-only');
  });
});
