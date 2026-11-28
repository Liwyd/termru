// @vitest-environment jsdom
/**
 * The wrappers of the file commands: the command each one calls and the
 * arguments it sends (camelCase; Tauri maps them to the Rust parameters), and
 * what a failure carries to the caller.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './ipc';
import { Channel } from './ipc-backend';
import { failureOf } from './stores/files.svelte';
import { answers, callsOf, resetTauriMock } from './test-support/tauri-core-mock';
import type { TransferUpdate } from './types';

vi.mock('@tauri-apps/api/core', () => import('./test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

beforeEach(() => resetTauriMock());

describe('the file commands', () => {
  it('list and stat send the session and the path', async () => {
    await api.sftpList('s1', '/home/ops');
    await api.sftpStat('s1', '/home/ops/a.txt');
    expect(callsOf('sftp_list')[0].args).toEqual({ sessionId: 's1', path: '/home/ops' });
    expect(callsOf('sftp_stat')[0].args).toEqual({ sessionId: 's1', path: '/home/ops/a.txt' });
  });

  it('mkdir, rename and delete say what they may replace or remove', async () => {
    await api.sftpMkdir('s1', '/home/ops/new');
    await api.sftpRename('s1', '/a', '/b');
    await api.sftpRename('s1', '/a', '/b', true);
    await api.sftpDelete('s1', '/a');
    await api.sftpDelete('s1', '/a', true);
    expect(callsOf('sftp_mkdir')[0].args).toEqual({ sessionId: 's1', path: '/home/ops/new' });
    expect(callsOf('sftp_rename').map((call) => call.args)).toEqual([
      { sessionId: 's1', from: '/a', to: '/b', overwrite: false },
      { sessionId: 's1', from: '/a', to: '/b', overwrite: true },
    ]);
    // Nothing is replaced or removed recursively unless the caller says so.
    expect(callsOf('sftp_delete').map((call) => call.args)).toEqual([
      { sessionId: 's1', path: '/a', recursive: false },
      { sessionId: 's1', path: '/a', recursive: true },
    ]);
  });

  it('upload and download hand over the channel and resolve to the transfer id', async () => {
    answers.set('sftp_upload', 't1');
    answers.set('sftp_download', 't2');
    const channel = new Channel<TransferUpdate>();
    expect(await api.sftpUpload('s1', '/l/a.txt', '/r/a.txt', false, channel)).toBe('t1');
    expect(await api.sftpDownload('s1', '/r/a.txt', '/l/a.txt', true, channel)).toBe('t2');
    expect(callsOf('sftp_upload')[0].args).toEqual({
      sessionId: 's1',
      localPath: '/l/a.txt',
      remotePath: '/r/a.txt',
      overwrite: false,
      channel,
    });
    expect(callsOf('sftp_download')[0].args).toEqual({
      sessionId: 's1',
      remotePath: '/r/a.txt',
      localPath: '/l/a.txt',
      overwrite: true,
      channel,
    });
  });

  it('cancel sends the transfer id', async () => {
    answers.set('sftp_cancel', true);
    expect(await api.sftpCancel('t1')).toBe(true);
    expect(callsOf('sftp_cancel')[0].args).toEqual({ transferId: 't1' });
  });
});

describe('what a failure carries', () => {
  it('is the code the backend sent, and its words', () => {
    expect(failureOf({ code: 'exists', message: 'a.txt already exists' })).toEqual({
      code: 'exists',
      message: 'a.txt already exists',
    });
  });

  it('has no code for a failure of another command, or of the transport', () => {
    expect(failureOf({ message: 'no session' })).toEqual({ code: null, message: 'no session' });
    expect(failureOf('plain text')).toEqual({ code: null, message: 'plain text' });
    expect(failureOf(new Error('boom'))).toEqual({ code: null, message: 'boom' });
  });
});
