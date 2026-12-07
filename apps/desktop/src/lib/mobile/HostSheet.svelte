<script lang="ts">
  import { api } from '../ipc';
  import BottomSheet from '../components/BottomSheet.svelte';
  import { folderPath } from '../folders';
  import { notify } from '../notify.svelte';
  import { overlaysSettled } from '../overlay-history';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import type { Host } from '../types';
  import HostAvatar from './HostAvatar.svelte';
  import { hostTarget } from './hosts-view';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * What a host can do, as a bottom sheet (long-press or the ⋮ of a row):
   * Connect, Files and Edit as large tiles, then the favorite, Duplicate,
   * Move to folder and Delete (which asks first). Everything goes through the
   * store actions the desktop uses; the sheet only decides what to show.
   *
   * The navigation an action causes waits until the sheet has left the
   * history (`overlaysSettled`), so closing it cannot undo the navigation.
   */
  let {
    host,
    live,
    onclose,
    onconnect,
    onopen,
    onfiles,
    onedit,
  }: {
    /** The host the sheet is about; null while it is closed. */
    host: Host | null;
    /** Whether the host has a connected session. */
    live: boolean;
    onclose: () => void;
    onconnect: (host: Host) => void;
    /** Jumps to the running session (only offered when `live`). */
    onopen: (host: Host) => void;
    onfiles: (host: Host) => void;
    onedit: (host: Host) => void;
  } = $props();

  type View = 'actions' | 'folders' | 'delete';
  let view = $state<View>('actions');
  let busy = $state(false);
  let error = $state('');

  // What the sheet shows while it leaves, after `host` is gone.
  let last = $state.raw<Host | null>(null);
  $effect(() => {
    if (host) {
      last = host;
      view = 'actions';
      error = '';
      busy = false;
    }
  });
  const shown = $derived(host ?? last);
  // The store's copy: a favorite toggled meanwhile shows at once.
  const current = $derived(
    shown ? (hosts.hosts.find((entry) => entry.id === shown.id) ?? shown) : null,
  );
  const folder = $derived(
    current?.group_id ? folderPath(hosts.groups, current.group_id) || 'No folder' : 'No folder',
  );

  /** Closes the sheet, then runs what the user chose. */
  async function then(action: () => void | Promise<void>): Promise<void> {
    onclose();
    await overlaysSettled();
    await action();
  }

  async function toggleFavorite(): Promise<void> {
    if (!current) return;
    const target = current;
    await then(() => hosts.toggleFavorite(target));
  }

  async function duplicate(): Promise<void> {
    if (!current) return;
    const source = current;
    const now = new Date().toISOString();
    const copy: Host = {
      ...source,
      id: crypto.randomUUID(),
      name: `${source.name} (copy)`,
      favorite: false,
      created_at: now,
      updated_at: now,
    };
    await then(async () => {
      const saved = await hosts.save(copy);
      if (saved) {
        notify({ key: 'host.saved', entityId: saved.id, values: { name: saved.name } });
      } else {
        notify({
          key: 'host.move-failed',
          values: { name: source.name, detail: hosts.saveError ?? 'The store refused.' },
        });
      }
    });
  }

  async function move(groupId: string | null): Promise<void> {
    if (!current) return;
    const target = current;
    if ((target.group_id ?? null) === groupId) {
      view = 'actions';
      return;
    }
    const moved = await hosts.moveHost(target, groupId);
    if (!moved) {
      error = hosts.saveError ?? 'The store refused.';
      return;
    }
    notify({
      key: 'host.moved',
      entityId: target.id,
      values: {
        name: target.name,
        place: groupId ? folderPath(hosts.groups, groupId) : 'Unfiled',
      },
    });
    onclose();
  }

  async function remove(): Promise<void> {
    if (!current || busy) return;
    const target = current;
    busy = true;
    error = '';
    try {
      await api.secretDelete(target.id, 'password');
      if (await hosts.remove(target.id)) {
        notify({ key: 'host.deleted', entityId: target.id, values: { name: target.name } });
        onclose();
      }
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<BottomSheet
  open={host !== null}
  {onclose}
  title={view === 'folders'
    ? 'Move to folder'
    : view === 'delete'
      ? `Delete ${current?.name ?? 'host'}?`
      : (current?.name ?? 'Host')}
  description={view === 'delete'
    ? 'This removes the host and its saved password from this device. Sessions that are open keep running.'
    : view === 'actions' && current
      ? hostTarget(current)
      : undefined}
  monoDescription={view === 'actions'}
  role={view === 'delete' ? 'alertdialog' : 'dialog'}
  tone={view === 'delete' ? 'danger' : 'default'}
  actions={view === 'delete' ? deleteActions : undefined}
>
  {#snippet lead()}
    {#if view === 'folders'}
      <button type="button" class="back" aria-label="Back" onclick={() => (view = 'actions')}>
        <MobileIcon name="arrow-l" />
      </button>
    {:else if current && view === 'actions'}
      <HostAvatar name={current.name} />
    {/if}
  {/snippet}
  {#snippet trailing()}
    {#if live && view === 'actions'}<span class="live" role="img" aria-label="Connected"
      ></span>{/if}
  {/snippet}

  {#if current && view === 'actions'}
    <div class="tiles">
      <button
        type="button"
        class="tile primary"
        data-autofocus
        onclick={() => void then(() => onconnect(current))}
      >
        <MobileIcon name="bolt" />Connect
      </button>
      <button type="button" class="tile" onclick={() => void then(() => onfiles(current))}>
        <MobileIcon name="folder" />Files
      </button>
      <button type="button" class="tile" onclick={() => void then(() => onedit(current))}>
        <MobileIcon name="pencil" />Edit
      </button>
    </div>
    <ul class="rows">
      {#if live}
        <li>
          <button type="button" class="row" onclick={() => void then(() => onopen(current))}>
            <MobileIcon name="term" /><span>Open running session</span>
          </button>
        </li>
      {/if}
      <li>
        <button type="button" class="row" onclick={() => void toggleFavorite()}>
          <span class="lead" class:fav={current.favorite}>
            <MobileIcon name="star" filled={current.favorite} />
          </span>
          <span>{current.favorite ? 'Remove from favorites' : 'Add to favorites'}</span>
        </button>
      </li>
      <li>
        <button type="button" class="row" onclick={() => void duplicate()}>
          <MobileIcon name="copy" /><span>Duplicate</span>
        </button>
      </li>
      <li>
        <button type="button" class="row" onclick={() => (view = 'folders')}>
          <MobileIcon name="folder-move" /><span>Move to folder</span>
          <span class="value">{folder}<MobileIcon name="chev-r" size={20} /></span>
        </button>
      </li>
      <li>
        <button type="button" class="row danger" onclick={() => (view = 'delete')}>
          <MobileIcon name="trash" /><span>Delete host</span>
        </button>
      </li>
    </ul>
  {:else if current && view === 'folders'}
    <ul class="rows" aria-label="Folders">
      {#each [{ id: null as string | null, label: 'No folder' }, ...hosts.folderOptions] as option (option.id ?? 'none')}
        <li>
          <button
            type="button"
            class="row"
            aria-pressed={(current.group_id ?? null) === option.id}
            onclick={() => void move(option.id)}
          >
            <MobileIcon name={option.id ? 'folder' : 'x'} /><span>{option.label}</span>
            {#if (current.group_id ?? null) === option.id}
              <span class="value accent"><MobileIcon name="check" size={20} /></span>
            {/if}
          </button>
        </li>
      {/each}
    </ul>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {:else if view === 'delete'}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {/if}
</BottomSheet>

{#snippet deleteActions()}
  <button type="button" class="primary" data-autofocus onclick={() => onclose()}>Cancel</button>
  <button type="button" class="danger-outline" disabled={busy} onclick={() => void remove()}>
    Delete host
  </button>
{/snippet}

<style>
  .tiles {
    display: flex;
    gap: var(--termru-space-12);
  }

  .tile {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-4);
    min-height: 72px;
    padding: 0;
    border-radius: 20px;
    background: var(--termru-raised-2);
    color: var(--termru-text);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }

  .tile.primary {
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .rows {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .rows li + li {
    position: relative;
  }

  .rows li + li::before {
    content: '';
    position: absolute;
    top: 0;
    left: 48px;
    right: var(--termru-space-8);
    height: 1px;
    background: var(--termru-line);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--termru-space-16);
    width: 100%;
    min-height: 56px;
    padding: 0 var(--termru-space-8);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-text);
    font-size: 17px;
    line-height: 24px;
    font-weight: 400;
    text-align: left;
  }

  .row > :global(.mobile-icon),
  .lead {
    display: flex;
    color: var(--termru-text-2);
  }

  .lead.fav {
    color: var(--termru-accent-text);
  }

  .row.danger,
  .row.danger > :global(.mobile-icon) {
    color: var(--termru-err-text);
  }

  .value {
    display: flex;
    align-items: center;
    gap: var(--termru-space-4);
    margin-left: auto;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .value.accent {
    color: var(--termru-accent-text);
  }

  .live {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px var(--termru-live-soft);
  }

  .back {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    height: 48px;
    margin: -8px 0 -8px -8px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text);
  }

  .error {
    margin: 0;
    color: var(--termru-err-text);
    font-size: 13px;
    line-height: 16px;
  }
</style>
