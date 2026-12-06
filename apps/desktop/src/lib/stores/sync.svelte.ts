import { api } from '../ipc';
import { errorMessage, hosts } from './hosts.svelte';
import { prefs } from './prefs.svelte';
import { notify } from '../notify.svelte';
import type { ConflictView, DeviceView, SyncOutcome, SyncStatus } from '../types';

/**
 * The state of the cloud sync feature.
 *
 * The tokens never reach the frontend: the backend keeps them in the OS
 * credential store, so the UI only ever sees the status, the settings and
 * the conflicts.
 */
export class SyncStore {
  status = $state<SyncStatus | null>(null);
  conflicts = $state<ConflictView[]>([]);
  /** The devices of the account (read on demand; empty until `loadDevices`). */
  devices = $state<DeviceView[]>([]);
  /** The devices were read at least once since signing in. */
  devicesLoaded = $state(false);
  /** The server refused to list the devices (offline, a token that is gone). */
  devicesError = $state<string | null>(null);
  devicesLoading = $state(false);
  /** Why the account could not be deleted (shown in the confirm sheet). */
  deleteError = $state<string | null>(null);
  loading = $state(false);
  busy = $state(false);
  error = $state<string | null>(null);

  /** Whether the app is signed in to a sync server. */
  get signedIn(): boolean {
    return this.status?.signed_in ?? false;
  }

  /** The number of local changes waiting to be pushed. */
  get pending(): number {
    return this.status?.pending ?? 0;
  }

  /** Whether the backend reported a failure. */
  get lastError(): string | null {
    return this.error ?? this.status?.last_error ?? null;
  }

  /** The number of unresolved conflicts. */
  get conflictCount(): number {
    return this.status?.conflicts ?? this.conflicts?.length ?? 0;
  }

  /** Reads the status and the conflicts from the backend. */
  async load(): Promise<void> {
    this.loading = true;
    try {
      this.status = await api.syncStatus();
      const conflicts = await api.syncConflicts();
      this.conflicts = Array.isArray(conflicts) ? conflicts : [];
      this.error = this.status?.last_error ?? null;
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.loading = false;
    }
  }

  /**
   * A sync applied records from the server: the hosts, folders, identities
   * and the preferences on screen are stale until they are read again.
   */
  async reloadApplied(): Promise<void> {
    try {
      await Promise.all([hosts.load(), prefs.load()]);
    } catch {
      // Both loads report their own failures; a failing reload never breaks
      // the sync that triggered it.
    }
  }

  /** Signs in and stores the tokens in the credential store. */
  async signIn(
    serverUrl: string,
    email: string,
    password: string,
    deviceName: string,
  ): Promise<boolean> {
    this.busy = true;
    this.error = null;
    try {
      this.status = await api.syncSignIn(serverUrl, email, password, deviceName);
      await this.load();
      notify({ key: 'sync.signed-in', values: { name: serverUrl } });
      return true;
    } catch (err) {
      this.error = errorMessage(err);
      notify({ key: 'sync.signin-failed', values: { detail: this.error } });
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** Forgets the tokens and the server configuration. */
  async signOut(): Promise<void> {
    this.busy = true;
    try {
      await api.syncSignOut();
      this.status = null;
      this.conflicts = [];
      this.devices = [];
      this.devicesLoaded = false;
      notify({ key: 'sync.signed-out' });
    } catch (err) {
      this.error = errorMessage(err);
      notify({ key: 'sync.signout-failed', values: { detail: this.error } });
    } finally {
      this.busy = false;
    }
  }

  /**
   * Deletes the account on the server (it checks the password again) and
   * forgets the server on this device. The hosts stay. Returns whether it
   * worked; on a refusal `deleteError` says why (a wrong password is the
   * common one) and the account is untouched.
   */
  async deleteAccount(password: string): Promise<boolean> {
    this.busy = true;
    this.deleteError = null;
    try {
      this.status = await api.syncDeleteAccount(password);
      this.conflicts = [];
      this.devices = [];
      this.devicesLoaded = false;
      this.error = null;
      notify({ key: 'sync.account-deleted' });
      return true;
    } catch (err) {
      this.deleteError = errorMessage(err);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** Reads the devices of the account. */
  async loadDevices(): Promise<void> {
    if (!this.signedIn || this.devicesLoading) return;
    this.devicesLoading = true;
    this.devicesError = null;
    try {
      const devices = await api.syncDevices();
      this.devices = Array.isArray(devices) ? devices.filter((entry) => !entry.revoked_at) : [];
      this.devicesLoaded = true;
    } catch (err) {
      this.devicesError = errorMessage(err);
    } finally {
      this.devicesLoading = false;
    }
  }

  /** Gives a device of the account another name. */
  async renameDevice(id: string, name: string): Promise<boolean> {
    try {
      await api.syncRenameDevice(id, name);
      await this.loadDevices();
      notify({ key: 'sync.device-renamed' });
      return true;
    } catch (err) {
      notify({ key: 'sync.device-failed', values: { detail: errorMessage(err) } });
      return false;
    }
  }

  /** Signs another device of the account out (its tokens stop working). */
  async revokeDevice(id: string): Promise<boolean> {
    try {
      await api.syncRevokeDevice(id);
      await this.loadDevices();
      notify({ key: 'sync.device-revoked' });
      return true;
    } catch (err) {
      notify({ key: 'sync.device-failed', values: { detail: errorMessage(err) } });
      return false;
    }
  }

  /** Runs a sync cycle. */
  async syncNow(): Promise<SyncOutcome | null> {
    this.busy = true;
    this.error = null;
    try {
      const outcome = await api.syncNow();
      await this.load();
      // What the server sent is on disk now: show it.
      await this.reloadApplied();
      notify({
        key: 'sync.synced',
        values: {
          pushed: outcome.pushed,
          received: outcome.applied,
          conflicts: outcome.conflicts,
        },
      });
      return outcome;
    } catch (err) {
      this.error = errorMessage(err);
      notify({ key: 'sync.failed', values: { detail: this.error }, action: 'retry-sync' });
      // The cycle failed: the backend kept the reason, so the page can show it.
      await this.load();
      this.error = errorMessage(err);
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** Resolves a conflict in favour of the local or the remote copy. */
  async resolve(recordId: string, keepLocal: boolean): Promise<void> {
    this.busy = true;
    try {
      await api.syncResolveConflict(recordId, keepLocal);
      await this.load();
      // Taking the server copy changes a record that is on screen.
      await this.reloadApplied();
      notify({ key: keepLocal ? 'sync.kept-local' : 'sync.took-server' });
    } catch (err) {
      this.error = errorMessage(err);
      notify({ key: 'sync.resolve-failed', values: { detail: this.error } });
    } finally {
      this.busy = false;
    }
  }
}

export const sync = new SyncStore();
