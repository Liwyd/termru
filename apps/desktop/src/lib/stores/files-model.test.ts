// @vitest-environment jsdom
/**
 * The model of a file pane: where it is, what is selected, what a failed
 * navigation leaves behind, and what each operation reports.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesModel, filesFor, disposeFiles, resetFiles } from './files.svelte';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import type { FileEntry, FileListing } from '../types';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

function entry(name: string, kind: FileEntry['kind'] = 'file', dir = '/home/ops'): FileEntry {
  return { name, path: `${dir}/${name}`, kind, size: 1, modified: null, mode: null };
}

function listing(path: string, entries: FileEntry[]): FileListing {
  return { path, entries, truncated: false, total: entries.length };
}

let model: FilesModel;
let session: string | null;

beforeEach(() => {
  resetTauriMock();
  resetFiles();
  session = 's1';
  model = new FilesModel('pane-1', () => session);
});

describe('opening a folder', () => {
  it('shows what the server answered, sorted, at the path the server gave', async () => {
    answers.set(
      'sftp_list',
      listing('/home/ops', [entry('b.txt'), entry('src', 'dir'), entry('a.txt')]),
    );
    expect(await model.open('')).toBe(true);
    expect(model.status).toBe('ready');
    expect(model.path).toBe('/home/ops');
    expect(model.entries.map((e) => e.name)).toEqual(['src', 'a.txt', 'b.txt']);
    expect(model.lastGood).toBe('/home/ops');
    expect(model.started).toBe(true);
  });

  it('is loading while it waits, and keeps the path that was asked for', async () => {
    let finish: (value: FileListing) => void = () => {};
    answers.set('sftp_list', () => new Promise<FileListing>((resolve) => (finish = resolve)));
    const opening = model.open('/var/log');
    expect(model.status).toBe('loading');
    expect(model.path).toBe('/var/log');
    finish(listing('/var/log', []));
    await opening;
    expect(model.status).toBe('ready');
  });

  it('keeps the last folder that opened when the next one fails', async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a.txt')]));
    await model.open('');
    answers.set('sftp_list', () => {
      throw { code: 'permission_denied', message: 'Permission denied: /root' };
    });
    expect(await model.open('/root')).toBe(false);
    expect(model.status).toBe('error');
    expect(model.failure).toEqual({
      code: 'permission_denied',
      message: 'Permission denied: /root',
    });
    expect(model.path).toBe('/root');
    expect(model.lastGood).toBe('/home/ops');
  });

  it('ignores an answer that arrives after a newer request', async () => {
    const waiting: ((value: FileListing) => void)[] = [];
    answers.set('sftp_list', () => new Promise<FileListing>((resolve) => waiting.push(resolve)));
    const slow = model.open('/slow');
    const fast = model.open('/fast');
    waiting[1](listing('/fast', [entry('f.txt', 'file', '/fast')]));
    await fast;
    waiting[0](listing('/slow', [entry('s.txt', 'file', '/slow')]));
    await slow;
    expect(model.path).toBe('/fast');
    expect(model.entries.map((e) => e.name)).toEqual(['f.txt']);
  });

  it('fails at once when there is no session to ask', async () => {
    session = null;
    expect(await model.open('')).toBe(false);
    expect(model.failure?.code).toBe('connection_lost');
    expect(callsOf('sftp_list')).toHaveLength(0);
  });

  it('goes up, selecting the folder it came from, and stops at the root', async () => {
    answers.set('sftp_list', (args: unknown) => {
      const path = (args as { path: string }).path;
      return listing(path, [entry('x')]);
    });
    await model.open('/home/ops');
    expect(await model.up()).toBe(true);
    expect(model.path).toBe('/home');
    expect(model.selected).toBeNull();
    await model.open('/home/ops/logs');
    await model.up();
    expect(model.path).toBe('/home/ops');
    await model.open('/');
    expect(await model.up()).toBe(false);
  });

  it('enters a folder or a link to one, and nothing else', async () => {
    answers.set('sftp_list', listing('/x', []));
    expect(await model.enter(entry('f.txt'))).toBe(false);
    expect(await model.enter({ ...entry('l', 'symlink'), link_kind: 'file' })).toBe(false);
    expect(await model.enter({ ...entry('l', 'symlink'), link_kind: 'dir' })).toBe(true);
    expect(await model.enter(entry('d', 'dir'))).toBe(true);
  });
});

describe('the selection', () => {
  beforeEach(async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a'), entry('b'), entry('c')]));
    await model.open('');
  });

  it('moves by steps, clamped, and starts at the edge when nothing is selected', () => {
    model.move(1);
    expect(model.selectedEntry?.name).toBe('a');
    model.move(5);
    expect(model.selectedEntry?.name).toBe('c');
    model.move(-9);
    expect(model.selectedEntry?.name).toBe('a');
    model.select(null);
    model.move(-1);
    expect(model.selectedEntry?.name).toBe('c');
  });

  it('survives a refresh while the entry is there, and is dropped when it is not', async () => {
    model.select('/home/ops/b');
    await model.refresh();
    expect(model.selected).toBe('/home/ops/b');
    answers.set('sftp_list', listing('/home/ops', [entry('a'), entry('c')]));
    await model.refresh();
    expect(model.selected).toBeNull();
  });

  it('does not touch an empty folder', async () => {
    answers.set('sftp_list', listing('/home/ops', []));
    await model.open('');
    model.move(1);
    expect(model.selected).toBeNull();
  });
});

describe('refreshing', () => {
  it('keeps the entries on screen while it reads, and shows a failure as one', async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a')]));
    await model.open('');
    let finish: (value: FileListing) => void = () => {};
    answers.set('sftp_list', () => new Promise<FileListing>((resolve) => (finish = resolve)));
    const refreshing = model.refresh();
    expect(model.status).toBe('ready');
    expect(model.refreshing).toBe(true);
    expect(model.entries).toHaveLength(1);
    finish(listing('/home/ops', [entry('a'), entry('b')]));
    await refreshing;
    expect(model.refreshing).toBe(false);
    expect(model.entries).toHaveLength(2);

    answers.set('sftp_list', () => {
      throw { code: 'connection_lost', message: 'lost' };
    });
    await model.refresh();
    expect(model.status).toBe('error');
    expect(model.failure?.code).toBe('connection_lost');
  });

  it('opens the folder instead when nothing was shown yet', async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a')]));
    await model.refresh();
    expect(model.status).toBe('ready');
    expect(callsOf('sftp_list')[0].args).toEqual({ sessionId: 's1', path: '' });
  });
});

describe('changing things', () => {
  beforeEach(async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a.txt')]));
    await model.open('');
  });

  it('makes a folder in the folder shown, reads again, and selects it', async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('a.txt'), entry('new', 'dir')]));
    expect(await model.mkdir('new')).toEqual({ ok: true });
    expect(callsOf('sftp_mkdir')[0].args).toEqual({ sessionId: 's1', path: '/home/ops/new' });
    expect(model.selected).toBe('/home/ops/new');
  });

  it('renames within the folder of the entry', async () => {
    answers.set('sftp_list', listing('/home/ops', [entry('b.txt')]));
    expect(await model.rename(entry('a.txt'), 'b.txt')).toEqual({ ok: true });
    expect(callsOf('sftp_rename')[0].args).toEqual({
      sessionId: 's1',
      from: '/home/ops/a.txt',
      to: '/home/ops/b.txt',
      overwrite: false,
    });
    expect(model.selected).toBe('/home/ops/b.txt');
  });

  it('reports a refusal with its code, and does not read again', async () => {
    answers.set('sftp_mkdir', () => {
      throw { code: 'exists_dir', message: 'exists' };
    });
    const before = callsOf('sftp_list').length;
    expect(await model.mkdir('a.txt')).toEqual({
      ok: false,
      failure: { code: 'exists_dir', message: 'exists' },
    });
    expect(callsOf('sftp_list')).toHaveLength(before);
  });

  it('deletes with the flag it was given', async () => {
    answers.set('sftp_delete', { removed: 3 });
    await model.remove(entry('d', 'dir'), true);
    await model.remove(entry('f'));
    expect(callsOf('sftp_delete').map((call) => call.args)).toEqual([
      { sessionId: 's1', path: '/home/ops/d', recursive: true },
      { sessionId: 's1', path: '/home/ops/f', recursive: false },
    ]);
  });

  it('refuses when there is no session', async () => {
    session = null;
    expect(await model.mkdir('x')).toMatchObject({
      ok: false,
      failure: { code: 'connection_lost' },
    });
    expect(callsOf('sftp_mkdir')).toHaveLength(0);
  });
});

describe('one model per pane', () => {
  it('is the same model until the pane is closed', () => {
    const a = filesFor('p1', () => 's1');
    expect(filesFor('p1', () => 's2')).toBe(a);
    expect(filesFor('p2', () => 's1')).not.toBe(a);
    disposeFiles('p1');
    expect(filesFor('p1', () => 's1')).not.toBe(a);
  });

  it('reads the session when it needs it, so a reconnect that changes it is followed', async () => {
    let id: string | null = 's1';
    const live = filesFor('p3', () => id);
    answers.set('sftp_list', listing('/home/ops', []));
    await live.open('');
    id = 's9';
    await live.refresh();
    expect(
      callsOf('sftp_list').map((call) => (call.args as { sessionId: string }).sessionId),
    ).toEqual(['s1', 's9']);
  });
});
