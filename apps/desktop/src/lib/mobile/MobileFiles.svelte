<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import {
    breadcrumbs,
    isFolder,
    joinPath,
    kindLabel,
    nameProblem,
    parentPath,
    resolveTyped,
  } from '../files/paths';
  import { api } from '../ipc';
  import { Channel, invoke } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { overlaysSettled } from '../overlay-history';
  import { connectFlow } from '../stores/connect.svelte';
  import { failureOf, filesFor } from '../stores/files.svelte';
  import type { Pane } from '../stores/sessions.svelte';
  import { copyText } from '../terminal/links';
  import type { FileEntry, TransferUpdate } from '../types';
  import Fab from './Fab.svelte';
  import FocusBar from './FocusBar.svelte';
  import { entryIcon, entryMeta, entrySize, itemsText } from './files-view';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * The Files of a session, as a page of its own in the session screen's
   * chrome: a slim bar (back to the terminal, "Files" over the host's name,
   * new folder and ⋮), the path as chips, one row per entry with a typed icon
   * and mono meta, a transfer that shows its progress where it happens, and
   * the extended Upload button. A row's ⋮ (or a long press) opens a sheet with
   * what can be done to the entry. Every operation goes through the same store
   * and commands the earlier version used.
   */
  let { pane, onterminal }: { pane: Pane; onterminal: () => void } = $props();

  type PickedDocument = { id: string; name: string };
  const phaseLabels = {
    reading_document: 'Reading document',
    uploading: 'Uploading',
    downloading: 'Downloading',
    choosing_destination: 'Choose where to save the file',
    saving_document: 'Saving document',
  } as const;
  type Phase = keyof typeof phaseLabels;
  type Update = TransferUpdate | { kind: 'phase'; phase: Phase };
  type Task = {
    name: string;
    phase: Phase;
    done: number;
    total: number;
    id?: string;
    cancelling?: boolean;
  };
  type Action =
    | { kind: 'mkdir' | 'path' }
    | { kind: 'rename' | 'delete' | 'recursive' | 'entry'; entry: FileEntry }
    | { kind: 'replaceRename'; entry: FileEntry; name: string }
    | {
        kind: 'upload' | 'replaceUpload';
        document: PickedDocument;
        folder: string;
        sessionId: string;
      };

  const files = filesFor(
    untrack(() => pane.id),
    () => pane.sessionId,
  );
  const online = $derived(pane.status.state === 'ready' && pane.sessionId !== null);
  const pageSize = 100;
  let query = $state('');
  let limit = $state(pageSize);
  let action = $state<Action | null>(null);
  let text = $state('');
  let busy = $state(false);
  let transfer = $state<Task | null>(null);
  let message = $state('');
  let error = $state('');
  let dialogError = $state('');
  let alive = true;
  let connection: string | null = null;
  /** The sheet of an entry, and the menu of the page. */
  let sheetEntry = $state.raw<FileEntry | null>(null);
  let menuOpen = $state(false);
  let filtering = $state(false);
  let crumbs = $state<HTMLElement>();
  const trail = $derived(breadcrumbs(files.path));
  let lastEntry = $state.raw<FileEntry | null>(null);
  $effect(() => {
    if (sheetEntry) lastEntry = sheetEntry;
  });
  const sheetShown = $derived(sheetEntry ?? lastEntry);
  /** What the dialog shows while it leaves, after `action` is gone. */
  let lastAction = $state.raw<Action | null>(null);
  $effect(() => {
    if (action) lastAction = action;
  });
  const current = $derived(action ?? lastAction);
  const now = $derived(Date.now());

  const needle = $derived(query.toLocaleLowerCase());
  const matches = $derived(
    needle
      ? files.entries.filter((entry) => entry.name.toLocaleLowerCase().includes(needle))
      : files.entries,
  );
  const visible = $derived(matches.slice(0, limit));
  const remaining = $derived(matches.length - visible.length);

  $effect(() => {
    void pane.sessionId;
    void files.path;
    void query;
    limit = pageSize;
  });

  $effect(() => {
    const id = pane.sessionId;
    if (online && id && id !== connection) {
      connection = id;
      untrack(() => void files.open(files.lastGood));
    }
    if (!online) connection = null;
  });

  // The path is long: keep its end (where you are) in view.
  $effect(() => {
    void files.path;
    const row = crumbs;
    if (row) requestAnimationFrame(() => (row.scrollLeft = row.scrollWidth));
  });

  onDestroy(() => {
    alive = false;
    if (transfer?.id) void api.sftpCancel(transfer.id).catch(() => {});
    if (action?.kind === 'upload' || action?.kind === 'replaceUpload') discard(action.document);
  });

  function open(next: Action, initial = ''): void {
    text = initial;
    dialogError = '';
    action = next;
  }

  function discard(document: PickedDocument): void {
    void invoke('sftp_discard_document', { documentId: document.id }).catch(() => {});
  }

  function close(): void {
    if (busy) return;
    if (action?.kind === 'upload' || action?.kind === 'replaceUpload') discard(action.document);
    action = null;
  }

  async function pick(): Promise<void> {
    if (!pane.sessionId || busy) return;
    const sessionId = pane.sessionId;
    const folder = files.path;
    busy = true;
    error = '';
    message = '';
    try {
      const document = await invoke<PickedDocument | null>('sftp_pick_document', { sessionId });
      if (document) {
        if (!alive || pane.sessionId !== sessionId) discard(document);
        else open({ kind: 'upload', document, folder, sessionId }, document.name);
      }
    } catch (err) {
      error = failureOf(err).message;
    } finally {
      busy = false;
    }
  }

  async function runTransfer(
    name: string,
    phase: Phase,
    command: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    error = '';
    message = '';
    transfer = { name, phase, done: 0, total: 0 };
    const channel = new Channel<Update>((update) => {
      if (!alive || !transfer) return;
      if (update.kind === 'phase') {
        transfer = { ...transfer, phase: update.phase, done: 0, total: 0 };
      } else if (update.kind === 'progress') {
        transfer = { ...transfer, done: update.done, total: update.total };
      } else {
        transfer = null;
        if (update.kind === 'failed') error = update.message;
        else if (update.kind === 'cancelled') message = 'Transfer cancelled';
        else {
          message = command === 'sftp_upload_document' ? 'Upload complete' : 'Download saved';
          if (
            command === 'sftp_upload_document' &&
            files.path === parentPath(String(args.remotePath))
          )
            void files.refresh();
        }
      }
    });
    try {
      const id = await invoke<string>(command, { ...args, channel });
      if (!alive) void api.sftpCancel(id).catch(() => {});
      else if (transfer) transfer = { ...transfer, id };
    } catch (err) {
      transfer = null;
      throw err;
    }
  }

  async function cancelTransfer(): Promise<void> {
    if (!transfer?.id) return;
    const id = transfer.id;
    transfer = { ...transfer, cancelling: true };
    try {
      await api.sftpCancel(id);
    } catch (err) {
      if (transfer?.id === id) transfer = { ...transfer, cancelling: false };
      error = failureOf(err).message;
    }
  }

  async function download(entry: FileEntry): Promise<void> {
    const sessionId = pane.sessionId;
    if (!sessionId || transfer || busy) return;
    action = null;
    try {
      await runTransfer(entry.name, 'downloading', 'sftp_download_document', {
        sessionId,
        remotePath: entry.path,
      });
    } catch (err) {
      error = failureOf(err).message;
    }
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const next = action;
    if (!next || busy || !online) return;
    if (next.kind === 'entry') return;
    if (next.kind === 'path') {
      action = null;
      query = '';
      await files.open(resolveTyped(text, files.path));
      return;
    }
    if (
      next.kind === 'mkdir' ||
      next.kind === 'rename' ||
      next.kind === 'upload' ||
      next.kind === 'replaceUpload'
    ) {
      const problem = nameProblem(text);
      if (problem) {
        dialogError = problem;
        return;
      }
    }
    busy = true;
    dialogError = '';
    try {
      if (next.kind === 'upload' || next.kind === 'replaceUpload') {
        if (pane.sessionId !== next.sessionId)
          throw new Error('Choose the document again for this connection.');
        await runTransfer(text, 'reading_document', 'sftp_upload_document', {
          sessionId: next.sessionId,
          documentId: next.document.id,
          remotePath: joinPath(next.folder, text),
          overwrite: next.kind === 'replaceUpload',
        });
        action = null;
        return;
      }
      let result;
      switch (next.kind) {
        case 'mkdir':
          result = await files.mkdir(text);
          break;
        case 'rename':
          result = await files.rename(next.entry, text);
          break;
        case 'replaceRename':
          result = await files.rename(next.entry, next.name, true);
          break;
        case 'delete':
        case 'recursive':
          result = await files.remove(next.entry, next.kind === 'recursive');
          break;
        default:
          return;
      }
      if (result.ok) action = null;
      else if (next.kind === 'rename' && result.failure.code === 'exists')
        open({ kind: 'replaceRename', entry: next.entry, name: text });
      else if (next.kind === 'delete' && result.failure.code === 'not_empty')
        open({ kind: 'recursive', entry: next.entry });
      else dialogError = result.failure.message;
    } catch (err) {
      const failure = failureOf(err);
      if (next.kind === 'upload' && failure.code === 'exists')
        action = { ...next, kind: 'replaceUpload' };
      else dialogError = failure.message;
    } finally {
      busy = false;
    }
  }

  /** Closes the entry sheet, then runs what the user chose. */
  async function then(action: () => unknown): Promise<void> {
    sheetEntry = null;
    menuOpen = false;
    await overlaysSettled();
    await action();
  }

  async function copyPath(entry: FileEntry): Promise<void> {
    if (await copyText(entry.path)) {
      notify({ key: 'files.path-copied', values: { place: entry.path } });
    }
  }

  const canDownload = (entry: FileEntry): boolean =>
    entry.kind === 'file' || entry.link_kind === 'file';

  /** A tap: a folder opens, a file asks what to do with it. */
  function tap(entry: FileEntry): void {
    if (isFolder(entry)) {
      query = '';
      void files.enter(entry);
    } else sheetEntry = entry;
  }

  const dialogTitle = $derived.by(() => {
    switch (current?.kind) {
      case 'mkdir':
        return 'New folder';
      case 'path':
        return 'Go to path';
      case 'rename':
        return 'Rename';
      case 'replaceRename':
      case 'replaceUpload':
        return 'Replace existing file?';
      case 'delete':
        return 'Delete from server?';
      case 'recursive':
        return 'Delete folder and contents?';
      case 'entry':
        return current.entry.name;
      case 'upload':
        return 'Upload file';
      default:
        return '';
    }
  });
  const description = $derived.by(() => {
    switch (current?.kind) {
      case 'replaceRename':
        return `Replace “${current.name}” on the server with “${current.entry.name}”?`;
      case 'replaceUpload':
        return `Replace “${text}” on the server with the selected document?`;
      case 'delete':
        return `Permanently remove “${current.entry.name}” from the server?`;
      case 'recursive':
        return `Permanently remove “${current.entry.name}” and everything in it?`;
      case 'entry':
        return kindLabel(current.entry);
      default:
        return undefined;
    }
  });
