<script lang="ts">
  import SessionDialog from '../components/SessionDialog.svelte';
  import { deleteImpact, deleteSentence, parentOptions } from '../folders';
  import { api } from '../ipc';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import type { Group, Tag } from '../types';
  import { route } from '../stores/route.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import MobileImport from './MobileImport.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';

  type Item = { type: 'folder'; record: Group | null } | { type: 'tag'; record: Tag | null };
  let item = $state<Item | null>(null);
  let deleting = $state(false);
  let name = $state('');
  let parent = $state('');
  let busy = $state(false);
  let error = $state('');

  const hostCount = (groupId: string): number =>
    hosts.hosts.filter((host) => host.group_id === groupId).length;
  const plural = (count: number, noun: string): string =>
    `${count} ${noun}${count === 1 ? '' : 's'}`;

  function edit(next: Item, remove = false): void {
    item = next;
    name = next.record?.name ?? '';
    parent = next.type === 'folder' ? (next.record?.parent_id ?? '') : '';
    deleting = remove;
    error = '';
  }

  function close(): void {
    if (!busy) item = null;
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!item || busy) return;
    busy = true;
    error = '';
    const target = item;
    const now = new Date().toISOString();
    const label = name.trim();
    try {
      if (deleting && target.record) {
        if (target.type === 'folder') await hosts.removeGroup(target.record.id);
        else {
          await api.tagDelete(target.record.id);
          await hosts.load();
        }
      } else if (!label) {
        error = 'Enter a name.';
        return;
      } else if (target.type === 'folder') {
        await hosts.saveGroup({
          ...(target.record ?? {
            id: crypto.randomUUID(),
            sort_order: 0,
            created_at: now,
            updated_at: now,
            deleted: false,
          }),
          name: label,
          parent_id: parent || null,
        });
      } else {
        await api.tagSave({
          ...(target.record ?? {
            id: crypto.randomUUID(),
            color: null,
            created_at: now,
            updated_at: now,
            deleted: false,
          }),
          name: label,
        });
        await hosts.load();
      }
      item = null;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  const description = $derived(
    !deleting || !item?.record
      ? undefined
      : item.type === 'folder'
        ? deleteSentence(item.record.name, deleteImpact(hosts.groups, hosts.hosts, item.record.id))
        : `Remove the tag “${item.record.name}” from the library and any hosts using it?`,
  );
</script>

<PageFrame title="Library" back={() => route.back('preferences')}>
  <section class="m-group" aria-labelledby="lib-folders">
    <h2 class="m-lbl" id="lib-folders">
      Folders <span class="count">{hosts.groups.length}</span>
    </h2>
    <div class="m-card">
      {#each hosts.folderOptions as folder (folder.id)}
        {@const record = hosts.groups.find((entry) => entry.id === folder.id)}
        {#if record}
          <div class="m-row">
            <span class="tile" aria-hidden="true"><MobileIcon name="folder" /></span>
            <span class="tx">
              <span class="t">{folder.label}</span>
              <span class="s">{plural(hostCount(record.id), 'host')}</span>
            </span>
            <button
              type="button"
              class="act"
              aria-label={`Edit folder ${record.name}`}
              onclick={() => edit({ type: 'folder', record })}
            >
              <MobileIcon name="pencil" />
            </button>
            <button
              type="button"
              class="act"
              aria-label={`Delete folder ${record.name}`}
              onclick={() => edit({ type: 'folder', record }, true)}
            >
              <MobileIcon name="trash" />
            </button>
          </div>
        {/if}
      {:else}
        <p class="empty">No folders yet.</p>
      {/each}
      <SettingsRow
        icon="folder-plus"
        title="New folder"
        tone="accent"
        onclick={() => edit({ type: 'folder', record: null })}
      />
    </div>
  </section>

  <section class="m-group" aria-labelledby="lib-tags">
    <h2 class="m-lbl" id="lib-tags">Tags <span class="count">{hosts.tags.length}</span></h2>
    <div class="m-card">
      {#each hosts.tags as record (record.id)}
        <div class="m-row compact">
          <span class="tx"><span class="t mono">{record.name}</span></span>
          <button
            type="button"
            class="act"
            aria-label={`Edit tag ${record.name}`}
            onclick={() => edit({ type: 'tag', record })}
          >
            <MobileIcon name="pencil" />
          </button>
          <button
            type="button"
            class="act"
            aria-label={`Delete tag ${record.name}`}
            onclick={() => edit({ type: 'tag', record }, true)}
          >
            <MobileIcon name="trash" />
          </button>
        </div>
      {:else}
        <p class="empty">No tags yet.</p>
      {/each}
      <SettingsRow
        icon="plus"
        title="New tag"
        tone="accent"
        onclick={() => edit({ type: 'tag', record: null })}
      />
    </div>
  </section>

  <section class="m-group" aria-labelledby="lib-import">
    <h2 class="m-lbl" id="lib-import">Import</h2>
    <div class="m-card import">
      <MobileImport />
    </div>
  </section>
</PageFrame>

<SessionDialog
  open={item !== null}
  title={`${deleting ? 'Remove' : item?.record ? 'Edit' : 'New'} ${item?.type ?? ''}`}
  {description}
  onclose={close}
  onsubmit={submit}
>
  {#if item && !deleting}
    <div class="mobile-fields">
      <label>Name <input bind:value={name} data-autofocus required maxlength="128" /></label>
      {#if item.type === 'folder'}
        <label
          >Parent folder
          <select bind:value={parent}>
            <option value="">Top level</option>
            {#each parentOptions(hosts.groups, hosts.hosts, item.record?.id ?? null) as option (option.id)}
              <option value={option.id} disabled={option.disabled}>{option.label}</option>
            {/each}
          </select>
        </label>
      {/if}
    </div>
  {/if}
  {#if error}<p role="alert" class="mobile-error">{error}</p>{/if}
  {#snippet actions()}
    <button type="button" disabled={busy} onclick={close}>Cancel</button>
    <button type="submit" disabled={busy} class:danger-outline={deleting}
      >{deleting ? 'Remove' : 'Save'}</button
    >
  {/snippet}
</SessionDialog>

<style>
  .act {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-2);
  }

  .empty {
    margin: 0;
    padding: var(--termru-space-16);
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .import {
    padding: var(--termru-space-8) var(--termru-space-12);
  }
</style>
