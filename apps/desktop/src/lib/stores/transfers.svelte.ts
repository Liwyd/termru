import { api } from '../ipc';
import { Channel, saveFile } from '../ipc-backend';
import { joinPath, localBaseName, localParent } from '../files/paths';
import { notices, notify, type NoticeHandle } from '../notify.svelte';
import type { TransferUpdate } from '../types';
import { failureOf } from './files.svelte';
import { filePrompts } from './file-prompts.svelte';

/** How a single file's transfer ended. */
type Attempt =
  | { kind: 'done'; bytes: number }
  | { kind: 'failed'; code: string | null; message: string }
  | { kind: 'cancelled' }
  /** The target is there and nobody said it may be replaced. */
  | { kind: 'exists' }
  /** A folder where a file was expected. */
  | { kind: 'folder' };

type Outcome = 'done' | 'failed' | 'cancelled' | 'skipped' | 'folder';

/** How many files of one batch move at the same time. */
export const MAX_CONCURRENT = 3;

interface Job {
  direction: 'upload' | 'download';
  sessionId: string;
  /** The absolute local path. */
  local: string;
  /** The remote path (the target of an upload, the source of a download). */
  remote: string;
  name: string;
}

/** What a batch of transfers reports as it goes. */
export interface BatchHooks {
  /** A file arrived (or left): the folder shown may have changed. */
  onFileDone?: () => void;
}

/**
 * Uploads and downloads, from the first click to the last notice.
 *
 * Every file is one transfer on the backend and one notice here: a bar, the
 * bytes, and Cancel; the notice goes when the transfer ends and is replaced
 * by what happened. A batch of files moves a few at a time, asks about each
 * file that is in the way, and ends in one summary instead of one notice per
 * file. Nothing is replaced unless the user said so.
 */
class TransferManager {
  /** Transfers the backend is running, by the id it gave. */
  #running = new Map<string, Job>();

  /** How many transfers are running (for the status bar and tests). */
  get running(): number {
    return this.#running.size;
  }

  /** Stops one transfer. */
  cancel(backendId: string | undefined): void {
    if (backendId) void api.sftpCancel(backendId).catch(() => undefined);
  }

  /**
   * Uploads local files into `remoteDir`. Folders are reported, not sent.
   * Resolves when every file has been dealt with.
   */
  async upload(
    sessionId: string,
    remoteDir: string,
    localPaths: string[],
    hooks: BatchHooks = {},
  ): Promise<void> {
    const jobs: Job[] = localPaths.map((local) => {
      const name = localBaseName(local);
      return {
        direction: 'upload',
        sessionId,
        local,
        remote: joinPath(remoteDir, name),
        name,
      };
    });
    await this.#batch(jobs, remoteDir, hooks);
  }

  /**
   * Downloads a file, asking where to put it. Resolves when the transfer is
   * over (or at once when the user dismissed the dialog).
   */
  async download(
    sessionId: string,
    remote: string,
    name: string,
    hooks: BatchHooks = {},
  ): Promise<void> {
    const destination = await saveFile({ title: 'Save the file as', defaultName: name });
    if (!destination) return;
    const job: Job = {
      direction: 'download',
      sessionId,
      local: destination,
      remote,
      name: localBaseName(destination) || name,
    };
    // The save dialog already asked about an existing file.
    await this.#batch([job], localParent(destination), hooks, true);
  }

  async #batch(jobs: Job[], place: string, hooks: BatchHooks, replace = false): Promise<void> {
    if (jobs.length === 0) return;
    // The button of a transfer notice goes through the facade to here.
    notices.addAction('cancel-transfer', (backendId) => this.cancel(backendId));

