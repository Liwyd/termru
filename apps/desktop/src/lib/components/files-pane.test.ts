// @vitest-environment jsdom
/**
 * The files of a session: what the pane draws for a folder, how the keyboard
 * and the pointer move through it, the questions it asks before it deletes or
 * replaces, how transfers show up through the notice facade, and the states
 * of a folder that cannot be shown.
 */

import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FilePrompts from './FilePrompts.svelte';
import FilesPane from './FilesPane.svelte';
import { notices } from '../notify.svelte';
import { filePrompts } from '../stores/file-prompts.svelte';
import { resetFiles } from '../stores/files.svelte';
import { sessions, type Pane } from '../stores/sessions.svelte';
import { click, findButton, newTarget, press, stubBrowserApis, type } from '../test-support/dom';
import {
  answers,
  callsOf,
  channels,
  resetTauriMock,
  type ChannelFake,
} from '../test-support/tauri-core-mock';
import type { FileEntry, FileListing, Host, TransferUpdate } from '../types';

const dialog = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
}));
const drag = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: unknown }) => void),
}));

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@tauri-apps/plugin-dialog', () => dialog);
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: (event: { payload: unknown }) => void) => {
      drag.handler = handler;
      return () => {
        drag.handler = null;
      };
    },
  }),
}));

const STAMP = '2026-01-01T00:00:00Z';
const HOME = '/home/ops';

function host(name: string): Host {
  return {
    id: `host-${name}`,
    name,
    address: `${name}.test`,
    port: 22,
    username: 'ops',
    auth: { type: 'agent' },
    group_id: null,
    tags: [],
    favorite: false,
    description: null,
    term: 'xterm-256color',
    keepalive_seconds: 0,
    sort_order: 0,
    created_at: STAMP,
    updated_at: STAMP,
    deleted: false,
  };
}

function entry(
  name: string,
  kind: FileEntry['kind'] = 'file',
  over: Partial<FileEntry> = {},
): FileEntry {
  return {
    name,
    path: `${HOME}/${name}`,
    kind,
    size: 1536,
    modified: 1_764_000_000,
    mode: kind === 'dir' ? 0o755 : 0o644,
    ...over,
  };
}

function listing(path: string, entries: FileEntry[], over: Partial<FileListing> = {}): FileListing {
  return { path, entries, truncated: false, total: entries.length, ...over };
}

const HOME_ENTRIES: FileEntry[] = [
  entry('logs', 'dir'),
  entry('projects', 'dir'),
  entry('current', 'symlink', { link_target: 'projects', link_kind: 'dir' }),
  entry('broken', 'symlink', { link_target: '/gone' }),
  entry('notes.txt'),
  entry('report.pdf', 'file', { size: 1_884_000 }),
];

/** A failure as the backend rejects: the message and the code. */
function reject(code: string, message: string): never {
  throw { code, message };
}

let target: HTMLElement;
let components: ReturnType<typeof mount>[] = [];
let pane: Pane;

/** What each folder answers; a function for a folder that fails. */
let folders: Record<string, () => FileListing>;

beforeEach(() => {
  vi.useRealTimers();
  resetTauriMock();
  resetFiles();
  stubBrowserApis();
  notices.reset();
  notices.setActions({});
  filePrompts.cancelAll();
  dialog.open.mockReset();
  dialog.save.mockReset();
  drag.handler = null;
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.layoutLoaded = true;
  folders = {
    '': () => listing(HOME, HOME_ENTRIES),
    [HOME]: () => listing(HOME, HOME_ENTRIES),
    [`${HOME}/projects`]: () =>
      listing(`${HOME}/projects`, [entry('atlas', 'dir', { path: `${HOME}/projects/atlas` })]),
    [`${HOME}/logs`]: () => listing(`${HOME}/logs`, []),
    '/home': () => listing('/home', [entry('ops', 'dir', { path: '/home/ops' })]),
    [`${HOME}/private`]: () => reject('permission_denied', `Permission denied: ${HOME}/private`),
    [`${HOME}/ghost`]: () => reject('not_found', `No such file or directory: ${HOME}/ghost`),
  };
  answers.set('sftp_list', (args: unknown) => {
    const path = (args as { path: string }).path;
    const folder = folders[path];
    if (!folder) return reject('not_found', `No such file or directory: ${path}`);
    return folder();
  });
  const tab = sessions.open(host('web-1'), {});
  pane = sessions.activePaneOf(tab) as Pane;
  pane.sessionId = 's1';
  sessions.applyStatus(pane, { state: 'ready' });
  target = newTarget();
});

afterEach(() => {
  for (const component of components) unmount(component);
  components = [];
  target.remove();
  document.body.replaceChildren();
  filePrompts.cancelAll();
});

