<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { formatFullTime, formatMode, formatModified, formatSize } from '../files/format';
  import {
    baseName,
    breadcrumbs,
    isFolder,
    kindLabel,
    nameProblem,
    parentPath,
    resolveTyped,
  } from '../files/paths';
  import { onFileDrag, openFiles } from '../ipc-backend';
  import { isMac } from '../keybindings';
  import type { MenuEntry } from '../menu';
  import { notify } from '../notify.svelte';
  import { focusIsFree } from '../terminal/focus';
  import { copyText } from '../terminal/links';
  import { getTerminal } from '../terminal/registry';
  import { filePrompts } from '../stores/file-prompts.svelte';
  import { filesFor, type FileFailure } from '../stores/files.svelte';
  import { sessions, type Pane } from '../stores/sessions.svelte';
  import { transfers } from '../stores/transfers.svelte';
  import type { FileEntry } from '../types';
  import Icon from './Icon.svelte';
  import PopMenu from './PopMenu.svelte';

  /**
   * The files of a session: the folder on the server, in the pane where the
   * terminal is (the terminal keeps running behind it).
   *
   * One toolbar (Terminal, the path, Upload, New folder, Refresh), a
   * borderless list (name, size, modified; folders first), and the states a
   * folder can be in: loading, empty, failed (no access, gone, connection
   * lost, no SFTP on the server). The path is breadcrumbs until it is
   * clicked; then it is a field. Files dropped from the system on the pane
   * are uploaded to the folder shown, or to the folder row they landed on.
   *
   * Keyboard (the list has the focus): arrows, Home, End, Page Up/Down move;
   * Enter opens a folder; Backspace goes up; F2 renames; Delete deletes
   * (after asking); Ctrl+Shift+N makes a folder; F5 reads the folder again;
   * Ctrl+L types a path; letters jump to a name; the Menu key opens the
   * context menu. Nothing here moves with a key press.
   */
  let { pane, focused = false }: { pane: Pane; focused?: boolean } = $props();

  // `pane` may be a plain object (a test) or the store's own: the session id
  // is read from the store at the moment it is needed.
  const model = filesFor(
    untrack(() => pane.id),
    () => sessions.paneById(pane.id)?.sessionId ?? pane.sessionId,
  );
  const uid = $props.id();

  const online = $derived(pane.status.state === 'ready' && pane.sessionId !== null);
  const tabActive = $derived(
    sessions.activeId !== null && sessions.tabOfPane(pane.id)?.id === sessions.activeId,
  );

  type Screen = 'offline' | 'loading' | 'error' | 'empty' | 'list';
  const screen = $derived<Screen>(
    !online
      ? 'offline'
      : model.status === 'loading'
        ? 'loading'
        : model.status === 'error'
          ? 'error'
          : model.entries.length === 0
            ? 'empty'
            : 'list',
  );

  let root = $state<HTMLElement | null>(null);
  let grid = $state<HTMLElement | null>(null);

  // --- Loading and reconnecting ------------------------------------------------

  let wasOnline = untrack(() => online);
  $effect(() => {
    const now = online;
    untrack(() => {
      if (now && !model.started) void model.open('');
      // The session came back: the folder is read again.
      else if (now && !wasOnline && model.started) void model.open(model.path);
      wasOnline = now;
    });
  });

  // The pane has the keyboard when it is the focused one of the visible tab.
  $effect(() => {
    if (!focused || !tabActive || !grid) return;
    untrack(() => {
      if (focusIsFree() && (screen === 'list' || screen === 'empty')) grid?.focus();
    });
  });

  // --- The list -------------------------------------------------------------------

  const selectedIndex = $derived(model.entries.findIndex((entry) => entry.path === model.selected));
  const rowId = (index: number): string => `${uid}-row-${index}`;
  const activeDescendant = $derived(selectedIndex >= 0 ? rowId(selectedIndex) : undefined);

  // The selected row stays in view.
  $effect(() => {
    const index = selectedIndex;
    if (index < 0 || !root) return;
    untrack(() => {
      const row = root?.querySelector<HTMLElement>(`[id="${rowId(index)}"]`);
      row?.scrollIntoView?.({ block: 'nearest' });
    });
  });

  const summary = $derived.by(() => {
    const folders = model.entries.filter(isFolder).length;
    const files = model.entries.length - folders;
    const parts: string[] = [];
    if (folders > 0) parts.push(`${folders} ${folders === 1 ? 'folder' : 'folders'}`);
    if (files > 0) parts.push(`${files} ${files === 1 ? 'file' : 'files'}`);
    return parts.join(' · ');
  });

  function sizeOf(entry: FileEntry): string {
    return entry.kind === 'file' || entry.link_kind === 'file' ? formatSize(entry.size) : '';
  }

  function rowLabel(entry: FileEntry): string {
    const bits = [entry.name, kindLabel(entry)];
    const size = sizeOf(entry);
    if (size) bits.push(size);
    if (entry.modified !== null) bits.push(`modified ${formatModified(entry.modified)}`);
    if (entry.kind === 'symlink' && entry.link_target) bits.push(`points to ${entry.link_target}`);
    return bits.join(', ');
  }

  function rowTitle(entry: FileEntry): string {
    const lines = [entry.path];
    if (entry.kind === 'symlink' && entry.link_target) lines.push(`→ ${entry.link_target}`);
    const mode = formatMode(entry.mode);
    if (mode) lines.push(mode);
    const time = formatFullTime(entry.modified);
    if (time) lines.push(time);
    return lines.join('\n');
  }

  // --- Navigation ---------------------------------------------------------------------

  async function goUp(): Promise<void> {
    if (await model.up()) await tick();
  }

  async function activate(entry: FileEntry): Promise<void> {
    if (isFolder(entry)) await model.enter(entry);
  }

  function showTerminal(): void {
    sessions.setView(pane, 'terminal');
    void tick().then(() => getTerminal(pane.id)?.term.focus());
  }

  // --- The path ---------------------------------------------------------------------------

  let editingPath = $state(false);
  let pathText = $state('');
  let pathField = $state<HTMLInputElement | null>(null);
  let crumbs = $state<HTMLElement | null>(null);

  const trail = $derived(breadcrumbs(model.path));

  // The end of a long path (where you are) stays in view.
  $effect(() => {
    void trail;
    if (!crumbs) return;
    untrack(() => {
      if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth;
    });
  });

  async function editPath(): Promise<void> {
    pathText = model.path;
    editingPath = true;
    await tick();
    pathField?.focus();
    pathField?.select();
  }

  async function finishPath(commit: boolean): Promise<void> {
    if (!editingPath) return;
    editingPath = false;
    const typed = pathText;
    await tick();
    if (commit && typed.trim() !== '') {
      const target = resolveTyped(typed, model.path);
      if (target !== model.path) await model.open(target);
    }
    await tick();
    grid?.focus();
  }

  // --- Making, renaming, deleting -------------------------------------------------------

  /** The row being renamed (its path), or null. */
  let renaming = $state<string | null>(null);
  let renameValue = $state('');
  let renameError = $state<string | null>(null);
  let creating = $state(false);
  let createValue = $state('New folder');
  let createError = $state<string | null>(null);
  let busy = $state(false);

  /** Puts the cursor in an inline field, with the name (not the extension) selected. */
  function edit(node: HTMLInputElement, options: { whole: boolean }): void {
    node.focus();
    const dot = node.value.lastIndexOf('.');
    node.setSelectionRange(0, options.whole || dot <= 0 ? node.value.length : dot);
  }

  function startRename(entry: FileEntry | null = model.selectedEntry): void {
    if (!entry || busy) return;
    creating = false;
    renaming = entry.path;
    renameValue = entry.name;
    renameError = null;
  }

  function cancelEditing(): void {
    renaming = null;
    creating = false;
    renameError = null;
    createError = null;
    void tick().then(() => grid?.focus());
  }

  async function commitRename(): Promise<void> {
    const entry = model.entries.find((candidate) => candidate.path === renaming);
    if (!entry || busy) return;
    const name = renameValue.trim();
    if (name === entry.name) return cancelEditing();
    const problem = nameProblem(name);
    if (problem) {
      renameError = problem;
      return;
    }
    busy = true;
    try {
      let result = await model.rename(entry, name);
      if (!result.ok && result.failure.code === 'exists') {
        const answer = await filePrompts.conflict({
          name,
          place: model.path,
          action: 'rename',
          batch: false,
        });
        if (answer !== 'replace') {
          renameError = `A file named “${name}” already exists`;
          return;
        }
        result = await model.rename(entry, name, true);
      }
      if (result.ok) {
        cancelEditing();
        return;
      }
      if (result.failure.code === 'exists_dir' || result.failure.code === 'exists') {
        renameError = `A folder named “${name}” already exists`;
      } else {
        cancelEditing();
        report('files.rename-failed', result.failure);
      }
    } finally {
      busy = false;
    }
  }

  function startCreate(): void {
    if (busy || (screen !== 'list' && screen !== 'empty')) return;
    renaming = null;
    creating = true;
    createValue = 'New folder';
    createError = null;
  }

  async function commitCreate(): Promise<void> {
    if (busy) return;
    const name = createValue.trim();
    const problem = nameProblem(name);
    if (problem) {
      createError = problem;
      return;
    }
    busy = true;
    try {
      const result = await model.mkdir(name);
      if (result.ok) {
        cancelEditing();
        return;
      }
      if (result.failure.code === 'exists' || result.failure.code === 'exists_dir') {
        createError = `“${name}” already exists`;
      } else {
        cancelEditing();
        report('files.mkdir-failed', result.failure);
      }
    } finally {
      busy = false;
    }
  }

  async function askDelete(entry: FileEntry | null = model.selectedEntry): Promise<void> {
    if (!entry || busy) return;
    const folder = entry.kind === 'dir';
    const link = entry.kind === 'symlink';
    const confirmed = await filePrompts.confirm({
      title: `Delete “${entry.name}”?`,
      body: folder
        ? 'The folder is removed from the server. This cannot be undone.'
        : link
          ? 'The link is removed from the server. What it points to stays.'
          : 'The file is removed from the server. This cannot be undone.',
      confirmLabel: folder ? 'Delete folder' : link ? 'Delete link' : 'Delete file',
    });
    if (!confirmed) return;
    busy = true;
    try {
      let result = await model.remove(entry, false);
      if (!result.ok && result.failure.code === 'not_empty') {
        // The second question is the one that matters: everything inside goes too.
        const everything = await filePrompts.confirm({
          title: `“${entry.name}” is not empty`,
          body: 'Everything inside it is deleted with it. This cannot be undone.',
          confirmLabel: 'Delete everything',
        });
        if (!everything) return;
        result = await model.remove(entry, true);
      }
      if (result.ok) notify({ key: 'files.deleted', values: { name: entry.name } });
      else report('files.delete-failed', result.failure);
    } finally {
      busy = false;
      void tick().then(() => grid?.focus());
    }
  }

  function report(
    key: 'files.rename-failed' | 'files.mkdir-failed' | 'files.delete-failed',
    failure: FileFailure,
  ): void {
    notify({ key, values: { detail: failure.message } });
  }

  // --- Transfers -----------------------------------------------------------------------------

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** A file arrived: the folder is read again, once for a burst of files. */
  function scheduleRefresh(): void {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void model.refresh(), 250);
  }

  async function chooseUploads(): Promise<void> {
    const sessionId = pane.sessionId;
    if (!sessionId || (screen !== 'list' && screen !== 'empty')) return;
    const paths = await openFiles({ title: 'Upload files to this folder' });
    if (paths.length === 0) return;
    await transfers.upload(sessionId, model.path, paths, { onFileDone: scheduleRefresh });
  }

  function download(entry: FileEntry | null = model.selectedEntry): void {
    const sessionId = pane.sessionId;
    if (!entry || !sessionId || !canDownload(entry)) return;
    void transfers.download(sessionId, entry.path, entry.name);
  }

  function canDownload(entry: FileEntry): boolean {
    return entry.kind === 'file' || (entry.kind === 'symlink' && entry.link_kind === 'file');
  }

  function whyNotDownload(entry: FileEntry): string | undefined {
    if (canDownload(entry)) return undefined;
    if (isFolder(entry)) return 'Folders cannot be downloaded yet';
    if (entry.kind === 'symlink') return 'The link points to nothing a file can be taken from';
    return 'Only regular files can be downloaded';
  }

  // Files dropped from the system. The window reports where they landed; this
  // pane takes the ones that landed on it.
  let dropActive = $state(false);
  let dropTarget = $state<string | null>(null);

  function inside(x: number, y: number): boolean {
    // Only a folder that is shown can take files.
    if (!root || (screen !== 'list' && screen !== 'empty')) return false;
    const box = root.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  }

  /** The folder under the pointer, if the pointer is on a folder row. */
  function folderAt(x: number, y: number): string | null {
    const row = document.elementFromPoint?.(x, y)?.closest<HTMLElement>('[data-entry-path]');
    return row?.dataset.entryFolder === 'true' ? (row.dataset.entryPath ?? null) : null;
  }

  onMount(() => {
    let stop: (() => void) | null = null;
    let disposed = false;
    void onFileDrag({
      hover: (x, y) => {
        dropActive = inside(x, y);
        dropTarget = dropActive ? folderAt(x, y) : null;
      },
      leave: () => {
        dropActive = false;
        dropTarget = null;
      },
      drop: ({ paths, x, y }) => {
        const wanted = inside(x, y);
        const target = wanted ? (folderAt(x, y) ?? model.path) : null;
        dropActive = false;
        dropTarget = null;
        const sessionId = pane.sessionId;
        if (!target || !sessionId || paths.length === 0) return;
        void transfers.upload(sessionId, target, paths, { onFileDone: scheduleRefresh });
      },
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      // Without the window's drag and drop the pane still works: it has Upload.
      .catch(() => undefined);
    return () => {
      disposed = true;
      stop?.();
      clearTimeout(refreshTimer);
    };
  });

  // --- Menus ------------------------------------------------------------------------------------

  let menu = $state<{ x: number; y: number; animate: boolean; entry: FileEntry | null } | null>(
    null,
  );

  const newFolderChord = $derived(isMac() ? '⌘⇧N' : 'Ctrl+Shift+N');

  const menuEntries = $derived.by((): MenuEntry[] => {
    const entry = menu?.entry ?? null;
    if (!entry) {
      return [
        { id: 'upload', label: 'Upload files…' },
        { id: 'new-folder', label: 'New folder', hint: newFolderChord },
        { id: 'refresh', label: 'Refresh', hint: 'F5' },
        { id: 'copy-path', label: 'Copy folder path', separatorBefore: true },
      ];
    }
    return [
      {
        id: 'download',
        label: 'Download…',
        disabled: !canDownload(entry),
        reason: whyNotDownload(entry),
      },
      { id: 'rename', label: 'Rename', hint: 'F2', separatorBefore: true },
      { id: 'copy-path', label: 'Copy path' },
      { id: 'delete', label: 'Delete', hint: 'Del', danger: true, separatorBefore: true },
    ];
  });

  function openMenu(event: MouseEvent, entry: FileEntry | null): void {
    event.preventDefault();
    if (entry) model.select(entry.path);
    menu = { x: event.clientX, y: event.clientY, animate: true, entry };
  }

  function openMenuFromKeyboard(): void {
    const entry = model.selectedEntry;
    const anchor = entry
      ? root?.querySelector<HTMLElement>(`[id="${rowId(selectedIndex)}"]`)
      : grid;
    const box = (anchor ?? root)?.getBoundingClientRect();
    menu = {
      x: (box?.left ?? 0) + 40,
      y: (box?.top ?? 0) + (entry ? (box?.height ?? 0) : 24),
      animate: false,
      entry,
    };
  }

  async function copyPathOf(entry: FileEntry | null): Promise<void> {
    const path = entry?.path ?? model.path;
    if (await copyText(path)) notify({ key: 'files.path-copied', values: { place: path } });
    else notify({ key: 'clipboard.copy-failed' });
  }

  function choose(id: string): void {
    const entry = menu?.entry ?? null;
    menu = null;
    switch (id) {
      case 'upload':
        void chooseUploads();
        break;
      case 'new-folder':
        startCreate();
        break;
      case 'refresh':
        void model.refresh();
        break;
      case 'copy-path':
        void copyPathOf(entry);
        break;
      case 'download':
        download(entry);
        break;
      case 'rename':
        startRename(entry);
        break;
      case 'delete':
        void askDelete(entry);
        break;
    }
  }

  // --- Keyboard ------------------------------------------------------------------------------------

  let typed = '';
  let typedTimer: ReturnType<typeof setTimeout> | undefined;

  /** Letters typed in a row jump to the first name that starts with them. */
  function typeahead(key: string): void {
    typed += key.toLowerCase();
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => (typed = ''), 700);
    const start = typed.length === 1 ? Math.max(0, selectedIndex + 1) : Math.max(0, selectedIndex);
    const ordered = [...model.entries.slice(start), ...model.entries.slice(0, start)];
    const found = ordered.find((entry) => entry.name.toLowerCase().startsWith(typed));
    if (found) model.select(found.path);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (renaming !== null || creating || editingPath) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;

    // Ctrl+Shift+N is "Add host" everywhere else; in the list it makes a folder.
    if (mod && event.shiftKey && key.toLowerCase() === 'n') {
      event.preventDefault();
      event.stopPropagation();
      startCreate();
      return;
    }
    if (mod && !event.shiftKey && key.toLowerCase() === 'l') {
      event.preventDefault();
      event.stopPropagation();
      void editPath();
      return;
    }
    if (mod || (event.altKey && key !== 'ArrowUp')) return;

    switch (key) {
      case 'ArrowDown':
        event.preventDefault();
        model.move(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        if (event.altKey) void goUp();
        else model.move(-1);
        return;
      case 'PageDown':
        event.preventDefault();
        model.move(10);
        return;
      case 'PageUp':
        event.preventDefault();
        model.move(-10);
        return;
      case 'Home':
        event.preventDefault();
        model.select(model.entries[0]?.path ?? null);
        return;
      case 'End':
        event.preventDefault();
        model.select(model.entries.at(-1)?.path ?? null);
        return;
      case 'Enter': {
        const entry = model.selectedEntry;
        if (!entry) return;
        event.preventDefault();
        void activate(entry);
        return;
      }
      case 'Backspace':
        event.preventDefault();
        void goUp();
        return;
      case 'F2':
        event.preventDefault();
        startRename();
        return;
      case 'Delete':
        event.preventDefault();
        void askDelete();
        return;
      case 'F5':
        event.preventDefault();
        event.stopPropagation();
        void model.refresh();
        return;
      case 'ContextMenu':
        event.preventDefault();
        openMenuFromKeyboard();
        return;
      case 'F10':
        if (event.shiftKey) {
          event.preventDefault();
          openMenuFromKeyboard();
        }
        return;
    }
    if (key.length === 1 && key !== ' ') typeahead(key);
  }

  function onEditKey(event: KeyboardEvent, commit: () => void): void {
    // These keys belong to the field: nothing reaches the shortcuts of the app.
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditing();
    }
  }

  // --- What each failure says ---------------------------------------------------------------------

  interface Words {
    title: string;
    body: string;
    /** Whether going back to the last folder that opened makes sense. */
    back: boolean;
  }

  const words = $derived.by((): Words => {
    const failure = model.failure;
    const where = model.path || 'this folder';
    switch (failure?.code) {
      case 'permission_denied':
        return {
          title: 'No access to this folder',
          body: `Your account on this server is not allowed to read ${where}.`,
          back: true,
        };
      case 'not_found':
        return {
          title: 'This folder is not there',
          body: `${where} does not exist (any more) on the server.`,
          back: true,
        };
      case 'connection_lost':
        return {
          title: 'Connection lost',
          body: 'The session lost its connection. The files come back when it reconnects.',
          back: false,
        };
      case 'unavailable':
        return {
          title: 'This server does not offer SFTP',
          body: 'The server refused the file transfer service, so only the terminal works here.',
          back: false,
        };
      default:
        return {
          title: 'Could not read the folder',
          body: failure?.message ?? 'The server did not answer.',
          back: model.lastGood !== '' && model.lastGood !== model.path,
        };
    }
  });

  const offlineWords = $derived.by(() => {
    const state = pane.status.state;
    if (state === 'connecting' || state === 'authenticating') {
      return { title: 'Connecting…', body: 'The files open when the session is connected.' };
    }
    if (state === 'reconnecting') {
      return { title: 'Reconnecting…', body: 'The files come back when the session does.' };
    }
    return {
      title: 'Not connected',
      body: 'Reconnect the session to see its files. The terminal has the button.',
    };
  });
</script>

<div class="files" class:dropping={dropActive} bind:this={root} data-files-pane={pane.id}>
  <div class="toolbar" role="toolbar" aria-label="Files">
    <button
      type="button"
      class="tool terminal sx-press"
      aria-label="Show the terminal"
      title="Back to the terminal"
      onclick={showTerminal}
    >
      <Icon name="terminal" size={15} />
      <span class="label">Terminal</span>
    </button>

    <div class="path" class:editing={editingPath}>
      {#if editingPath}
        <input
          class="path-field"
          type="text"
          spellcheck="false"
          autocomplete="off"
          aria-label="Path"
          bind:this={pathField}
          bind:value={pathText}
          onkeydown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              void finishPath(true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              void finishPath(false);
            }
          }}
          onblur={() => void finishPath(false)}
        />
      {:else}
        <nav class="crumbs" aria-label="Path" bind:this={crumbs}>
          <ol>
            {#each trail as crumb, index (crumb.path)}
              <li>
                <button
                  type="button"
                  class="crumb"
                  aria-current={index === trail.length - 1 ? 'page' : undefined}
                  disabled={screen === 'offline'}
                  onclick={() => void model.open(crumb.path)}
                >
                  {crumb.label}
                </button>
              </li>
            {/each}
          </ol>
        </nav>
        <button
          type="button"
          class="edit-path sx-press"
          aria-label="Type a path"
          title={`Type a path (${isMac() ? '⌘L' : 'Ctrl+L'})`}
          disabled={screen === 'offline'}
          onclick={() => void editPath()}
        >
          <Icon name="edit" size={13} />
        </button>
      {/if}
    </div>

    <button
      type="button"
      class="tool icon sx-press"
      aria-label="Parent folder"
      title="Parent folder (Backspace)"
      disabled={screen === 'offline' || model.path === '' || model.path === '/'}
      onclick={() => void goUp()}
    >
      <Icon name="arrow-up" size={15} />
    </button>
    <button
      type="button"
      class="tool sx-press"
      aria-label="Upload files"
      title="Upload files to this folder"
      disabled={screen !== 'list' && screen !== 'empty'}
      onclick={() => void chooseUploads()}
    >
      <Icon name="upload" size={15} />
      <span class="label">Upload</span>
    </button>
    <button
      type="button"
      class="tool sx-press"
      aria-label="New folder"
      title={`New folder (${newFolderChord})`}
      disabled={screen === 'offline' || screen === 'loading' || screen === 'error'}
      onclick={startCreate}
    >
      <Icon name="folder-plus" size={15} />
      <span class="label">New folder</span>
    </button>
    <button
      type="button"
      class="tool icon sx-press"
      aria-label="Download the selected file"
      title="Download the selected file"
      disabled={!model.selectedEntry || !canDownload(model.selectedEntry)}
      onclick={() => download()}
    >
      <Icon name="import" size={15} />
    </button>
    <button
      type="button"
      class="tool icon sx-press"
      class:spinning={model.refreshing || screen === 'loading'}
      aria-label="Refresh"
      title="Refresh (F5)"
      disabled={screen === 'offline'}
      onclick={() => void model.refresh()}
    >
      <Icon name="refresh" size={15} />
    </button>
  </div>

  <div class="stage">
    {#if screen === 'list' || screen === 'empty'}
      <div class="scroller">
        <div
          class="grid"
          class:has-selection={selectedIndex >= 0}
          role="grid"
          tabindex="0"
          aria-label={`Files in ${model.path}`}
          aria-activedescendant={activeDescendant}
          aria-rowcount={model.entries.length + 1}
          bind:this={grid}
          onkeydown={onKeydown}
          oncontextmenu={(event) => {
            if (event.target === event.currentTarget) openMenu(event, null);
          }}
        >
          <div class="columns" role="row" aria-rowindex="1">
            <span class="col-name" role="columnheader">
              Name
              {#if screen === 'list'}<span class="count">{summary}</span>{/if}
            </span>
            <span class="col-size" role="columnheader">Size</span>
            <span class="col-time" role="columnheader">Modified</span>
          </div>

          {#if creating}
            <div class="row editing" role="row">
              <div class="cell name" role="gridcell">
                <span class="glyph folder"><Icon name="folder" size={16} /></span>
                <input
                  class="inline"
                  type="text"
                  spellcheck="false"
                  autocomplete="off"
                  aria-label="Name of the new folder"
                  aria-invalid={createError ? 'true' : undefined}
                  aria-describedby={createError ? `${uid}-create-error` : undefined}
                  bind:value={createValue}
                  use:edit={{ whole: true }}
                  onkeydown={(event) => onEditKey(event, () => void commitCreate())}
                  onblur={() => {
                    if (!busy) cancelEditing();
                  }}
                />
                {#if createError}
                  <span class="field-error" id="{uid}-create-error" role="alert">
                    {createError}
                  </span>
                {/if}
              </div>
            </div>
          {/if}

          {#each model.entries as entry, index (entry.path)}
            {@const folder = isFolder(entry)}
            <!-- The keys belong to the grid (it has the focus and the active descendant);
               the pointer reaches the rows themselves. -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              class="row"
              class:selected={entry.path === model.selected}
              class:target={dropTarget === entry.path}
              role="row"
              id={rowId(index)}
              aria-selected={entry.path === model.selected}
              aria-label={renaming === entry.path ? undefined : rowLabel(entry)}
              data-entry-path={entry.path}
              data-entry-folder={folder}
              title={renaming === entry.path ? undefined : rowTitle(entry)}
              tabindex="-1"
              onclick={() => model.select(entry.path)}
              ondblclick={() => void activate(entry)}
              oncontextmenu={(event) => {
                event.stopPropagation();
                openMenu(event, entry);
              }}
            >
              <div class="cell name" role="gridcell">
                <span class="glyph" class:folder aria-hidden="true">
                  <Icon
                    name={folder ? 'folder' : entry.kind === 'symlink' ? 'link' : 'file'}
                    size={16}
                  />
                </span>
                {#if renaming === entry.path}
                  <input
                    class="inline"
                    type="text"
                    spellcheck="false"
                    autocomplete="off"
                    aria-label={`New name for ${entry.name}`}
                    aria-invalid={renameError ? 'true' : undefined}
                    aria-describedby={renameError ? `${uid}-rename-error` : undefined}
                    bind:value={renameValue}
                    use:edit={{ whole: folder }}
                    onkeydown={(event) => onEditKey(event, () => void commitRename())}
                    onblur={() => {
                      if (!busy) cancelEditing();
                    }}
                  />
                  {#if renameError}
                    <span class="field-error" id="{uid}-rename-error" role="alert">
                      {renameError}
                    </span>
                  {/if}
                {:else}
                  <span class="name-text">{entry.name}</span>
                  {#if entry.kind === 'symlink'}
                    <span class="link-target" class:broken={entry.link_kind === undefined}>
                      {entry.link_kind === undefined
                        ? 'broken link'
                        : `→ ${entry.link_target ?? ''}`}
                    </span>
                  {/if}
                {/if}
              </div>
              <div class="cell size" role="gridcell">{sizeOf(entry)}</div>
              <div class="cell time" role="gridcell">{formatModified(entry.modified)}</div>
            </div>
          {/each}
        </div>

        <!-- Outside the grid: a grid holds rows, and nothing else. -->
        {#if screen === 'empty' && !creating}
          <div class="blank" role="status">
            <span class="blank-icon" aria-hidden="true"><Icon name="folder" size={20} /></span>
            <p class="blank-title">This folder is empty</p>
            <p class="blank-body">Drop files here, or use Upload.</p>
          </div>
        {/if}

        {#if model.truncated}
          <div class="more" role="status">
            Showing the first {model.entries.length.toLocaleString('en-US')} of
            {model.total.toLocaleString('en-US')} entries in this folder.
          </div>
        {/if}
      </div>
    {:else if screen === 'loading'}
      <div class="loading" role="status" aria-live="polite">
        <span class="sr-only">Loading {model.path || 'the home folder'}…</span>
        {#each [62, 44, 71, 38, 55, 48] as width, index (index)}
          <div class="skeleton" aria-hidden="true">
            <span class="skel-glyph"></span>
            <span class="skel-name" style:width="{width}%"></span>
          </div>
        {/each}
      </div>
    {:else}
      {@const text = screen === 'offline' ? offlineWords : words}
      <div class="state" role={screen === 'error' ? 'alert' : 'status'}>
        <span class="state-icon" class:bad={screen === 'error'} aria-hidden="true">
          <Icon name={screen === 'offline' ? 'refresh' : 'alert-circle'} size={20} />
        </span>
        <p class="state-title">{text.title}</p>
        <p class="state-body">{text.body}</p>
        {#if screen === 'error'}
          <div class="state-actions">
            {#if words.back}
              <button
                type="button"
                class="ghost sx-press"
                onclick={() => void model.open(model.lastGood || parentPath(model.path))}
              >
                {model.lastGood ? 'Back to the last folder' : 'Go to the parent folder'}
              </button>
            {/if}
            {#if model.failure?.code !== 'unavailable'}
              <button
                type="button"
                class="primary sx-press"
                onclick={() => void model.open(model.path)}
              >
                Try again
              </button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    {#if dropActive}
      <div class="drop" aria-hidden="true">
        <span class="drop-icon"><Icon name="upload" size={20} /></span>
        <span class="drop-text">
          Drop to upload to
          <span class="drop-place">{dropTarget ? baseName(dropTarget) : model.path}</span>
        </span>
      </div>
    {/if}
  </div>

  <span class="sr-only" role="status">
    {#if screen === 'list'}{model.entries.length} items in {model.path}{/if}
  </span>
</div>

<PopMenu
  open={menu !== null}
  x={menu?.x ?? 0}
  y={menu?.y ?? 0}
  animate={menu?.animate ?? true}
  label="Files"
  items={menuEntries}
  onchoose={choose}
  onclose={() => (menu = null)}
/>

<style>
  .files {
    container: files / inline-size;
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--termru-terminal, var(--termru-base));
    color: var(--termru-text);
    font-size: var(--termru-text-body-size);
    line-height: var(--termru-text-body-lh);
  }

  /* --- Toolbar -------------------------------------------------------------- */

  .toolbar {
    display: flex;
    align-items: center;
    gap: var(--termru-space-4);
    flex: none;
    min-height: 44px;
    padding: 0 var(--termru-space-12) 0 var(--termru-space-12);
  }

  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-6);
    flex: none;
    min-height: 0;
    height: var(--termru-control-h);
    padding: 0 var(--termru-space-10);
    border-radius: var(--termru-radius-input);
    background: transparent;
    color: var(--termru-text-2);
    font-size: var(--termru-text-secondary-size);
  }

  .tool.icon {
    width: var(--termru-control-h);
    padding: 0;
  }

  .tool.terminal {
    margin-right: var(--termru-space-6);
    color: var(--termru-text);
    background: var(--termru-raised);
  }

  .tool :global(svg) {
    flex: none;
  }

  @media (hover: hover) and (pointer: fine) {
    button.tool:hover:not(:disabled) {
      background: var(--termru-raised);
      color: var(--termru-text);
    }

    button.tool.terminal:hover:not(:disabled) {
      background: var(--termru-raised-2);
    }
  }

  .tool.spinning :global(svg) {
    animation: turn 0.9s linear infinite;
  }

  @keyframes turn {
    to {
      transform: rotate(360deg);
    }
  }

  /* --- The path --------------------------------------------------------------- */

  .path {
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    min-width: 0;
    height: var(--termru-control-h);
    margin-right: var(--termru-space-6);
    padding: 0 var(--termru-space-4) 0 var(--termru-space-8);
    border-radius: var(--termru-radius-input);
    background: var(--termru-base);
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-mono-size);
  }

  .path.editing {
    padding: 0;
    background: none;
  }

  .crumbs {
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    /* A long path fades out at its start, where it was cut. */
    mask-image: linear-gradient(to right, transparent 0, #000 16px);
  }

  .crumbs::-webkit-scrollbar {
    display: none;
  }

  .crumbs ol {
    display: flex;
    align-items: center;
    margin: 0;
    padding: 0;
    list-style: none;
    white-space: nowrap;
  }

  .crumbs li {
    display: flex;
    align-items: center;
  }

  .crumbs li + li::before {
    content: '/';
    padding: 0 1px;
    color: var(--termru-text-3);
  }

  /* `/` is the first crumb: no separator before the second. */
  .crumbs li:first-child + li::before {
    content: '';
    padding: 0;
  }

  .crumb {
    min-height: 0;
    height: 22px;
    padding: 0 var(--termru-space-4);
    border-radius: var(--termru-radius-sm);
    background: none;
    color: var(--termru-text-2);
    font: inherit;
  }

  .crumb[aria-current='page'] {
    color: var(--termru-text);
  }

  .crumb:disabled {
    cursor: default;
  }

  @media (hover: hover) and (pointer: fine) {
    button.crumb:hover:not(:disabled) {
      background: var(--termru-raised);
      color: var(--termru-text);
    }
  }

  .edit-path {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 24px;
    min-height: 0;
    height: 24px;
    padding: 0;
    background: none;
    color: var(--termru-text-3);
  }

  @media (hover: hover) and (pointer: fine) {
    button.edit-path:hover:not(:disabled) {
      background: var(--termru-raised);
      color: var(--termru-text);
    }
  }

  .path-field {
    width: 100%;
    min-height: var(--termru-control-h);
    height: var(--termru-control-h);
    padding: 0 var(--termru-space-8);
    border: var(--termru-border-w) solid var(--termru-accent);
    background: var(--termru-base);
    color: var(--termru-text);
    font: inherit;
  }

  /* --- Columns and rows --------------------------------------------------------- */

  .columns,
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 88px 128px;
    align-items: center;
    column-gap: var(--termru-space-12);
    padding: 0 var(--termru-space-16);
  }

  .columns {
    position: sticky;
    top: 0;
    z-index: 2;
    flex: none;
    height: 28px;
    background: var(--termru-terminal, var(--termru-base));
    color: var(--termru-text-3);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
    font-weight: var(--termru-text-meta-weight);
  }

  .columns .count {
    margin-left: var(--termru-space-8);
    font-family: var(--termru-font-mono);
    font-weight: 400;
  }

  .col-size,
  .col-time {
    text-align: right;
  }

  .stage {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .scroller {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--termru-space-4) var(--termru-space-8) var(--termru-space-12);
  }

  .grid {
    outline: none;
  }

  /* The ring is inside the list: the pane clips what leaves it. */
  .grid:focus-visible {
    outline: var(--termru-focus-w) solid var(--termru-accent-text);
    outline-offset: 2px;
    border-radius: var(--termru-radius-row);
  }

  /* With a row selected, the row carries the focus: a line in the accent
     around it, instead of a box around the whole list. */
  .grid.has-selection:focus-visible {
    outline: none;
  }

  .grid.has-selection:focus-visible .row.selected {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 60%, transparent);
  }

  .row {
    position: relative;
    height: 32px;
    border-radius: var(--termru-radius-sm);
    /* Rows far outside the view are not laid out. */
    content-visibility: auto;
    contain-intrinsic-size: auto 32px;
  }

  @media (hover: hover) and (pointer: fine) {
    .row:hover:not(.selected):not(.editing) {
      background: color-mix(in srgb, var(--termru-text) 5%, transparent);
    }
  }

  .row.selected {
    background: var(--termru-raised);
  }

  .grid:focus-within .row.selected {
    background: var(--termru-accent-soft);
  }

  .row.target {
    background: var(--termru-accent-soft);
    box-shadow: inset 0 0 0 1px var(--termru-accent);
  }

  .cell {
    min-width: 0;
  }

  .cell.name {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--termru-space-10);
  }

  .glyph {
    display: inline-flex;
    flex: none;
    color: var(--termru-text-3);
  }

  .glyph.folder {
    color: var(--termru-accent-text);
  }

  .name-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link-target {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-mono-size);
    color: var(--termru-text-3);
  }

  .link-target.broken {
    color: var(--termru-warn-text);
  }

  .cell.size,
  .cell.time {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-mono-size);
    font-variant-numeric: tabular-nums;
    color: var(--termru-text-2);
  }

  .cell.time {
    color: var(--termru-text-3);
  }

  /* --- Inline fields --------------------------------------------------------------- */

  .inline {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 26px;
    height: 26px;
    padding: 0 var(--termru-space-8);
    border: var(--termru-border-w) solid var(--termru-accent);
    border-radius: var(--termru-radius-input);
    background: var(--termru-base);
    color: var(--termru-text);
    font: inherit;
  }

  .inline[aria-invalid='true'] {
    border-color: var(--termru-err);
  }

  .field-error {
    position: absolute;
    left: 26px;
    top: 100%;
    z-index: 3;
    margin-top: 2px;
    padding: 3px var(--termru-space-8);
    border-radius: var(--termru-radius);
    background: var(--termru-raised-2);
    box-shadow: var(--termru-shadow-float);
    color: var(--termru-err-text);
    font-size: var(--termru-text-secondary-size);
    line-height: var(--termru-text-secondary-lh);
    white-space: nowrap;
  }

  /* --- States ------------------------------------------------------------------------- */

  .blank,
  .state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-6);
    padding: var(--termru-space-40) var(--termru-space-24);
    text-align: center;
  }

  .state {
    flex: 1 1 auto;
  }

  .blank-icon,
  .state-icon {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-bottom: var(--termru-space-6);
    border-radius: 50%;
    background: var(--termru-raised);
    color: var(--termru-text-2);
  }

  .state-icon.bad {
    background: var(--termru-err-soft);
    color: var(--termru-err-text);
  }

  .blank p,
  .state p {
    margin: 0;
  }

  .blank-title,
  .state-title {
    font-size: var(--termru-text-title-size);
    line-height: var(--termru-text-title-lh);
    font-weight: var(--termru-text-title-weight);
  }

  .blank-body,
  .state-body {
    max-width: 34ch;
    color: var(--termru-text-2);
    font-size: var(--termru-text-secondary-size);
    line-height: var(--termru-text-secondary-lh);
    overflow-wrap: anywhere;
  }

  .state-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--termru-space-8);
    margin-top: var(--termru-space-12);
  }

  .more {
    padding: var(--termru-space-12) var(--termru-space-16);
    color: var(--termru-text-3);
    font-size: var(--termru-text-secondary-size);
  }

  /* Loading: the shape of the list, still. It shows only when the folder takes
     longer than a blink to answer. */
  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-4);
    padding: 0 var(--termru-space-16);
    animation: appear 120ms ease-out 160ms backwards;
  }

  .skeleton {
    display: flex;
    align-items: center;
    gap: var(--termru-space-10);
    height: 32px;
  }

  .skel-glyph,
  .skel-name {
    border-radius: var(--termru-radius-sm);
    background: var(--termru-raised);
  }

  .skel-glyph {
    width: 16px;
    height: 16px;
  }

  .skel-name {
    height: 10px;
  }

  @keyframes appear {
    from {
      opacity: 0;
    }
  }

  /* --- Drop ----------------------------------------------------------------------------- */

  .drop {
    position: absolute;
    inset: var(--termru-space-8);
    z-index: 4;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-8);
    border-radius: var(--termru-radius);
    border: 1.5px dashed var(--termru-accent);
    background: color-mix(
      in srgb,
      var(--termru-terminal, var(--termru-base)) 82%,
      var(--termru-accent) 10%
    );
    color: var(--termru-accent-text);
    pointer-events: none;
  }

  .drop-text {
    font-size: var(--termru-text-body-size);
    font-weight: var(--termru-text-control-weight);
  }

  .drop-place {
    font-family: var(--termru-font-mono);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* --- Room ------------------------------------------------------------------------------- */

  @container files (max-width: 640px) {
    .tool .label {
      display: none;
    }

    .tool {
      width: var(--termru-control-h);
      padding: 0;
    }

    .columns,
    .row {
      grid-template-columns: minmax(0, 1fr) 76px 108px;
    }
  }

  @container files (max-width: 480px) {
    .col-time,
    .cell.time {
      display: none;
    }

    .columns,
    .row {
      grid-template-columns: minmax(0, 1fr) 76px;
    }

    .link-target {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tool.spinning :global(svg) {
      animation-duration: 3s;
    }

    .loading {
      animation: none;
    }
  }
</style>
