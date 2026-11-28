// @vitest-environment jsdom
/**
 * Transfers: how many move at once, what the user is told while they move and
 * when they end, and that a batch ends in one summary.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '../notify.svelte';
import { filePrompts } from './file-prompts.svelte';
import { MAX_CONCURRENT, transfers } from './transfers.svelte';
import { answers, callsOf, channels, resetTauriMock } from '../test-support/tauri-core-mock';
import type { TransferUpdate } from '../types';

const dialog = vi.hoisted(() => ({ save: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: dialog.save }));

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await Promise.resolve();
};

const send = (index: number, update: TransferUpdate): void => {
  (channels[index].channel as unknown as { onmessage: (u: TransferUpdate) => void }).onmessage(
    update,
  );
};

const keys = () => notices.visible.map((notice) => notice.key);

beforeEach(() => {
  resetTauriMock();
  notices.reset();
  notices.setActions({});
  filePrompts.cancelAll();
  let n = 0;
  answers.set('sftp_upload', () => `t${++n}`);
  answers.set('sftp_download', () => `t${++n}`);
});

const files = (count: number) => Array.from({ length: count }, (_, i) => `/home/me/f${i}.txt`);

describe('a batch of uploads', () => {
  it('moves a few at a time and starts the next as one ends', async () => {
    const batch = transfers.upload('s1', '/srv', files(5));
    await settle();
    expect(callsOf('sftp_upload')).toHaveLength(MAX_CONCURRENT);
    expect(notices.transfers).toHaveLength(MAX_CONCURRENT);
    send(0, { kind: 'done', bytes: 1 });
    await settle();
    expect(callsOf('sftp_upload')).toHaveLength(MAX_CONCURRENT + 1);
    send(1, { kind: 'done', bytes: 1 });
    send(2, { kind: 'done', bytes: 1 });
    await settle();
    expect(callsOf('sftp_upload')).toHaveLength(5);
    send(3, { kind: 'done', bytes: 1 });
    send(4, { kind: 'done', bytes: 1 });
    await batch;
    expect(callsOf('sftp_upload')).toHaveLength(5);
    expect(notices.transfers.every((transfer) => transfer.leaving)).toBe(true);
  });

  it('ends in one summary, not one notice per file', async () => {
    const batch = transfers.upload('s1', '/srv', files(3));
    await settle();
    for (let index = 0; index < 3; index += 1) send(index, { kind: 'done', bytes: 1 });
    await batch;
    expect(keys()).toEqual(['files.uploaded-many']);
    expect(notices.visible[0].description).toBe('3 files · /srv');
  });

  it('names the file when there is only one', async () => {
    const batch = transfers.upload('s1', '/srv', ['/home/me/report.pdf']);
    await settle();
    send(0, { kind: 'done', bytes: 1 });
    await batch;
    expect(keys()).toEqual(['files.uploaded']);
    expect(notices.visible[0].description).toBe('report.pdf · /srv');
  });

  it('reports what failed and what arrived, and counts a cancelled file apart', async () => {
    const batch = transfers.upload('s1', '/srv', files(3));
    await settle();
    send(0, { kind: 'done', bytes: 1 });
    send(1, { kind: 'failed', code: 'permission_denied', message: 'Permission denied: /srv' });
    send(2, { kind: 'cancelled' });
    await batch;
    // Two notices fit on screen; the third waits its turn.
    expect(keys().sort()).toEqual(['files.transfers-failed', 'files.uploaded-many']);
    expect(notices.queued).toBe(1);
    const failed = notices.visible.find((notice) => notice.key === 'files.transfers-failed');
    expect(failed?.description).toBe('1 file not transferred · Permission denied: /srv');
  });

  it('refuses nothing silently: a folder is counted and said', async () => {
    answers.set('sftp_upload', (args: unknown) => {
      if ((args as { localPath: string }).localPath.endsWith('f1.txt')) {
        throw { code: 'is_folder', message: 'f1.txt is a folder' };
      }
      return 't1';
    });
    const batch = transfers.upload('s1', '/srv', files(3));
    await settle();
    // f1 never started: its channel is the second, f2 has the third.
    send(0, { kind: 'done', bytes: 1 });
    send(2, { kind: 'done', bytes: 1 });
    await batch;
    expect(keys()).toContain('files.folder-unsupported');
    expect(notices.visible.find((n) => n.key === 'files.folder-unsupported')?.description).toBe(
      'f1.txt was skipped. Upload and download work on files.',
    );
  });

  it('turns a transfer that fails to start into a failure, not a bar that never ends', async () => {
    answers.set('sftp_upload', () => {
      throw { code: 'connection_lost', message: 'The connection to the server was lost' };
    });
    await transfers.upload('s1', '/srv', ['/home/me/a.txt']);
    expect(notices.transfers).toHaveLength(0);
    expect(notices.visible[0].key).toBe('files.transfer-failed');
    expect(notices.visible[0].description).toBe('a.txt · The connection to the server was lost');
  });

  it('shows the bar only after the backend accepted the transfer, with what arrived meanwhile', async () => {
    let accept: (id: string) => void = () => {};
    answers.set('sftp_upload', () => new Promise<string>((resolve) => (accept = resolve)));
    const batch = transfers.upload('s1', '/srv', ['/home/me/a.txt']);
    await settle();
    expect(notices.transfers).toHaveLength(0);
    // Progress can overtake the answer that carries the id.
    send(0, { kind: 'progress', done: 50, total: 100 });
    accept('t1');
    await settle();
    expect(notices.transfers[0].percent).toBe(50);
    send(0, { kind: 'done', bytes: 100 });
    await batch;
  });

  it('copes with a transfer that ends before its id arrives', async () => {
    let accept: (id: string) => void = () => {};
    answers.set('sftp_upload', () => new Promise<string>((resolve) => (accept = resolve)));
    const batch = transfers.upload('s1', '/srv', ['/home/me/a.txt']);
    await settle();
    send(0, { kind: 'done', bytes: 3 });
    accept('t1');
    await batch;
    await settle();
    expect(notices.transfers).toHaveLength(0);
    expect(transfers.running).toBe(0);
    expect(keys()).toEqual(['files.uploaded']);
  });

  it('calls the file back after each file that arrived, for the list to refresh', async () => {
    const onFileDone = vi.fn();
    const batch = transfers.upload('s1', '/srv', files(2), { onFileDone });
    await settle();
    send(0, { kind: 'done', bytes: 1 });
    await settle();
    expect(onFileDone).toHaveBeenCalledTimes(1);
    send(1, { kind: 'failed', code: 'remote', message: 'x' });
    await batch;
    expect(onFileDone).toHaveBeenCalledTimes(1);
  });
});

describe('what is in the way', () => {
  it('asks once per file, and replaces only the ones the user said', async () => {
    answers.set('sftp_upload', (args: unknown) => {
      const { overwrite } = args as { overwrite: boolean };
      if (!overwrite) throw { code: 'exists', message: 'exists' };
      return 't1';
    });
    const batch = transfers.upload('s1', '/srv', files(2));
    await settle();
    expect(filePrompts.current?.question).toMatchObject({
      kind: 'conflict',
      name: 'f0.txt',
      batch: true,
    });
    filePrompts.answer('replace');
    await settle();
    expect(filePrompts.current?.question).toMatchObject({ kind: 'conflict', name: 'f1.txt' });
    filePrompts.answer('skip');
    await settle();
    const sent = callsOf('sftp_upload').map((call) => call.args);
    expect(sent.filter((args) => (args as { overwrite: boolean }).overwrite)).toHaveLength(1);
    send(channels.length - 1, { kind: 'done', bytes: 1 });
    await batch;
  });
});

describe('a download', () => {
  it('goes where the save dialog said, replacing what the dialog confirmed', async () => {
    dialog.save.mockResolvedValue('/home/me/Downloads/a.txt');
    const done = transfers.download('s1', '/srv/a.txt', 'a.txt');
    await settle();
    expect(callsOf('sftp_download')[0].args).toMatchObject({
      remotePath: '/srv/a.txt',
      localPath: '/home/me/Downloads/a.txt',
      overwrite: true,
    });
    expect(notices.transfers[0].title).toBe('Downloading');
    send(0, { kind: 'done', bytes: 4 });
    await done;
    expect(notices.visible[0].description).toBe('a.txt · /home/me/Downloads');
  });

  it('names the file after the choice of the user, not after the file on the server', async () => {
    dialog.save.mockResolvedValue('/home/me/renamed.txt');
    const done = transfers.download('s1', '/srv/a.txt', 'a.txt');
    await settle();
    send(0, { kind: 'done', bytes: 4 });
    await done;
    expect(notices.visible[0].description).toBe('renamed.txt · /home/me');
  });

  it('stops when the dialog is dismissed', async () => {
    dialog.save.mockResolvedValue(null);
    await transfers.download('s1', '/srv/a.txt', 'a.txt');
    expect(callsOf('sftp_download')).toHaveLength(0);
  });
});

describe('cancelling', () => {
  it('asks the backend to stop, and says nothing for an id it does not have', async () => {
    answers.set('sftp_cancel', true);
    transfers.cancel('t5');
    transfers.cancel(undefined);
    await settle();
    expect(callsOf('sftp_cancel').map((call) => call.args)).toEqual([{ transferId: 't5' }]);
  });
});