/** Lets the promises of the backend and the effects settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    await Promise.resolve();
    flushSync();
    await tick();
  }
}

async function mountPane(focused = true): Promise<void> {
  components.push(mount(FilesPane, { target, props: { pane, focused } }));
  components.push(mount(FilePrompts, { target: newTarget() }));
  flushSync();
  await settle();
}

const grid = () => target.querySelector<HTMLElement>('[role="grid"]') as HTMLElement;
const rows = () =>
  Array.from(target.querySelectorAll<HTMLElement>('[role="row"][data-entry-path]'));
const names = () => rows().map((row) => row.querySelector('.name-text')?.textContent ?? '');
const selected = () =>
  rows()
    .filter((row) => row.getAttribute('aria-selected') === 'true')
    .map((row) => row.dataset.entryPath);
const crumbs = () =>
  Array.from(target.querySelectorAll('.crumb')).map((crumb) => crumb.textContent?.trim());
const button = (label: string) =>
  target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) as HTMLButtonElement;
const listedPaths = () => callsOf('sftp_list').map((call) => (call.args as { path: string }).path);

/** The question on screen (the dialogs of the file pane live in `document`). */
const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const answer = (label: string) => click(findButton(document.body, label));

function menuItems(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
    (item) => item.querySelector('.text')?.textContent?.trim() ?? '',
  );
}

/** Opens the menu of a row and lets the menu take the focus (it does so a moment later). */
async function rightClick(row: HTMLElement): Promise<void> {
  row.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 }),
  );
  flushSync();
  await settle();
}

function choose(label: string): void {
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (candidate) => candidate.querySelector('.text')?.textContent?.trim() === label,
  );
  if (!item) throw new Error(`no menu item ${label}`);
  click(item);
}

describe('a folder', () => {
  it('opens the home folder, with the folders first and a row for every entry', async () => {
    await mountPane();
    expect(callsOf('sftp_list')[0].args).toEqual({ sessionId: 's1', path: '' });
    expect(names()).toEqual(['current', 'logs', 'projects', 'broken', 'notes.txt', 'report.pdf']);
    expect(crumbs()).toEqual(['/', 'home', 'ops']);
    expect(grid().getAttribute('aria-label')).toBe(`Files in ${HOME}`);
    expect(target.querySelector('.columns .count')?.textContent).toBe('3 folders · 3 files');
  });

  it('writes sizes and dates for files, and says what a link points at', async () => {
    await mountPane();
    const row = (name: string) =>
      rows().find((candidate) => candidate.dataset.entryPath === `${HOME}/${name}`) as HTMLElement;
    expect(row('report.pdf').querySelector('.size')?.textContent).toBe('1.8 MB');
    expect(row('logs').querySelector('.size')?.textContent).toBe('');
    expect(row('notes.txt').querySelector('.time')?.textContent).toMatch(/^[A-Z][a-z]{2} [ \d]\d /);
    expect(row('current').querySelector('.link-target')?.textContent?.trim()).toBe('→ projects');
    expect(row('broken').querySelector('.link-target')?.textContent?.trim()).toBe('broken link');
    // A link to a folder opens as one.
    expect(row('current').dataset.entryFolder).toBe('true');
    expect(row('broken').dataset.entryFolder).toBe('false');
    // The row says what it is to a screen reader, and its path is the tooltip.
    expect(row('report.pdf').getAttribute('aria-label')).toMatch(
      /^report\.pdf, File, 1\.8 MB, modified /,
    );
    expect(row('broken').getAttribute('aria-label')).toContain('Broken link');
    expect(row('notes.txt').title).toContain(`${HOME}/notes.txt`);
    expect(row('notes.txt').title).toContain('rw-r--r--');
  });

  it('shows a skeleton while it loads and nothing is lost when the answer comes', async () => {
    let finish: (value: FileListing) => void = () => {};
    answers.set('sftp_list', () => new Promise<FileListing>((resolve) => (finish = resolve)));
    await mountPane();
    expect(target.querySelector('.loading')).not.toBeNull();
    expect(target.querySelector('.loading')?.textContent).toContain('Loading the home folder');
    expect(rows()).toHaveLength(0);
    finish(listing(HOME, HOME_ENTRIES));
    await settle();
    expect(target.querySelector('.loading')).toBeNull();
    expect(rows()).toHaveLength(6);
  });

  it('says so when the folder is empty, and how to fill it', async () => {
    folders[''] = () => listing(`${HOME}/logs`, []);
    await mountPane();
    expect(rows()).toHaveLength(0);
    expect(target.querySelector('.blank')?.textContent).toContain('This folder is empty');
    expect(target.querySelector('.blank')?.textContent).toContain('Drop files here');
  });

  it('says how many entries are not shown when the folder is too big', async () => {
    folders[''] = () => listing(HOME, HOME_ENTRIES, { truncated: true, total: 25_000 });
    await mountPane();
    expect(target.querySelector('.more')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Showing the first 6 of 25,000 entries in this folder.',
    );
  });
});