</script>

<section class="mobile-files" aria-label="Remote files">
  <FocusBar back="Back to terminal" onback={onterminal}>
    {#snippet title()}
      <span class="t1">Files</span>
      <span class="t2">{pane.host?.name ?? ''}</span>
    {/snippet}
    {#snippet actions()}
      <button
        type="button"
        class="icon"
        aria-label="Search this folder"
        aria-pressed={filtering}
        disabled={!online}
        onclick={() => {
          filtering = !filtering;
          if (!filtering) query = '';
        }}
      >
        <MobileIcon name="search" />
      </button>
      <button
        type="button"
        class="icon"
        aria-label="New folder"
        disabled={!online || busy}
        onclick={() => open({ kind: 'mkdir' })}
      >
        <MobileIcon name="folder-plus" />
      </button>
      <button
        type="button"
        class="icon"
        aria-label="More"
        disabled={!online}
        onclick={() => (menuOpen = true)}
      >
        <MobileIcon name="more" />
      </button>
    {/snippet}
  </FocusBar>

  <div class="scroll">
    <nav class="crumbs" aria-label="Path" bind:this={crumbs}>
      {#each trail as crumb, index (crumb.path)}
        {#if index > 0}<MobileIcon name="chev-r" size={20} />{/if}
        <button
          type="button"
          class="crumb"
          aria-current={index === trail.length - 1 ? 'page' : undefined}
          disabled={!online}
          onclick={() => {
            query = '';
            void files.open(crumb.path);
          }}
        >
          {crumb.label}
        </button>
      {:else}
        <button
          type="button"
          class="crumb"
          aria-current="page"
          disabled={!online}
          onclick={() => open({ kind: 'path' }, '~')}
        >
          Home
        </button>
      {/each}
    </nav>

    {#if transfer}
      <div class="transfer">
        <span class="tile" aria-hidden="true">
          <MobileIcon
            name={transfer.phase === 'uploading' || transfer.phase === 'reading_document'
              ? 'upload'
              : 'download'}
          />
        </span>
        <div class="tx" aria-live="polite">
          <strong>{transfer.name}</strong>
          <span class="meta accent">
            {transfer.cancelling ? 'Cancelling…' : phaseLabels[transfer.phase]}
          </span>
        </div>
        {#if transfer.phase !== 'choosing_destination'}
          <button
            type="button"
            class="cancel"
            disabled={!transfer.id || transfer.cancelling}
            onclick={() => void cancelTransfer()}
          >
            Cancel transfer
          </button>
          <progress
            max={transfer.total || 1}
            value={transfer.total ? transfer.done : undefined}
            aria-label="File transfer"
          ></progress>
        {/if}
      </div>
    {/if}
    {#if error}
      <p class="note err" role="alert"><MobileIcon name="alert" size={20} />{error}</p>
    {/if}
    {#if message}
      <p class="note ok" role="status"><MobileIcon name="check" size={20} />{message}</p>
    {/if}

    {#if !online}
      <div class="state">
        <p>Reconnect the session to browse remote files.</p>
        {#if pane.dead || pane.status.state === 'failed'}
          <button type="button" class="text" onclick={() => void connectFlow.reconnect(pane)}>
            Reconnect
          </button>
        {/if}
      </div>
    {:else if files.status === 'loading'}
      <p class="state" role="status">Opening folder…</p>
    {:else if files.failure}
      <div class="state">
        <p class="err" role="alert">{files.failure.message}</p>
        <div class="pair">
          <button type="button" class="text" onclick={() => void files.refresh()}>Retry</button>
          <button type="button" class="text" onclick={() => void files.open(files.lastGood)}>
            Go back
          </button>
        </div>
      </div>
    {:else}
      {#if filtering}
        <input
          type="search"
          class="filter"
          aria-label="Filter files"
          placeholder="Filter files"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          bind:value={query}
        />
      {/if}
      {#if files.truncated}
        <p class="count">Loaded {files.entries.length} of {files.total} server entries.</p>
      {/if}
      <p class="count" role="status">
        {#if remaining > 0 || query}
          Showing {visible.length} of {matches.length}
          {query ? 'matches' : 'entries'}.
        {:else}
          {itemsText(matches.length)}
        {/if}
      </p>
      {#if matches.length}
        <ul class="entries">
          {#each visible as entry (entry.path)}
            <li class="entry">
              <button
                type="button"
                class="main"
                onclick={() => tap(entry)}
                oncontextmenu={(event) => {
                  event.preventDefault();
                  sheetEntry = entry;
                }}
              >
                <span class="tile" class:folder={isFolder(entry)} aria-hidden="true">
                  <MobileIcon name={entryIcon(entry)} />
                </span>
                <span class="tx">
                  <strong class:dir={isFolder(entry)}>{entry.name}</strong>
                  <span class="meta">{entryMeta(entry, now)}</span>
                </span>
                {#if entrySize(entry)}<span class="size">{entrySize(entry)}</span>{/if}
              </button>
              <button
                type="button"
                class="more"
                aria-label={`Actions for ${entry.name}`}
                onclick={() => (sheetEntry = entry)}
              >
                <MobileIcon name="more" />
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="state">{query ? 'No matching entries' : 'This folder is empty'}</p>
      {/if}
      {#if remaining}
        <button type="button" class="file-more" onclick={() => (limit += pageSize)}>
          Show {Math.min(pageSize, remaining)} more
        </button>
      {/if}
    {/if}
  </div>

  {#if online && files.status === 'ready'}
    <Fab
      label="Upload"
      icon="upload"
      inset
      disabled={busy || !!transfer}
      onclick={() => void pick()}
    />
  {/if}
</section>

<BottomSheet
  open={sheetEntry !== null}
  onclose={() => (sheetEntry = null)}
  title={sheetShown?.name ?? 'Entry'}
  description={sheetShown ? kindLabel(sheetShown) : undefined}
>
  {#snippet lead()}
    {#if sheetShown}<span class="tile big" aria-hidden="true">
        <MobileIcon name={entryIcon(sheetShown)} />
      </span>{/if}
  {/snippet}
  {#if sheetShown}
    {@const entry = sheetShown}
    <ul class="sheet-rows">
      {#if canDownload(entry)}
        <li>
          <button
            type="button"
            class="sheet-row accent"
            data-autofocus
            disabled={!!transfer || !online}
            onclick={() => void then(() => download(entry))}
          >
            <MobileIcon name="download" /><span>Download</span>
          </button>
        </li>
      {/if}
      <li>
        <button
          type="button"
          class="sheet-row"
          onclick={() => void then(() => open({ kind: 'rename', entry }, entry.name))}
        >
          <MobileIcon name="pencil" /><span>Rename</span>
        </button>
      </li>
      <li>
        <button type="button" class="sheet-row" onclick={() => void then(() => copyPath(entry))}>
          <MobileIcon name="copy" /><span>Copy path</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          class="sheet-row danger"
          onclick={() => void then(() => open({ kind: 'delete', entry }))}
        >
          <MobileIcon name="trash" /><span>Delete</span>
        </button>
      </li>
    </ul>
    <p class="sheet-note">{entry.path}</p>
  {/if}
</BottomSheet>

<BottomSheet
  open={menuOpen}
  onclose={() => (menuOpen = false)}
  title="Files"
  description={files.path}
  monoDescription
>
  <ul class="sheet-rows">
    <li>
      <button
        type="button"
        class="sheet-row"
        disabled={files.refreshing}
        onclick={() => void then(() => files.refresh())}
      >
        <MobileIcon name="refresh" /><span>Refresh</span>
      </button>
    </li>
    <li>
      <button
        type="button"
        class="sheet-row"
        onclick={() => void then(() => open({ kind: 'path' }, files.path || '~'))}
      >
        <MobileIcon name="arrow-r" /><span>Go to path</span>
      </button>
    </li>
    <li>
      <button
        type="button"
        class="sheet-row"
        disabled={files.path === '/' || !files.path}
        onclick={() => void then(() => files.up())}
      >
        <MobileIcon name="arrow-u" /><span>Up one folder</span>
      </button>
    </li>
  </ul>
</BottomSheet>

<SessionDialog
  open={action !== null && action.kind !== 'entry'}
  title={dialogTitle}
  {description}
  onclose={close}
  role="alertdialog"
  onsubmit={submit}
>
  {#if current?.kind === 'mkdir' || current?.kind === 'rename' || current?.kind === 'path' || current?.kind === 'upload'}
    <label class="document-field">
      {current.kind === 'path' ? 'Remote path' : 'Name'}
      <input data-autofocus bind:value={text} required autocapitalize="off" spellcheck="false" />
    </label>
  {/if}
  {#if dialogError}<p class="mobile-error" role="alert">{dialogError}</p>{/if}
  {#snippet actions()}
    <button type="button" class="quiet" disabled={busy} onclick={close}>Cancel</button>
    <button
      type="submit"
      class={current?.kind === 'delete' || current?.kind === 'recursive'
        ? 'danger-outline'
        : 'primary'}
      disabled={busy || !online}
    >
      {current?.kind === 'path'
        ? 'Open'
        : current?.kind === 'mkdir'
          ? 'Create'
          : current?.kind === 'rename'
            ? 'Rename'
            : current?.kind === 'upload'
              ? 'Upload'
              : current?.kind.startsWith('replace')
                ? 'Replace'
                : 'Delete'}
    </button>
  {/snippet}
</SessionDialog>

<style>
  .mobile-files {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .t1 {
    padding: 0 var(--termru-space-8);
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .t2 {
    overflow: hidden;
    padding: 0 var(--termru-space-8);
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-bottom: calc(104px + var(--inset-b));
  }

  /* ---- the path as chips ---- */
  .crumbs {
    display: flex;
    align-items: center;
    gap: var(--termru-space-4);
    padding: var(--termru-space-8) var(--termru-space-16);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .crumbs::-webkit-scrollbar {
    display: none;
  }

  .crumbs :global(.mobile-icon) {
    color: var(--termru-text-3);
  }

  .crumb {
    flex: none;
    min-height: 40px;
    height: 40px;
    padding: 0 var(--termru-space-12);
    border-radius: 999px;
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
    white-space: nowrap;
  }

  .crumb[aria-current='page'] {
    background: var(--termru-accent-soft);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 40%, transparent);
    color: var(--termru-accent-text);
  }

  .count {
    margin: var(--termru-space-8) var(--termru-space-20) var(--termru-space-8);
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }

  .filter {
    display: block;
    width: calc(100% - 2 * var(--termru-space-16));
    margin: var(--termru-space-4) var(--termru-space-16) 0;
    border: 0;
    border-radius: 999px;
    background: var(--termru-raised);
    box-shadow: inset 0 0 0 1px var(--termru-border);
    padding: 0 var(--termru-space-16);
  }

  .filter:focus {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--termru-accent);
  }

  /* ---- the list ---- */
  .entries {
    margin: 0 var(--termru-space-16);
    padding: var(--termru-space-4);
    list-style: none;
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
    overflow-anchor: none;
  }

  .entry {
    position: relative;
    display: flex;
    align-items: center;
    min-height: 64px;
    border-radius: 16px;
  }

  .entry + .entry::before {
    content: '';
    position: absolute;
    top: 0;
    left: 64px;
    right: var(--termru-space-12);
    height: 1px;
    background: var(--termru-line);
  }

  .main {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--termru-space-12);
    min-width: 0;
    min-height: 64px;
    padding: 0 0 0 var(--termru-space-12);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
  }

  .tile {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
  }

  .tile.folder {
    color: var(--termru-accent-text);
  }

  .tile.big {
    display: grid;
    place-items: center;
  }

  .tx {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  .tx strong {
    overflow: hidden;
    font-size: 17px;
    line-height: 24px;
    font-weight: 400;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tx strong.dir {
    font-weight: 600;
  }

  .meta {
    overflow: hidden;
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .meta.accent {
    color: var(--termru-accent-text);
    font-family: inherit;
  }

  .size {
    flex: none;
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
  }

  .more {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-3);
  }

  /* ---- a transfer, where it happens ---- */
  .transfer {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--termru-space-12);
    row-gap: var(--termru-space-8);
    margin: var(--termru-space-8) var(--termru-space-16);
    padding: var(--termru-space-12);
    border-radius: 20px;
    background: var(--termru-accent-soft);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 30%, transparent);
  }

  .transfer .tx strong {
    font-weight: 600;
  }

  .cancel {
    min-height: 48px;
    padding: 0 var(--termru-space-8);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-accent-text);
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  progress {
    grid-column: 1 / -1;
    width: 100%;
    height: 4px;
    appearance: none;
    border: 0;
    border-radius: 2px;
    background: var(--termru-raised-2);
    accent-color: var(--termru-accent);
    overflow: hidden;
  }

  progress::-webkit-progress-bar {
    background: var(--termru-raised-2);
  }

  progress::-webkit-progress-value {
    background: var(--termru-accent);
    border-radius: 2px;
  }

  progress::-moz-progress-bar {
    background: var(--termru-accent);
  }

  .note {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    margin: var(--termru-space-8) var(--termru-space-16);
    font-size: 15px;
    line-height: 20px;
  }

  .note.err {
    color: var(--termru-err-text);
  }

  .note.ok {
    color: var(--termru-live-text);
  }

  .state {
    margin: var(--termru-space-24) var(--termru-space-20) 0;
    color: var(--termru-text-2);
  }

  .state p {
    margin: 0 0 var(--termru-space-8);
  }

  .state .err {
    color: var(--termru-err-text);
  }

  .pair {
    display: flex;
    gap: var(--termru-space-8);
  }

  .text {
    padding: 0 var(--termru-space-12);
    background: transparent;
    color: var(--termru-accent-text);
    font-weight: 600;
  }

  .file-more {
    display: block;
    width: calc(100% - 2 * var(--termru-space-16));
    margin: var(--termru-space-12) var(--termru-space-16) 0;
    border-radius: 16px;
    background: var(--termru-raised);
    color: var(--termru-text);
    font-weight: 600;
    overflow-anchor: none;
  }

  .document-field {
    display: grid;
    gap: 4px;
  }

  .document-field input {
    width: 100%;
    min-height: 44px;
  }
</style>
