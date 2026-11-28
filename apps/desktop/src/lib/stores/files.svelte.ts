import { api } from '../ipc';
import { joinPath, parentPath, sortEntries } from '../files/paths';
import type { FileEntry } from '../types';
import { errorMessage } from './hosts.svelte';

/** Why a file operation failed: the stable code (when there is one) and the words. */
export interface FileFailure {
  code: string | null;
  message: string;
}

/** The outcome of an operation: it worked, or it did not and here is why. */
export type FileResult = { ok: true } | { ok: false; failure: FileFailure };

/** The failure an `invoke` rejected with. */
export function failureOf(err: unknown): FileFailure {
  const code =
    err &&
    typeof err === 'object' &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string'
      ? (err as { code: string }).code
      : null;
  return { code, message: errorMessage(err) };
}

export type FilesStatus = 'loading' | 'ready' | 'error';

/**
 * The folder a file pane shows: where it is, what is in it, what is
 * selected, and the operations on it. One per pane (`filesFor`); it lives as
 * long as the pane does, so going back to the terminal and returning keeps
 * the place and the selection.
 *
 * The model never shows anything itself. A failed navigation is a state
 * (`status: 'error'`, with the failure) the pane draws; a failed operation
 * is a result the caller shows where it belongs (a name that is taken goes
 * under the field, a lost connection goes in a notice).
 */
export class FilesModel {
  readonly paneId: string;
  readonly #sessionId: () => string | null;

  /** The folder shown; while loading or after a failure, the one asked for. */
  path = $state('');
  status = $state<FilesStatus>('loading');
  /** Folders first, then names. */
  entries = $state.raw<FileEntry[]>([]);
  total = $state(0);
  truncated = $state(false);
  failure = $state.raw<FileFailure | null>(null);
  /** The path of the selected entry. */
  selected = $state<string | null>(null);
  /** The last folder that opened, to go back to after a failed navigation. */
  lastGood = $state('');
  /** A refresh runs over the entries that are shown. */
  refreshing = $state(false);
  /** The listing has been loaded at least once. */
  started = false;
  #sequence = 0;

  constructor(paneId: string, sessionId: () => string | null) {
    this.paneId = paneId;
    this.#sessionId = sessionId;
  }

  get sessionId(): string | null {
    return this.#sessionId();
  }

  get selectedEntry(): FileEntry | null {
    return this.entries.find((entry) => entry.path === this.selected) ?? null;
  }

  select(path: string | null): void {
    this.selected = path;
  }

  /** Moves the selection by `step` entries (clamped); nothing selected starts at the edge. */
  move(step: number): void {
    if (this.entries.length === 0) return;
    const index = this.entries.findIndex((entry) => entry.path === this.selected);
    const next = index === -1 ? (step > 0 ? 0 : this.entries.length - 1) : index + step;
    this.selected = this.entries[Math.min(this.entries.length - 1, Math.max(0, next))].path;
  }

  /**
   * Opens a folder. An empty path (the first time) or `~` is the home folder;
   * the server answers with the canonical path. A folder that fails to open
   * is shown as the failure it is, with the old folder one step away.
   */
  async open(path: string, options: { select?: string } = {}): Promise<boolean> {
    this.started = true;
    const sequence = ++this.#sequence;
    const sessionId = this.#sessionId();
    this.status = 'loading';
    this.failure = null;
    this.refreshing = false;
    if (path !== '') this.path = path;
    if (!sessionId) {
      this.#fail(sequence, { code: 'connection_lost', message: 'The session is not connected' });
      return false;
    }
    try {
      const listing = await api.sftpList(sessionId, path);
      if (sequence !== this.#sequence) return false;
      this.path = listing.path;
      this.lastGood = listing.path;
      this.entries = sortEntries(listing.entries);
      this.total = listing.total;
      this.truncated = listing.truncated;
      this.status = 'ready';
      this.selected =
        options.select && this.entries.some((entry) => entry.path === options.select)
          ? options.select
          : null;
      return true;
    } catch (err) {
      this.#fail(sequence, failureOf(err));
      return false;
    }
  }

  /** Reads the folder again, keeping the entries on screen and the selection. */
  async refresh(): Promise<void> {
    if (this.status !== 'ready') {
      await this.open(this.path === '' ? '' : this.path);
      return;
    }
    const sequence = ++this.#sequence;
    const sessionId = this.#sessionId();
    if (!sessionId) return;
    this.refreshing = true;
    try {
      const listing = await api.sftpList(sessionId, this.path);
      if (sequence !== this.#sequence) return;
      this.entries = sortEntries(listing.entries);
      this.total = listing.total;
      this.truncated = listing.truncated;
      this.path = listing.path;
      if (this.selected && !this.entries.some((entry) => entry.path === this.selected)) {
        this.selected = null;
      }
    } catch (err) {
      this.#fail(sequence, failureOf(err));
    } finally {
      if (sequence === this.#sequence) this.refreshing = false;
    }
  }

  /** The folder above the one shown. */
  async up(): Promise<boolean> {
    if (this.path === '' || this.path === '/') return false;
    const child = this.path;
    return this.open(parentPath(child), { select: child });
  }

  /** Opens a folder entry (or a link to one). */
  async enter(entry: FileEntry): Promise<boolean> {
    if (entry.kind !== 'dir' && !(entry.kind === 'symlink' && entry.link_kind === 'dir'))
      return false;
    return this.open(entry.path);
  }

  /** Makes a folder in the folder shown, and selects it. */
  async mkdir(name: string): Promise<FileResult> {
    return this.#change(
      (sessionId) => api.sftpMkdir(sessionId, joinPath(this.path, name)),
      joinPath(this.path, name),
    );
  }

  /** Renames an entry within its folder. `overwrite` replaces a file of that name. */
  async rename(entry: FileEntry, name: string, overwrite = false): Promise<FileResult> {
    const to = joinPath(parentPath(entry.path), name);
    return this.#change((sessionId) => api.sftpRename(sessionId, entry.path, to, overwrite), to);
  }

  /** Deletes an entry; a folder with things in it needs `recursive`. */
  async remove(entry: FileEntry, recursive = false): Promise<FileResult> {
    const result = await this.#change(
      (sessionId) => api.sftpDelete(sessionId, entry.path, recursive).then(() => undefined),
      null,
    );
    return result;
  }

  async #change(
    run: (sessionId: string) => Promise<unknown>,
    select: string | null,
  ): Promise<FileResult> {
    const sessionId = this.#sessionId();
    if (!sessionId) {
      return {
        ok: false,
        failure: { code: 'connection_lost', message: 'The session is not connected' },
      };
    }
    try {
      await run(sessionId);
    } catch (err) {
      return { ok: false, failure: failureOf(err) };
    }
    await this.refresh();
    if (select && this.entries.some((entry) => entry.path === select)) this.selected = select;
    return { ok: true };
  }

  #fail(sequence: number, failure: FileFailure): void {
    if (sequence !== this.#sequence) return;
    this.failure = failure;
    this.status = 'error';
    this.refreshing = false;
  }
}

const models = new Map<string, FilesModel>();

/** The model of a pane, made when the pane first shows its files. */
export function filesFor(paneId: string, sessionId: () => string | null): FilesModel {
  let model = models.get(paneId);
  if (!model) {
    model = new FilesModel(paneId, sessionId);
    models.set(paneId, model);
  }
  return model;
}

/** Forgets the model of a pane that was closed. */
export function disposeFiles(paneId: string): void {
  models.delete(paneId);
}

/** Forgets every model (tests). */
export function resetFiles(): void {
  models.clear();
}