    const outcomes: { job: Job; outcome: Outcome; message?: string }[] = [];
    let stopped = false;
    const queue = [...jobs];
    const worker = async (): Promise<void> => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        if (stopped) {
          outcomes.push({ job, outcome: 'skipped' });
          continue;
        }
        const result = await this.#move(job, jobs.length > 1, replace, () => {
          stopped = true;
        });
        outcomes.push({ job, ...result });
        if (result.outcome === 'done') hooks.onFileDone?.();
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT, jobs.length) }, () => worker()),
    );
    this.#summarize(outcomes, place, jobs[0].direction);
  }

  /** One file, from the first attempt to its end, asking about a conflict on the way. */
  async #move(
    job: Job,
    inBatch: boolean,
    overwrite: boolean,
    stopBatch: () => void,
  ): Promise<{ outcome: Outcome; message?: string }> {
    let replace = overwrite;
    for (;;) {
      const attempt = await this.#attempt(job, replace);
      switch (attempt.kind) {
        case 'done':
          return { outcome: 'done' };
        case 'cancelled':
          return { outcome: 'cancelled' };
        case 'folder':
          return { outcome: 'folder' };
        case 'failed':
          return { outcome: 'failed', message: attempt.message };
        case 'exists': {
          const answer = await filePrompts.conflict({
            name: job.name,
            place: job.direction === 'upload' ? parentOf(job.remote) : localParent(job.local),
            action: 'upload',
            batch: inBatch,
          });
          if (answer === 'replace') {
            replace = true;
            continue;
          }
          if (answer === 'stop') stopBatch();
          return { outcome: 'skipped' };
        }
      }
    }
  }

  /** Starts the transfer on the backend and waits for its last update. */
  #attempt(job: Job, overwrite: boolean): Promise<Attempt> {
    return new Promise((resolve) => {
      let notice: NoticeHandle | null = null;
      let latest = { done: 0, total: 0 };
      let finished = false;
      let backendId: string | null = null;
      const finish = (attempt: Attempt): void => {
        if (finished) return;
        finished = true;
        notice?.dismiss();
        if (attempt.kind === 'done' || attempt.kind === 'cancelled' || attempt.kind === 'failed') {
          this.#forget(backendId);
        }
        resolve(attempt);
      };

      const channel = new Channel<TransferUpdate>((update) => {
        switch (update.kind) {
          case 'progress':
            latest = { done: update.done, total: update.total };
            notice?.update({ bytesDone: update.done, bytesTotal: update.total });
            return;
          case 'done':
            finish({ kind: 'done', bytes: update.bytes });
            return;
          case 'cancelled':
            finish({ kind: 'cancelled' });
            return;
          case 'failed':
            if (update.code === 'is_folder') finish({ kind: 'folder' });
            else finish({ kind: 'failed', code: update.code, message: update.message });
        }
      });

      const started =
        job.direction === 'upload'
          ? api.sftpUpload(job.sessionId, job.local, job.remote, overwrite, channel)
          : api.sftpDownload(job.sessionId, job.remote, job.local, overwrite, channel);
      started.then(
        (id) => {
          backendId = id;
          this.#running.set(id, job);
          // The transfer may have ended before its id arrived.
          if (finished) {
            this.#forget(id);
            return;
          }
          notice = notify({
            key: job.direction === 'upload' ? 'files.uploading' : 'files.downloading',
            entityId: id,
            values: { name: job.name, bytesDone: latest.done, bytesTotal: latest.total },
            action: 'cancel-transfer',
          });
        },
        (err: unknown) => {
          const failure = failureOf(err);
          if (failure.code === 'exists') finish({ kind: 'exists' });
          else if (failure.code === 'is_folder') finish({ kind: 'folder' });
          else finish({ kind: 'failed', code: failure.code, message: failure.message });
        },
      );
    });
  }

  #forget(backendId: string | null): void {
    if (backendId) this.#running.delete(backendId);
  }

  /** The notices that say how a batch ended. */
  #summarize(
    outcomes: { job: Job; outcome: Outcome; message?: string }[],
    place: string,
    direction: 'upload' | 'download',
  ): void {
    const of = (outcome: Outcome) => outcomes.filter((entry) => entry.outcome === outcome);
    const done = of('done');
    const failed = of('failed');
    const cancelled = of('cancelled');
    const folders = of('folder');
    const upload = direction === 'upload';

    if (outcomes.length === 1) {
      const only = outcomes[0];
      const name = only.job.name;
      if (only.outcome === 'done') {
        notify({ key: upload ? 'files.uploaded' : 'files.downloaded', values: { name, place } });
      } else if (only.outcome === 'failed') {
        notify({ key: 'files.transfer-failed', values: { name, detail: only.message } });
      } else if (only.outcome === 'cancelled') {
        notify({ key: 'files.transfer-cancelled', values: { name } });
      } else if (only.outcome === 'folder') {
        notify({ key: 'files.folder-unsupported', values: { name, count: 1 } });
      }
      return;
    }
    if (done.length > 0) {
      notify({
        key: upload ? 'files.uploaded-many' : 'files.downloaded-many',
        values: { count: done.length, place },
      });
    }
    if (failed.length > 0) {
      notify({
        key: 'files.transfers-failed',
        values: { skipped: failed.length, detail: failed[0].message },
      });
    }
    if (cancelled.length > 0) {
      notify({
        key: 'files.transfer-cancelled',
        values: { name: `${cancelled.length} ${cancelled.length === 1 ? 'file' : 'files'}` },
      });
    }
    if (folders.length > 0) {
      notify({
        key: 'files.folder-unsupported',
        values: { count: folders.length, name: folders[0].job.name },
      });
    }
  }
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '/' : path.slice(0, slash);
}

export const transfers = new TransferManager();