describe('moving around with the keyboard', () => {
  it('moves the selection with the arrows and keeps it in range', async () => {
    await mountPane();
    expect(document.activeElement).toBe(grid());
    expect(selected()).toEqual([]);
    press(grid(), 'ArrowDown');
    expect(selected()).toEqual([`${HOME}/current`]);
    press(grid(), 'ArrowDown');
    press(grid(), 'ArrowDown');
    expect(selected()).toEqual([`${HOME}/projects`]);
    expect(grid().getAttribute('aria-activedescendant')).toBe(
      rows().find((row) => row.dataset.entryPath === `${HOME}/projects`)?.id,
    );
    press(grid(), 'End');
    expect(selected()).toEqual([`${HOME}/report.pdf`]);
    press(grid(), 'ArrowDown');
    expect(selected()).toEqual([`${HOME}/report.pdf`]);
    press(grid(), 'Home');
    expect(selected()).toEqual([`${HOME}/current`]);
    press(grid(), 'ArrowUp');
    expect(selected()).toEqual([`${HOME}/current`]);
    press(grid(), 'PageDown');
    expect(selected()).toEqual([`${HOME}/report.pdf`]);
  });

  it('jumps to a name when letters are typed', async () => {
    await mountPane();
    press(grid(), 'n');
    expect(selected()).toEqual([`${HOME}/notes.txt`]);
    press(grid(), 'r');
    // `nr` matches nothing: the selection stays.
    expect(selected()).toEqual([`${HOME}/notes.txt`]);
  });

  it('opens a folder with Enter and goes up with Backspace, selecting where it came from', async () => {
    await mountPane();
    press(grid(), 'ArrowDown');
    press(grid(), 'ArrowDown');
    press(grid(), 'ArrowDown');
    expect(selected()).toEqual([`${HOME}/projects`]);
    press(grid(), 'Enter');
    await settle();
    expect(listedPaths().at(-1)).toBe(`${HOME}/projects`);
    expect(names()).toEqual(['atlas']);
    expect(crumbs()).toEqual(['/', 'home', 'ops', 'projects']);

    press(grid(), 'Backspace');
    await settle();
    expect(listedPaths().at(-1)).toBe(HOME);
    expect(selected()).toEqual([`${HOME}/projects`]);
  });

  it('opens a link to a folder as the folder it points to', async () => {
    // The server resolves the link: the folder shown is its target.
    folders[`${HOME}/current`] = () =>
      listing(`${HOME}/projects`, [entry('atlas', 'dir', { path: `${HOME}/projects/atlas` })]);
    await mountPane();
    press(grid(), 'Home');
    expect(selected()).toEqual([`${HOME}/current`]);
    press(grid(), 'Enter');
    await settle();
    expect(listedPaths().at(-1)).toBe(`${HOME}/current`);
    expect(crumbs()).toEqual(['/', 'home', 'ops', 'projects']);
  });

  it('does nothing for a file on Enter', async () => {
    await mountPane();
    press(grid(), 'End');
    const before = callsOf('sftp_list').length;
    press(grid(), 'Enter');
    await settle();
    expect(callsOf('sftp_list')).toHaveLength(before);
    expect(callsOf('sftp_download')).toHaveLength(0);
  });

  it('never goes above the root', async () => {
    folders['/'] = () => listing('/', [entry('home', 'dir', { path: '/home' })]);
    await mountPane();
    click(target.querySelector<HTMLButtonElement>('.crumb') as HTMLButtonElement);
    await settle();
    expect(crumbs()).toEqual(['/']);
    const count = callsOf('sftp_list').length;
    press(grid(), 'Backspace');
    await settle();
    expect(callsOf('sftp_list')).toHaveLength(count);
    expect(button('Parent folder').disabled).toBe(true);
  });

  it('goes to a folder from its breadcrumb', async () => {
    await mountPane();
    click(Array.from(target.querySelectorAll<HTMLButtonElement>('.crumb'))[1]);
    await settle();
    expect(listedPaths().at(-1)).toBe('/home');
  });

  it('refreshes with F5 and the button, keeping the list on screen meanwhile', async () => {
    await mountPane();
    press(grid(), 'ArrowDown');
    const before = callsOf('sftp_list').length;
    press(grid(), 'F5');
    await settle();
    expect(callsOf('sftp_list')).toHaveLength(before + 1);
    click(button('Refresh'));
    await settle();
    expect(callsOf('sftp_list')).toHaveLength(before + 2);
    // The selection survived both.
    expect(selected()).toEqual([`${HOME}/current`]);
  });

  it('keeps Ctrl+Shift+N for itself: the app does not add a host', async () => {
    await mountPane();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    press(grid(), 'N', { ctrlKey: true, shiftKey: true });
    window.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
    expect(target.querySelector('input[aria-label="Name of the new folder"]')).not.toBeNull();
  });
});

