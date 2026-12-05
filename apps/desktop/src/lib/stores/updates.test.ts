import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdatesStore } from './updates.svelte';

const backend = vi.hoisted(() => ({
  invoke: vi.fn(),
  windowLabel: vi.fn(() => 'main'),
}));

vi.mock('../ipc-backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ipc-backend')>();
  return {
    ...actual,
    ...backend,
    Channel: class Channel {
      constructor(readonly onmessage: (message: unknown) => void) {}
    },
  };
});

const report = {
  currentVersion: '0.4.1',
  release: {
    version: '0.5.0',
    kind: 'restart',
    assetName: 'Termru_0.5.0_amd64.AppImage',
    size: 1024,
  },
  downloaded: false,
};

let updates: UpdatesStore;

beforeEach(() => {
  backend.invoke.mockReset();
  backend.windowLabel.mockReturnValue('main');
  updates = new UpdatesStore();
});

describe('software updates', () => {
  it('checks automatically once in the main window and announces the release', async () => {
    backend.windowLabel.mockReturnValue('session-123');
    updates.start();
    expect(backend.invoke).not.toHaveBeenCalled();

    backend.windowLabel.mockReturnValue('main');
    backend.invoke.mockResolvedValue(report);
    updates.start();
    updates.start();
    await Promise.resolve();
    expect(backend.invoke).toHaveBeenCalledExactlyOnceWith('update_check');
    expect(updates.shouldNotify).toBe(true);
    expect(updates.ready).toBe(false);
    updates.dismiss();
    expect(updates.shouldNotify).toBe(false);
  });

  it('reports cancelled transfers and permits a fresh verified download', async () => {
    backend.invoke.mockResolvedValueOnce(report);
    await updates.check();
    const transfer = Promise.withResolvers<void>();
    let emit = (_message: unknown) => {};
    backend.invoke.mockImplementationOnce((_, args) => {
      emit = args.progress.onmessage;
      return transfer.promise;
    });
    const download = updates.download();
    emit({ phase: 'downloading', received: 123, total: null });
    expect(updates.progress).toMatchObject({ received: 123, total: null });

    backend.invoke.mockResolvedValueOnce(true);
    await updates.cancel();
    expect(updates.cancelling).toBe(true);
    transfer.reject({ code: 'cancelled', message: 'Update download cancelled' });
    await download;
    expect(updates.status).toBe('Download cancelled.');
    expect(updates.ready).toBe(false);

    const retry = Promise.withResolvers<void>();
    backend.invoke.mockImplementationOnce((_, args) => {
      args.progress.onmessage({ phase: 'verifying' });
      return retry.promise;
    });
    const secondDownload = updates.download();
    emit({ phase: 'downloading', received: 900, total: 1024 });
    await updates.cancel();
    expect(updates.verifying).toBe(true);
    expect(updates.progress).toBeNull();
    expect(updates.ready).toBe(false);
    expect(
      backend.invoke.mock.calls.filter(([command]) => command === 'update_cancel'),
    ).toHaveLength(1);
    retry.resolve();
    await secondDownload;
    expect(updates.ready).toBe(true);
    expect(updates.progress).toBeNull();
  });

  it('preserves the workspace before installer handoff and handles permission denial', async () => {
    backend.invoke.mockResolvedValueOnce({ ...report, downloaded: true });
    await updates.check();
    await updates.install(async () => {
      throw new Error('Workspace is not saved');
    });
    expect(updates.error).toBe('Workspace is not saved');
    expect(backend.invoke.mock.calls.map(([command]) => command)).toEqual(['update_check']);

    const prepared = vi.fn(async () => {});
    backend.invoke.mockImplementationOnce(async () => {
      expect(prepared).toHaveBeenCalledOnce();
      return 'permission_required';
    });
    await updates.install(prepared);
    expect(updates.status).toContain('Android settings');
    expect(updates.ready).toBe(true);
  });

  it('states when the system opened a package and keeps the verified download available', async () => {
    backend.invoke.mockResolvedValueOnce({
      ...report,
      release: { ...report.release, kind: 'package' },
      downloaded: true,
    });
    await updates.check();
    backend.invoke.mockResolvedValueOnce('package_opened');
    await updates.install(async () => {});
    expect(updates.status).toContain('Complete installation in your package manager.');
    expect(updates.ready).toBe(true);
  });

  it('treats a dismissed administrator prompt as a cancellation and keeps the package ready', async () => {
    backend.invoke.mockResolvedValueOnce({ ...report, downloaded: true });
    await updates.check();
    backend.invoke.mockRejectedValueOnce({ code: 'cancelled', message: 'Installation cancelled' });
    await updates.install(async () => {});
    expect(updates.status).toBe('Installation cancelled.');
    expect(updates.error).toBe('');
    expect(updates.ready).toBe(true);
    expect(updates.busy).toBeNull();

    // The same verified package can be installed again without a new download.
    backend.invoke.mockResolvedValueOnce('restarting');
    await updates.install(async () => {});
    expect(updates.status).toBe('Termru is restarting.');
    expect(updates.error).toBe('');
    expect(backend.invoke.mock.calls.map(([command]) => command)).toEqual([
      'update_check',
      'update_install',
      'update_install',
    ]);
  });

  it('shows installer failures as errors and keeps the package for another try', async () => {
    backend.invoke.mockResolvedValueOnce({ ...report, downloaded: true });
    await updates.check();
    backend.invoke.mockRejectedValueOnce({
      message: 'Flatpak could not install the update: Failed to open file',
    });
    await updates.install(async () => {});
    expect(updates.error).toBe('Flatpak could not install the update: Failed to open file');
    expect(updates.status).toBe('');
    expect(updates.ready).toBe(true);
  });

  it('runs the same install-and-restart flow for every self-installing Linux package', async () => {
    for (const assetName of [
      'Termru-0.5.2-x86_64.flatpak',
      'Termru_0.5.2_amd64.deb',
      'Termru-0.5.2-1.x86_64.rpm',
    ]) {
      const flow = new UpdatesStore();
      backend.invoke.mockResolvedValueOnce({
        ...report,
        release: { ...report.release, kind: 'restart', assetName },
        downloaded: true,
      });
      await flow.check();
      const prepared = vi.fn(async () => {});
      backend.invoke.mockImplementationOnce(async () => {
        expect(prepared).toHaveBeenCalledOnce();
        return 'restarting';
      });
      await flow.install(prepared);
      expect(flow.status).toBe('Termru is restarting.');
      expect(flow.error).toBe('');
    }
  });

  it('requires a fresh download when the installer invalidates a staged package', async () => {
    backend.invoke.mockResolvedValueOnce({ ...report, downloaded: true });
    await updates.check();
    backend.invoke.mockRejectedValueOnce({
      code: 'invalid_package',
      message: 'The saved update package is incomplete',
    });
    await updates.install(async () => {});
    expect(updates.error).toBe('The saved update package is incomplete');
    expect(updates.ready).toBe(false);
    backend.invoke.mockResolvedValueOnce(undefined);
    await updates.download();
    expect(updates.ready).toBe(true);
  });

  it('keeps failed automatic checks quiet and reports manual errors', async () => {
    backend.invoke.mockRejectedValue({ message: 'GitHub is unavailable' });
    await updates.check(true);
    expect(updates.error).toBe('');
    expect(updates.checked).toBe(false);
    await updates.check();
    expect(updates.error).toBe('GitHub is unavailable');
  });
});
