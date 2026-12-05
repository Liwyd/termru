import { Channel, invoke, windowLabel } from '../ipc-backend';
import { errorMessage } from './hosts.svelte';

type InstallKind = 'restart' | 'android' | 'package' | 'release';

interface Release {
  version: string;
  kind: InstallKind;
  assetName?: string;
  size?: number;
  downloadError?: string;
}

interface CheckReport {
  currentVersion: string;
  release: Release | null;
  downloaded: boolean;
}

type Progress =
  { phase: 'downloading'; received: number; total: number | null } | { phase: 'verifying' };

type InstallResult =
  'package_opened' | 'permission_required' | 'cancelled' | 'installed' | 'restarting';

type Action = 'check' | 'download' | 'install' | 'save';

const INSTALL_CANCELLED = 'Installation cancelled.';

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export class UpdatesStore {
  currentVersion = $state<string>();
  release = $state.raw<Release | null>(null);
  checked = $state(false);
  ready = $state(false);
  progress = $state.raw<{ received: number; total: number | null } | null>(null);
  verifying = $state(false);
  cancelling = $state(false);
  busy = $state<Action | null>(null);
  status = $state('');
  error = $state('');
  dismissedVersion = $state<string>();
  #started = false;
  #downloadGeneration = 0;

  get shouldNotify(): boolean {
    return !!this.release && this.release.version !== this.dismissedVersion;
  }

  start(): void {
    if (this.#started || windowLabel() !== 'main') return;
    this.#started = true;
    void this.check(true);
  }

  dismiss(): void {
    this.dismissedVersion = this.release?.version;
  }

  async check(automatic = false): Promise<void> {
    if (this.busy) return;
    this.busy = 'check';
    this.status = '';
    this.error = '';
    try {
      const report = await invoke<CheckReport>('update_check');
      this.currentVersion = report.currentVersion;
      this.release = report.release;
      this.ready = report.downloaded;
      this.checked = true;
    } catch (error) {
      if (!automatic) this.error = errorMessage(error);
    } finally {
      this.busy = null;
    }
  }

  async download(): Promise<void> {
    if (this.busy || !this.release?.assetName || this.ready) return;
    const generation = ++this.#downloadGeneration;
    this.busy = 'download';
    this.status = '';
    this.error = '';
    this.progress = { received: 0, total: this.release.size ?? null };
    const progress = new Channel<Progress>((message) => {
      if (this.#downloadGeneration !== generation || this.busy !== 'download') return;
      if (message.phase === 'verifying') {
        this.verifying = true;
        this.progress = null;
      } else {
        this.progress = message;
      }
    });
    try {
      await invoke('update_download', { progress });
      this.ready = true;
    } catch (error) {
      if (hasErrorCode(error, 'cancelled')) {
        this.status = 'Download cancelled.';
      } else {
        this.error = errorMessage(error);
      }
    } finally {
      this.verifying = false;
      this.cancelling = false;
      this.progress = null;
      this.busy = null;
    }
  }

  async cancel(): Promise<void> {
    if (this.busy !== 'download' || this.verifying || this.cancelling) return;
    const generation = this.#downloadGeneration;
    this.cancelling = true;
    try {
      const cancelled = await invoke<boolean>('update_cancel');
      if (this.#downloadGeneration === generation && !cancelled) this.cancelling = false;
    } catch (error) {
      if (this.#downloadGeneration === generation && this.busy === 'download') {
        this.cancelling = false;
        this.error = errorMessage(error);
      }
    }
  }

  async install(prepare: () => Promise<void>): Promise<void> {
    if (this.busy || !this.ready) return;
    this.busy = 'install';
    this.status = '';
    this.error = '';
    try {
      await prepare();
      const result = await invoke<InstallResult>('update_install');
      const status: Record<InstallResult, string> = {
        package_opened:
          'Package handed to the system. Complete installation in your package manager.',
        permission_required:
          'Allow installs from Termru in Android settings, then return and tap Install update again.',
        cancelled: INSTALL_CANCELLED,
        installed: 'Android installed the update. Reopen Termru to use the new version.',
        restarting: 'Termru is restarting.',
      };
      this.status = status[result];
    } catch (error) {
      if (hasErrorCode(error, 'cancelled')) {
        // A dismissed administrator prompt: the verified package stays ready.
        this.status = INSTALL_CANCELLED;
      } else {
        if (hasErrorCode(error, 'invalid_package')) this.ready = false;
        this.error = errorMessage(error);
      }
    } finally {
      this.busy = null;
    }
  }

  async savePackage(): Promise<void> {
    if (this.busy || !this.ready) return;
    this.busy = 'save';
    this.status = '';
    this.error = '';
    try {
      if (await invoke<boolean>('update_save_package')) {
        this.status = 'Verified package saved. Open it with your package manager.';
      }
    } catch (error) {
      if (hasErrorCode(error, 'invalid_package')) this.ready = false;
      this.error = errorMessage(error);
    } finally {
      this.busy = null;
    }
  }

  async openRelease(): Promise<void> {
    try {
      await invoke('update_open_release');
    } catch (error) {
      this.error = errorMessage(error);
    }
  }
}

export const updates = new UpdatesStore();