describe('the path bar', () => {
  it('becomes a field on a click, goes where it is told and goes back on Escape', async () => {
    await mountPane();
    click(button('Type a path'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    expect(field.value).toBe(HOME);
    expect(document.activeElement).toBe(field);
    type(field, '/home');
    press(field, 'Enter');
    await settle();
    expect(listedPaths().at(-1)).toBe('/home');
    expect(target.querySelector('input[aria-label="Path"]')).toBeNull();
    expect(document.activeElement).toBe(grid());

    click(button('Type a path'));
    await settle();
    const again = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    type(again, '/somewhere/else');
    press(again, 'Escape');
    await settle();
    expect(listedPaths().at(-1)).toBe('/home');
    expect(crumbs()).toEqual(['/', 'home']);
  });

  it('takes a relative path from the folder shown and leaves ~ to the server', async () => {
    await mountPane();
    press(grid(), 'l', { ctrlKey: true });
    await settle();
    let field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    type(field, 'projects');
    press(field, 'Enter');
    await settle();
    expect(listedPaths().at(-1)).toBe(`${HOME}/projects`);
    folders['~/logs'] = () => listing(`${HOME}/logs`, []);
    press(grid(), 'l', { ctrlKey: true });
    await settle();
    field = target.querySelector<HTMLInputElement>('input[aria-label="Path"]') as HTMLInputElement;
    type(field, '~/logs');
    press(field, 'Enter');
    await settle();
    expect(listedPaths().at(-1)).toBe('~/logs');
    expect(crumbs()).toEqual(['/', 'home', 'ops', 'logs']);
  });
});

describe('making, renaming and deleting', () => {
  it('makes a folder: Enter creates it, and it is selected afterwards', async () => {
    await mountPane();
    click(button('New folder'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Name of the new folder"]',
    ) as HTMLInputElement;
    expect(field.value).toBe('New folder');
    expect(document.activeElement).toBe(field);
    type(field, 'backups');
    folders[''] = folders[HOME] = () => listing(HOME, [...HOME_ENTRIES, entry('backups', 'dir')]);
    press(field, 'Enter');
    await settle();
    expect(callsOf('sftp_mkdir')[0].args).toEqual({ sessionId: 's1', path: `${HOME}/backups` });
    expect(selected()).toEqual([`${HOME}/backups`]);
    expect(target.querySelector('input[aria-label="Name of the new folder"]')).toBeNull();
  });

  it('says why a folder name cannot be used, and leaves the field open', async () => {
    await mountPane();
    click(button('New folder'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Name of the new folder"]',
    ) as HTMLInputElement;
    type(field, 'a/b');
    press(field, 'Enter');
    await settle();
    expect(callsOf('sftp_mkdir')).toHaveLength(0);
    expect(target.querySelector('.field-error')?.textContent).toBe('A name cannot contain a slash');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(target.querySelector('.field-error')?.id);
  });

  it('says so when the server has a folder of that name', async () => {
    answers.set('sftp_mkdir', () => reject('exists_dir', `${HOME}/logs already exists`));
    await mountPane();
    click(button('New folder'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Name of the new folder"]',
    ) as HTMLInputElement;
    type(field, 'logs');
    press(field, 'Enter');
    await settle();
    expect(target.querySelector('.field-error')?.textContent).toBe('“logs” already exists');
  });

  it('cancels a new folder with Escape, and does not ask the server', async () => {
    await mountPane();
    press(grid(), 'N', { ctrlKey: true, shiftKey: true });
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Name of the new folder"]',
    ) as HTMLInputElement;
    press(field, 'Escape');
    await settle();
    expect(target.querySelector('input[aria-label="Name of the new folder"]')).toBeNull();
    expect(callsOf('sftp_mkdir')).toHaveLength(0);
    expect(document.activeElement).toBe(grid());
  });

  it('renames with F2: the name without its extension is selected, Enter renames', async () => {
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'ArrowUp');
    expect(selected()).toEqual([`${HOME}/notes.txt`]);
    press(grid(), 'F2');
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="New name for notes.txt"]',
    ) as HTMLInputElement;
    expect(field.value).toBe('notes.txt');
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    type(field, 'todo.txt');
    press(field, 'Enter');
    await settle();
    expect(callsOf('sftp_rename')[0].args).toEqual({
      sessionId: 's1',
      from: `${HOME}/notes.txt`,
      to: `${HOME}/todo.txt`,
      overwrite: false,
    });
  });

  it('does nothing when the name did not change, and cancels with Escape', async () => {
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'F2');
    await settle();
    let field = target.querySelector<HTMLInputElement>('input.inline') as HTMLInputElement;
    press(field, 'Enter');
    await settle();
    expect(callsOf('sftp_rename')).toHaveLength(0);
    expect(target.querySelector('input.inline')).toBeNull();
    press(grid(), 'F2');
    await settle();
    field = target.querySelector<HTMLInputElement>('input.inline') as HTMLInputElement;
    type(field, 'x');
    press(field, 'Escape');
    await settle();
    expect(callsOf('sftp_rename')).toHaveLength(0);
    expect(target.querySelector('input.inline')).toBeNull();
  });

  it('asks before it replaces a file with a rename, and does it only when told to', async () => {
    let calls = 0;
    answers.set('sftp_rename', (args: unknown) => {
      calls += 1;
      if (!(args as { overwrite: boolean }).overwrite) {
        return reject('exists', `${HOME}/report.pdf already exists`);
      }
      return null;
    });
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'ArrowUp');
    press(grid(), 'F2');
    await settle();
    const field = target.querySelector<HTMLInputElement>('input.inline') as HTMLInputElement;
    type(field, 'report.pdf');
    press(field, 'Enter');
    await settle();
    expect(question()?.textContent).toContain('“report.pdf” already exists');
    expect(question()?.textContent).toContain(`${HOME}`);
    expect(calls).toBe(1);
    answer('Replace');
    await settle();
    expect(calls).toBe(2);
    expect(callsOf('sftp_rename')[1].args).toMatchObject({ overwrite: true });
  });

  it('keeps the field open with the reason when the answer is not to replace', async () => {
    answers.set('sftp_rename', () => reject('exists', 'taken'));
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'ArrowUp');
    press(grid(), 'F2');
    await settle();
    const field = target.querySelector<HTMLInputElement>('input.inline') as HTMLInputElement;
    type(field, 'report.pdf');
    press(field, 'Enter');
    await settle();
    answer('Cancel');
    await settle();
    expect(callsOf('sftp_rename')).toHaveLength(1);
    expect(target.querySelector('.field-error')?.textContent).toBe(
      'A file named “report.pdf” already exists',
    );
  });

  it('never offers to replace a folder', async () => {
    answers.set('sftp_rename', () => reject('exists_dir', `${HOME}/logs already exists`));
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'F2');
    await settle();
    const field = target.querySelector<HTMLInputElement>('input.inline') as HTMLInputElement;
    type(field, 'logs');
    press(field, 'Enter');
    await settle();
    expect(question()).toBeNull();
    expect(target.querySelector('.field-error')?.textContent).toBe(
      'A folder named “logs” already exists',
    );
  });

  it('asks before it deletes, and Cancel deletes nothing', async () => {
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'Delete');
    await settle();
    expect(question()?.textContent).toContain('Delete “report.pdf”?');
    expect(question()?.textContent).toContain('cannot be undone');
    // The safe answer has the focus.
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel');
    answer('Cancel');
    await settle();
    expect(callsOf('sftp_delete')).toHaveLength(0);
  });

  it('deletes a file once confirmed, and says so', async () => {
    answers.set('sftp_delete', { removed: 1 });
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'Delete');
    await settle();
    answer('Delete file');
    await settle();
    expect(callsOf('sftp_delete')[0].args).toEqual({
      sessionId: 's1',
      path: `${HOME}/report.pdf`,
      recursive: false,
    });
    expect(notices.visible.map((notice) => notice.key)).toContain('files.deleted');
  });

  it('asks a second question for a folder with things in it, and only then goes recursive', async () => {
    answers.set('sftp_delete', (args: unknown) => {
      if (!(args as { recursive: boolean }).recursive) {
        return reject('not_empty', 'The folder is not empty');
      }
      return { removed: 4 };
    });
    await mountPane();
    press(grid(), 'ArrowDown');
    press(grid(), 'ArrowDown');
    press(grid(), 'Delete');
    await settle();
    expect(question()?.textContent).toContain('Delete “logs”?');
    answer('Delete folder');
    await settle();
    expect(callsOf('sftp_delete')[0].args).toMatchObject({ recursive: false });
    expect(question()?.textContent).toContain('“logs” is not empty');
    expect(question()?.textContent).toContain('Everything inside it is deleted');
    answer('Cancel');
    await settle();
    expect(callsOf('sftp_delete')).toHaveLength(1);

    press(grid(), 'Delete');
    await settle();
    answer('Delete folder');
    await settle();
    answer('Delete everything');
    await settle();
    expect(callsOf('sftp_delete').at(-1)?.args).toMatchObject({ recursive: true });
  });

  it('says why a delete failed, in a notice', async () => {
    answers.set('sftp_delete', () => reject('permission_denied', 'Permission denied: x'));
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'Delete');
    await settle();
    answer('Delete file');
    await settle();
    const failure = notices.visible.find((notice) => notice.key === 'files.delete-failed');
    expect(failure?.description).toBe('Permission denied: x');
  });
});

