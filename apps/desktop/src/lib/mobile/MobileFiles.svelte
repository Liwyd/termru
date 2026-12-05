<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { formatSize } from '../files/format';
  import {
    isFolder,
    joinPath,
    kindLabel,
    nameProblem,
    parentPath,
    resolveTyped,
  } from '../files/paths';
  import { api } from '../ipc';
  import { Channel, invoke } from '../ipc-backend';
  import { failureOf, filesFor } from '../stores/files.svelte';
  import type { Pane } from '../stores/sessions.svelte';
  import type { FileEntry, TransferUpdate } from '../types';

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

  const dialogTitle = $derived.by(() => {
    switch (action?.kind) {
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
        return action.entry.name;
      case 'upload':
        return 'Upload file';
      default:
        return '';
    }
  });
  const description = $derived.by(() => {
    switch (action?.kind) {
      case 'replaceRename':
        return `Replace “${action.name}” on the server with “${action.entry.name}”?`;
      case 'replaceUpload':
        return `Replace “${text}” on the server with the selected document?`;
      case 'delete':
        return `Permanently remove “${action.entry.name}” from the server?`;
      case 'recursive':
        return `Permanently remove “${action.entry.name}” and everything in it?`;
      case 'entry':
        return kindLabel(action.entry);
      default:
        return undefined;
    }
  });
</script>

