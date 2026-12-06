import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncStore } from './sync.svelte';
import type { ConflictView, DeviceView, SyncStatus } from '../types';

const status: SyncStatus = {
  settings: {
    server_url: 'https://sync.example.com',
    email: 'user@example.com',
    device_name: 'laptop',
    device_id: 'device-1',
  },
  signed_in: true,
  pending: 2,
  conflicts: 1,
  cursor: 7,
  last_sync_at: null,
  last_error: null,
};

const conflict: ConflictView = {
  record_id: 'host-1',
  kind: 'host',
  server_rev: 9,
  observed_at: '2026-01-01T00:00:00Z',
  local: { id: 'host-1', name: 'local' },
  remote: { id: 'host-1', name: 'remote' },
};

const signedOutStatus: SyncStatus = {
  ...status,
  signed_in: false,
  pending: 0,
  conflicts: 0,
  cursor: 0,
  settings: { ...status.settings, server_url: '', email: '' },
};

function device(over: Partial<DeviceView> = {}): DeviceView {
  return {
    id: 'device-1',
    name: 'laptop',
    created_at: '2026-11-01T00:00:00Z',
    revoked_at: null,
    last_seen_at: null,
    current: false,
    ...over,
  };
}

interface InvokeCall {
  cmd: string;
  args: Record<string, unknown> | undefined;
}

/** The answers the fake backend gives, per command. */
const answers = vi.hoisted(() => ({
  calls: [] as InvokeCall[],
  table: {} as Record<string, unknown>,
  failure: null as string | null,
  /** Commands that reject, with their message. */
  failures: {} as Record<string, string>,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    answers.calls.push({ cmd, args });
    if (answers.failure && cmd === 'sync_now') {
      throw new Error(answers.failure);
    }
    if (cmd in answers.failures) throw new Error(answers.failures[cmd]);
    return answers.table[cmd];
  },
}));