describe('the menu', () => {
  it('has the actions of a file, with a reason for the one that is not possible', async () => {
    await mountPane();
    await rightClick(rows()[0]);
    expect(menuItems()).toEqual(['Download…', 'Rename', 'Copy path', 'Delete']);
    const download = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.includes('Download'),
    );
    expect(download?.getAttribute('aria-disabled')).toBe('true');
    expect(download?.title).toBe('Folders cannot be downloaded yet');
    expect(selected()).toEqual([`${HOME}/current`]);
  });

  it('has the actions of the folder on the empty space of the list', async () => {
    await mountPane();
    grid().dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
    flushSync();
    expect(menuItems()).toEqual(['Upload files…', 'New folder', 'Refresh', 'Copy folder path']);
  });

  it('opens from the keyboard on the selected row', async () => {
    await mountPane();
    press(grid(), 'End');
    press(grid(), 'ContextMenu');
    await settle();
    expect(menuItems()).toContain('Download…');
    expect(document.querySelector('[role="menuitem"][aria-disabled="true"]')).toBeNull();
  });

  it('copies the path of an entry', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await mountPane();
    await rightClick(rows()[4]);
    choose('Copy path');
    await settle();
    expect(writeText).toHaveBeenCalledWith(`${HOME}/notes.txt`);
    expect(notices.visible[0].key).toBe('files.path-copied');
    expect(notices.visible[0].description).toBe(`${HOME}/notes.txt`);
  });

  it('renames and deletes from the menu too', async () => {
    await mountPane();
    await rightClick(rows()[4]);
    choose('Rename');
    await settle();
    expect(target.querySelector('input.inline')).not.toBeNull();
    press(target.querySelector('input.inline') as HTMLElement, 'Escape');
    await settle();
    await rightClick(rows()[4]);
    choose('Delete');
    await settle();
    expect(question()?.textContent).toContain('Delete “notes.txt”?');
  });
});