<section class="mobile-files" aria-label="Remote files">
  <div class="file-toolbar">
    <button type="button" onclick={onterminal}>‹ Terminal</button>
    <button
      type="button"
      onclick={() => void files.up()}
      disabled={!online || files.path === '/' || !files.path}>Up</button
    >
    <button
      type="button"
      aria-label="Refresh files"
      onclick={() => void files.refresh()}
      disabled={!online || files.refreshing}>↻</button
    >
  </div>
  <button
    class="file-path"
    type="button"
    disabled={!online}
    onclick={() => open({ kind: 'path' }, files.path || '~')}
  >
    <span aria-hidden="true">/</span>
    {files.path === '/' ? 'Root' : files.path || 'Home'}
  </button>
  {#if transfer}
    <div class="file-transfer">
      <div class="mobile-label" aria-live="polite">
        <strong>{transfer.name}</strong>
        <small>{transfer.cancelling ? 'Cancelling…' : phaseLabels[transfer.phase]}</small>
      </div>
      {#if transfer.phase !== 'choosing_destination'}
        <button
          type="button"
          disabled={!transfer.id || transfer.cancelling}
          onclick={() => void cancelTransfer()}>Cancel transfer</button
        >
        <progress
          max={transfer.total || 1}
          value={transfer.total ? transfer.done : undefined}
          aria-label="File transfer"
        ></progress>
      {/if}
    </div>
  {/if}
  {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
  {#if message}<p class="mobile-detail" role="status">{message}</p>{/if}
  {#if !online}
    <p class="mobile-detail">Reconnect the session to browse remote files.</p>
  {:else if files.status === 'loading'}
    <p role="status">Opening folder…</p>
  {:else if files.failure}
    <p class="mobile-error" role="alert">{files.failure.message}</p>
    <div class="file-toolbar">
      <button type="button" onclick={() => void files.refresh()}>Retry</button>
      <button type="button" onclick={() => void files.open(files.lastGood)}>Go back</button>
    </div>
  {:else}
    <div class="file-toolbar">
      <button
        type="button"
        class="mobile-primary"
        disabled={busy || !!transfer}
        onclick={() => void pick()}>Upload</button
      >
      <button type="button" disabled={busy} onclick={() => open({ kind: 'mkdir' })}
        >New folder</button
      >
      <input type="search" aria-label="Filter files" placeholder="Filter" bind:value={query} />
    </div>
    {#if files.truncated}
      <small class="mobile-detail"
        >Loaded {files.entries.length} of {files.total} server entries.</small
      >
    {/if}
    {#if matches.length}
      <small class="mobile-detail" role="status">
        Showing {visible.length} of {matches.length}
        {query ? 'matches' : 'entries'}.
      </small>
    {/if}
    <ul class="mobile-list">
      {#each visible as entry (entry.path)}
        <li>
          <button
            type="button"
            class="mobile-label mobile-host"
            onclick={() => {
              if (isFolder(entry)) {
                query = '';
                void files.enter(entry);
              } else open({ kind: 'entry', entry });
            }}
          >
            <strong
              ><span aria-hidden="true">{isFolder(entry) ? '▰' : '·'}</span> {entry.name}</strong
            >
            <small class="mobile-detail"
              >{kindLabel(entry)}{entry.kind === 'file'
                ? ` · ${formatSize(entry.size)}`
                : ''}</small
            >
          </button>
          <button
            type="button"
            aria-label={`Actions for ${entry.name}`}
            onclick={() => open({ kind: 'entry', entry })}>•••</button
          >
        </li>
      {:else}
        <li class="mobile-detail">{query ? 'No matching entries' : 'This folder is empty'}</li>
      {/each}
    </ul>
    {#if remaining}
      <button type="button" class="file-more" onclick={() => (limit += pageSize)}>
        Show {Math.min(pageSize, remaining)} more
      </button>
    {/if}
  {/if}
</section>

<SessionDialog
  open={action !== null}
  title={dialogTitle}
  {description}
  onclose={close}
  role={action?.kind === 'entry' ? 'dialog' : 'alertdialog'}
  onsubmit={submit}
>
  {#if action?.kind === 'mkdir' || action?.kind === 'rename' || action?.kind === 'path' || action?.kind === 'upload'}
    <label class="document-field">
      {action.kind === 'path' ? 'Remote path' : 'Name'}
      <input data-autofocus bind:value={text} required autocapitalize="off" spellcheck="false" />
    </label>
  {/if}
  {#if dialogError}<p class="mobile-error" role="alert">{dialogError}</p>{/if}
  {#snippet actions()}
    <button type="button" disabled={busy} onclick={close}
      >{action?.kind === 'entry' ? 'Close' : 'Cancel'}</button
    >
    {#if action?.kind === 'entry'}
      {@const entry = action.entry}
      {#if entry.kind === 'file' || entry.link_kind === 'file'}
        <button type="button" disabled={!!transfer || !online} onclick={() => void download(entry)}
          >Download</button
        >
      {/if}
      <button type="button" onclick={() => open({ kind: 'rename', entry }, entry.name)}
        >Rename</button
      >
      <button type="button" class="danger-outline" onclick={() => open({ kind: 'delete', entry })}
        >Delete</button
      >
    {:else}
      <button
        type="submit"
        disabled={busy || !online}
        class:danger-outline={action?.kind === 'delete' || action?.kind === 'recursive'}
      >
        {action?.kind === 'path'
          ? 'Open'
          : action?.kind === 'mkdir'
            ? 'Create'
            : action?.kind === 'rename'
              ? 'Rename'
              : action?.kind === 'upload'
                ? 'Upload'
                : action?.kind.startsWith('replace')
                  ? 'Replace'
                  : 'Delete'}
      </button>
    {/if}
  {/snippet}
</SessionDialog>

<style>
  .mobile-files {
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 10px 12px;
  }
  .file-toolbar {
    display: flex;
    gap: 6px;
    margin-block: 5px;
    align-items: center;
  }
  .file-toolbar button {
    flex-shrink: 0;
  }
  .file-toolbar input {
    min-width: 0;
  }
  .file-more {
    width: 100%;
    overflow-anchor: none;
  }
  .file-path {
    width: 100%;
    overflow-wrap: anywhere;
    text-align: start;
    font-family: var(--termru-font-mono);
    background: var(--termru-raised);
  }
  .file-path span {
    color: var(--termru-accent-text);
    margin-inline-end: 6px;
  }
  .file-transfer {
    margin-block: 8px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    padding: 8px;
    border: 1px solid var(--termru-border);
    border-radius: 9px;
  }
  progress {
    grid-column: 1 / -1;
    width: 100%;
    accent-color: var(--termru-accent);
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