describe('SyncStore', () => {
  beforeEach(() => {
    answers.calls = [];
    answers.failure = null;
    answers.failures = {};
    answers.table = {
      sync_status: status,
      sync_conflicts: [conflict],
      sync_sign_in: status,
      sync_sign_out: null,
      sync_now: { pushed: 1, pulled: 2, applied: 2, conflicts: 0, cursor: 9 },
      sync_resolve_conflict: null,
    };
  });

  it('reads the status and the conflicts', async () => {
    const store = new SyncStore();
    await store.load();
    expect(store.signedIn).toBe(true);
    expect(store.pending).toBe(2);
    expect(store.conflictCount).toBe(1);
    expect(store.conflicts).toHaveLength(1);
  });

  it('survives a backend that answers with null', async () => {
    answers.table = { sync_status: null, sync_conflicts: null };
    const store = new SyncStore();
    await store.load();
    expect(store.signedIn).toBe(false);
    expect(store.conflictCount).toBe(0);
  });

  it('reports the failure of a cycle instead of throwing', async () => {
    answers.failure = 'the sync server could not be reached';
    const store = new SyncStore();
    const outcome = await store.syncNow();
    expect(outcome).toBeNull();
    expect(store.error).toContain('could not be reached');
  });

  it('resolves a conflict and reloads the list', async () => {
    const store = new SyncStore();
    await store.resolve('host-1', true);
    const call = answers.calls.find((entry) => entry.cmd === 'sync_resolve_conflict');
    expect(call?.args).toEqual({ recordId: 'host-1', keepLocal: true });
  });

  it('signs in and reloads the status', async () => {
    const store = new SyncStore();
    const ok = await store.signIn('https://sync.example.com', 'user@example.com', 'pw', 'laptop');
    expect(ok).toBe(true);
    const call = answers.calls.find((entry) => entry.cmd === 'sync_sign_in');
    expect(call?.args).toEqual({
      serverUrl: 'https://sync.example.com',
      email: 'user@example.com',
      password: 'pw',
      deviceName: 'laptop',
    });
  });

  it('reloads the hosts and the preferences after a sync', async () => {
    const store = new SyncStore();
    await store.syncNow();
    const commands = answers.calls.map((entry) => entry.cmd);
    expect(commands).toContain('host_list');
    expect(commands).toContain('prefs_get');
  });

  it('reloads the hosts and the preferences after a conflict is resolved', async () => {
    const store = new SyncStore();
    await store.resolve('host-1', false);
    const commands = answers.calls.map((entry) => entry.cmd);
    expect(commands).toContain('host_list');
    expect(commands).toContain('prefs_get');
  });

  it('does not reload anything when the sync failed', async () => {
    answers.failure = 'unreachable';
    const store = new SyncStore();
    await store.syncNow();
    expect(answers.calls.map((entry) => entry.cmd)).not.toContain('host_list');
  });

  it('reloads on the backend event that says records were applied', async () => {
    const store = new SyncStore();
    await store.reloadApplied();
    const commands = answers.calls.map((entry) => entry.cmd);
    expect(commands).toContain('host_list');
    expect(commands).toContain('prefs_get');
  });
  describe('deleting the account', () => {
    it('takes the status the backend answers with, and forgets what belonged to the account', async () => {
      answers.table.sync_delete_account = signedOutStatus;
      const store = new SyncStore();
      await store.load();
      store.devices = [device()];
      store.devicesLoaded = true;
      expect(store.conflicts).toHaveLength(1);

      expect(await store.deleteAccount('correct horse')).toBe(true);

      const call = answers.calls.find((entry) => entry.cmd === 'sync_delete_account');
      expect(call?.args).toEqual({ password: 'correct horse' });
      expect(store.signedIn).toBe(false);
      expect(store.conflicts).toEqual([]);
      expect(store.devices).toEqual([]);
      expect(store.devicesLoaded).toBe(false);
      expect(store.deleteError).toBeNull();
      expect(store.busy).toBe(false);
    });

    it('keeps the account and says why when the server refuses', async () => {
      answers.failures.sync_delete_account =
        'the sync server refused the request: the password is not correct';
      const store = new SyncStore();
      await store.load();
      expect(await store.deleteAccount('wrong')).toBe(false);
      expect(store.signedIn).toBe(true);
      expect(store.conflicts).toHaveLength(1);
      expect(store.deleteError).toContain('the password is not correct');
      expect(store.busy).toBe(false);
    });

    it('does not keep the password in a notice or in the error', async () => {
      answers.failures.sync_delete_account = 'refused';
      const store = new SyncStore();
      await store.deleteAccount('hunter2-secret');
      expect(JSON.stringify(store.deleteError)).not.toContain('hunter2-secret');
    });
  });

  describe('devices', () => {
    it('reads the devices of the account and leaves out the revoked ones', async () => {
      answers.table.sync_devices = [
        device({ id: 'a', current: true }),
        device({ id: 'b' }),
        device({ id: 'c', revoked_at: '2026-11-02T00:00:00Z' }),
      ];
      const store = new SyncStore();
      await store.load();
      await store.loadDevices();
      expect(store.devices.map((entry) => entry.id)).toEqual(['a', 'b']);
      expect(store.devicesLoaded).toBe(true);
      expect(store.devicesError).toBeNull();
    });

    it('reads nothing while signed out', async () => {
      answers.table.sync_status = signedOutStatus;
      const store = new SyncStore();
      await store.load();
      await store.loadDevices();
      expect(answers.calls.map((entry) => entry.cmd)).not.toContain('sync_devices');
    });

    it('keeps the reason when the list cannot be read', async () => {
      answers.failures.sync_devices = 'the sync server is unreachable';
      const store = new SyncStore();
      await store.load();
      await store.loadDevices();
      expect(store.devicesError).toBe('the sync server is unreachable');
      expect(store.devicesLoaded).toBe(false);
    });

    it('renames a device, then reads the list again', async () => {
      answers.table.sync_devices = [device({ id: 'a', name: 'Work laptop' })];
      answers.table.sync_rename_device = null;
      const store = new SyncStore();
      await store.load();
      expect(await store.renameDevice('a', 'Work laptop')).toBe(true);
      expect(answers.calls.find((entry) => entry.cmd === 'sync_rename_device')?.args).toEqual({
        deviceId: 'a',
        name: 'Work laptop',
      });
      expect(store.devices[0].name).toBe('Work laptop');
    });

    it('signs a device out, and says so when it cannot', async () => {
      answers.table.sync_devices = [];
      answers.table.sync_revoke_device = null;
      const store = new SyncStore();
      await store.load();
      expect(await store.revokeDevice('b')).toBe(true);
      expect(answers.calls.find((entry) => entry.cmd === 'sync_revoke_device')?.args).toEqual({
        deviceId: 'b',
      });
      answers.failures.sync_revoke_device = 'forbidden';
      expect(await store.revokeDevice('b')).toBe(false);
    });

    it('forgets the devices when signing out', async () => {
      answers.table.sync_devices = [device()];
      const store = new SyncStore();
      await store.load();
      await store.loadDevices();
      await store.signOut();
      expect(store.devices).toEqual([]);
      expect(store.devicesLoaded).toBe(false);
    });
  });
});