describe('transfers', () => {
  const lastChannel = (): ChannelFake<TransferUpdate> =>
    channels.at(-1)?.channel as ChannelFake<TransferUpdate>;

  it('downloads the selected file to the place the user chose, with a notice that follows it', async () => {
    dialog.save.mockResolvedValue('/home/me/Downloads/report.pdf');
    answers.set('sftp_download', 't1');
    await mountPane();
    await rightClick(rows()[5]);
    choose('Download…');
    await settle();
    expect(dialog.save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'report.pdf' }),
    );
    expect(callsOf('sftp_download')[0].args).toMatchObject({
      sessionId: 's1',
      remotePath: `${HOME}/report.pdf`,
      localPath: '/home/me/Downloads/report.pdf',
      // The save dialog already asked about an existing file.
      overwrite: true,
    });
    expect(notices.transfers).toHaveLength(1);
    expect(notices.transfers[0].title).toBe('Downloading');
    expect(notices.transfers[0].action?.label).toBe('Cancel');

    lastChannel().onmessage({ kind: 'progress', done: 942_000, total: 1_884_000 });
    flushSync();
    expect(notices.transfers[0].percent).toBe(50);
    expect(notices.transfers[0].description).toBe('report.pdf · 920 KB of 1.8 MB');

    lastChannel().onmessage({ kind: 'done', bytes: 1_884_000 });
    await settle();
    expect(notices.transfers[0]?.leaving ?? true).toBe(true);
    const done = notices.visible.find((notice) => notice.key === 'files.downloaded');
    expect(done?.description).toBe('report.pdf · /home/me/Downloads');
  });

  it('does not start when the save dialog is dismissed', async () => {
    dialog.save.mockResolvedValue(null);
    await mountPane();
    await rightClick(rows()[5]);
    choose('Download…');
    await settle();
    expect(callsOf('sftp_download')).toHaveLength(0);
    expect(notices.transfers).toHaveLength(0);
  });

  it('cancels a transfer from its notice', async () => {
    dialog.save.mockResolvedValue('/home/me/report.pdf');
    answers.set('sftp_download', 't9');
    answers.set('sftp_cancel', true);
    await mountPane();
    await rightClick(rows()[5]);
    choose('Download…');
    await settle();
    // The app wires the button of a transfer notice to the manager.
    const { notices: center } = await import('../notify.svelte');
    center.runAction(notices.transfers[0].id);
    await settle();
    expect(callsOf('sftp_cancel')[0].args).toEqual({ transferId: 't9' });
    lastChannel().onmessage({ kind: 'cancelled' });
    await settle();
    expect(notices.visible.map((notice) => notice.key)).toContain('files.transfer-cancelled');
  });

  it('says why a transfer failed', async () => {
    dialog.save.mockResolvedValue('/home/me/report.pdf');
    answers.set('sftp_download', 't1');
    await mountPane();
    await rightClick(rows()[5]);
    choose('Download…');
    await settle();
    lastChannel().onmessage({ kind: 'failed', code: 'local', message: 'report.pdf: disk full' });
    await settle();
    const failure = notices.visible.find((notice) => notice.key === 'files.transfer-failed');
    expect(failure?.description).toBe('report.pdf · report.pdf: disk full');
  });

  it('uploads what the file picker returns into the folder shown', async () => {
    dialog.open.mockResolvedValue(['/home/me/a.zip', '/home/me/b.txt']);
    let next = 0;
    answers.set('sftp_upload', () => `t${++next}`);
    await mountPane();
    click(button('Upload files'));
    await settle();
    const uploads = callsOf('sftp_upload').map((call) => call.args);
    expect(uploads).toEqual([
      expect.objectContaining({
        localPath: '/home/me/a.zip',
        remotePath: `${HOME}/a.zip`,
        overwrite: false,
      }),
      expect.objectContaining({
        localPath: '/home/me/b.txt',
        remotePath: `${HOME}/b.txt`,
        overwrite: false,
      }),
    ]);
    expect(notices.transfers.map((transfer) => transfer.title)).toEqual(['Uploading', 'Uploading']);
    // One summary for the batch, not a notice per file.
    for (const { channel } of channels) channel.onmessage({ kind: 'done', bytes: 10 } as never);
    await settle();
    const keys = notices.visible.map((notice) => notice.key);
    expect(keys).toEqual(['files.uploaded-many']);
    expect(notices.visible[0].description).toBe(`2 files · ${HOME}`);
  });

  it('asks about a file that is in the way, and replaces it only when told to', async () => {
    dialog.open.mockResolvedValue(['/home/me/notes.txt']);
    answers.set('sftp_upload', (args: unknown) => {
      if (!(args as { overwrite: boolean }).overwrite) {
        return reject('exists', `${HOME}/notes.txt already exists`);
      }
      return 't1';
    });
    await mountPane();
    click(button('Upload files'));
    await settle();
    expect(question()?.textContent).toContain('“notes.txt” already exists');
    expect(question()?.textContent).toContain(`A file with this name is in ${HOME}.`);
    // Nothing is sent, and no transfer is shown, before the answer.
    expect(callsOf('sftp_upload')).toHaveLength(1);
    expect(notices.transfers).toHaveLength(0);
    answer('Replace');
    await settle();
    expect(callsOf('sftp_upload')).toHaveLength(2);
    expect(callsOf('sftp_upload')[1].args).toMatchObject({ overwrite: true });
    expect(notices.transfers).toHaveLength(1);
  });

  it('skips a file when the answer is Skip, and goes on with the next', async () => {
    dialog.open.mockResolvedValue(['/home/me/notes.txt', '/home/me/new.txt']);
    answers.set('sftp_upload', (args: unknown) => {
      const { remotePath } = args as { remotePath: string };
      if (remotePath.endsWith('notes.txt')) return reject('exists', 'exists');
      return 't2';
    });
    await mountPane();
    click(button('Upload files'));
    await settle();
    expect(question()?.textContent).toContain('“notes.txt” already exists');
    // In a batch the question offers to stop the rest as well.
    expect(findButton(document.body, 'Stop')).toBeTruthy();
    answer('Skip');
    await settle();
    expect(
      callsOf('sftp_upload').map((call) => (call.args as { remotePath: string }).remotePath),
    ).toEqual([`${HOME}/notes.txt`, `${HOME}/new.txt`]);
    expect(
      callsOf('sftp_upload').every(
        (call) => (call.args as { overwrite: boolean }).overwrite === false,
      ),
    ).toBe(true);
  });

  it('stops the rest of a batch on Stop', async () => {
    dialog.open.mockResolvedValue([
      '/home/me/notes.txt',
      '/home/me/b.txt',
      '/home/me/c.txt',
      '/home/me/d.txt',
    ]);
    answers.set('sftp_upload', (args: unknown) => {
      const { remotePath } = args as { remotePath: string };
      if (remotePath.endsWith('notes.txt')) return reject('exists', 'exists');
      return 't2';
    });
    await mountPane();
    click(button('Upload files'));
    await settle();
    answer('Stop');
    await settle();
    // The ones already started go on; the ones that had not started do not.
    const sent = callsOf('sftp_upload').map(
      (call) => (call.args as { remotePath: string }).remotePath,
    );
    expect(sent).toContain(`${HOME}/notes.txt`);
    expect(sent).not.toContain(`${HOME}/d.txt`);
  });

  it('says that folders are not sent, instead of failing in silence', async () => {
    dialog.open.mockResolvedValue(['/home/me/Projects']);
    answers.set('sftp_upload', () => reject('is_folder', 'Projects is a folder'));
    await mountPane();
    click(button('Upload files'));
    await settle();
    expect(notices.visible[0].key).toBe('files.folder-unsupported');
    expect(notices.visible[0].description).toContain('Projects was skipped');
  });

  it('uploads files dropped on the pane, to the folder shown or to the folder row they landed on', async () => {
    let next = 0;
    answers.set('sftp_upload', () => `t${++next}`);
    await mountPane();
    expect(drag.handler).not.toBeNull();
    const root = target.querySelector<HTMLElement>('.files') as HTMLElement;
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const drop = (x: number, y: number, paths: string[]) =>
      drag.handler?.({ payload: { type: 'drop', paths, position: { x, y } } });

    // Hovering lights the pane up.
    drag.handler?.({ payload: { type: 'over', position: { x: 100, y: 100 } } });
    flushSync();
    expect(target.querySelector('.drop')?.textContent).toContain(`Drop to upload to ${HOME}`);
    drag.handler?.({ payload: { type: 'leave' } });
    flushSync();
    expect(target.querySelector('.drop')).toBeNull();

    drop(100, 100, ['/home/me/a.txt']);
    await settle();
    expect(callsOf('sftp_upload')[0].args).toMatchObject({ remotePath: `${HOME}/a.txt` });

    // On a folder row the files go into that folder.
    const folderRow = rows()[1];
    document.elementFromPoint = () => folderRow;
    drop(100, 100, ['/home/me/b.txt']);
    await settle();
    expect(callsOf('sftp_upload')[1].args).toMatchObject({ remotePath: `${HOME}/logs/b.txt` });

    // Outside the pane, nothing happens.
    document.elementFromPoint = () => null;
    drop(900, 100, ['/home/me/c.txt']);
    await settle();
    expect(callsOf('sftp_upload')).toHaveLength(2);
  });

  it('stops listening for drops when the pane goes away', async () => {
    await mountPane();
    expect(drag.handler).not.toBeNull();
    for (const component of components) unmount(component);
    components = [];
    await settle();
    expect(drag.handler).toBeNull();
  });
});

describe('what a folder that cannot be shown says', () => {
  it('no access: says so, and goes back to the folder that opened', async () => {
    await mountPane();
    press(grid(), 'End');
    folders[`${HOME}/private`] = () => reject('permission_denied', 'Permission denied');
    await target.querySelector<HTMLElement>('.files')?.querySelectorAll('.crumb');
    // Type the folder in the path bar.
    click(button('Type a path'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    type(field, `${HOME}/private`);
    press(field, 'Enter');
    await settle();
    const state = target.querySelector('.state') as HTMLElement;
    expect(state.getAttribute('role')).toBe('alert');
    expect(state.querySelector('.state-title')?.textContent).toBe('No access to this folder');
    expect(state.textContent).toContain(`${HOME}/private`);
    // The path bar shows where the user asked to go, so it can be corrected.
    expect(crumbs().at(-1)).toBe('private');
    expect(rows()).toHaveLength(0);
    click(findButton(state, 'Back to the last folder'));
    await settle();
    expect(listedPaths().at(-1)).toBe(HOME);
    expect(rows()).toHaveLength(6);
  });

  it('gone: says the folder is not there, and offers a retry', async () => {
    await mountPane();
    click(button('Type a path'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    type(field, `${HOME}/ghost`);
    press(field, 'Enter');
    await settle();
    expect(target.querySelector('.state-title')?.textContent).toBe('This folder is not there');
    folders[`${HOME}/ghost`] = () => listing(`${HOME}/ghost`, []);
    click(findButton(target, 'Try again'));
    await settle();
    expect(target.querySelector('.state')).toBeNull();
    expect(target.querySelector('.blank')).not.toBeNull();
  });

  it('lost connection: says so and waits for the session to come back', async () => {
    answers.set('sftp_list', () =>
      reject('connection_lost', 'The connection to the server was lost'),
    );
    await mountPane();
    expect(target.querySelector('.state-title')?.textContent).toBe('Connection lost');
    expect(target.querySelector('.state-body')?.textContent).toContain(
      'come back when it reconnects',
    );
    // Going back makes no sense: there is nothing to go back to.
    expect(
      Array.from(target.querySelectorAll('.state button')).map((b) => b.textContent?.trim()),
    ).toEqual(['Try again']);
  });

  it('no SFTP on the server: says so, with no retry that cannot work', async () => {
    answers.set('sftp_list', () => reject('unavailable', 'This server does not offer SFTP'));
    await mountPane();
    expect(target.querySelector('.state-title')?.textContent).toBe(
      'This server does not offer SFTP',
    );
    expect(target.querySelector('.state button')).toBeNull();
  });

  it('offers no upload into a folder that cannot be read', async () => {
    await mountPane();
    click(button('Type a path'));
    await settle();
    const field = target.querySelector<HTMLInputElement>(
      'input[aria-label="Path"]',
    ) as HTMLInputElement;
    type(field, `${HOME}/private`);
    press(field, 'Enter');
    await settle();
    expect(button('Upload files').disabled).toBe(true);
    expect(button('New folder').disabled).toBe(true);
    expect(button('Refresh').disabled).toBe(false);
  });

  it('anything else: shows what the server said, with a retry', async () => {
    answers.set('sftp_list', () => reject('remote', 'The server said: something odd'));
    await mountPane();
    expect(target.querySelector('.state-title')?.textContent).toBe('Could not read the folder');
    expect(target.querySelector('.state-body')?.textContent).toBe('The server said: something odd');
  });

  it('while the session is not connected: waits, asks nothing, and reads again when it is back', async () => {
    sessions.applyStatus(pane, {
      state: 'reconnecting',
      attempt: 1,
      delay_ms: 2000,
      last_error: 'x',
    } as never);
    await mountPane();
    expect(target.querySelector('.state-title')?.textContent).toBe('Reconnecting…');
    expect(callsOf('sftp_list')).toHaveLength(0);
    expect(button('Refresh').disabled).toBe(true);
    expect(button('Upload files').disabled).toBe(true);
    sessions.applyStatus(pane, { state: 'ready' });
    await settle();
    expect(callsOf('sftp_list')).toHaveLength(1);
    expect(rows()).toHaveLength(6);
  });

  it('reads the folder again after a reconnect, where it was', async () => {
    await mountPane();
    click(Array.from(target.querySelectorAll<HTMLButtonElement>('.crumb'))[1]);
    await settle();
    sessions.applyStatus(pane, { state: 'closed', reason: 'gone' } as never);
    await settle();
    expect(target.querySelector('.state-title')?.textContent).toBe('Not connected');
    sessions.applyStatus(pane, { state: 'ready' });
    await settle();
    expect(listedPaths().at(-1)).toBe('/home');
  });
});

describe('the pane around the list', () => {
  it('goes back to the terminal with its button', async () => {
    pane.view = 'files';
    await mountPane();
    click(button('Show the terminal'));
    await settle();
    expect(sessions.paneById(pane.id)?.view).toBe('terminal');
  });

  it('has a toolbar with a name and buttons that say what they do', async () => {
    await mountPane();
    const toolbar = target.querySelector('[role="toolbar"]');
    expect(toolbar?.getAttribute('aria-label')).toBe('Files');
    expect(
      Array.from(toolbar?.querySelectorAll('button[aria-label]') ?? []).map((b) =>
        b.getAttribute('aria-label'),
      ),
    ).toEqual([
      'Show the terminal',
      'Type a path',
      'Parent folder',
      'Upload files',
      'New folder',
      'Download the selected file',
      'Refresh',
    ]);
    expect(button('Download the selected file').disabled).toBe(true);
    press(grid(), 'End');
    expect(button('Download the selected file').disabled).toBe(false);
    press(grid(), 'Home');
    expect(button('Download the selected file').disabled).toBe(true);
  });

  it('announces the number of items to a screen reader once the folder is there', async () => {
    await mountPane();
    expect(target.querySelector('.sr-only[role="status"]')?.textContent).toBe(`6 items in ${HOME}`);
  });
});
