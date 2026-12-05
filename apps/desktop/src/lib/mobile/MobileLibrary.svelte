<script lang="ts">
  import SessionDialog from '../components/SessionDialog.svelte';
  import { deleteImpact, deleteSentence, parentOptions } from '../folders';
  import { api } from '../ipc';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import type { Group, Tag } from '../types';
  import MobileImport from './MobileImport.svelte';

  type Item = { type: 'folder'; record: Group | null } | { type: 'tag'; record: Tag | null };
  let item = $state<Item | null>(null);
  let deleting = $state(false);
  let name = $state('');
  let parent = $state('');
  let busy = $state(false);
  let error = $state('');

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

<section class="mobile-page" aria-label="Folders and tags">
  <div class="mobile-title">
    <h1>Folders</h1>
    <button
      type="button"
      class="mobile-primary"
      onclick={() => edit({ type: 'folder', record: null })}>New folder</button
    >
  </div>
  <ul class="mobile-list">
    {#each hosts.folderOptions as folder (folder.id)}
      {@const record = hosts.groups.find((entry) => entry.id === folder.id)}
      {#if record}
        <li>
          <span class="mobile-label">{folder.label}</span>
          <button
            type="button"
            aria-label={`Edit folder ${record.name}`}
            onclick={() => edit({ type: 'folder', record })}>Edit</button
          >
          <button
            type="button"
            aria-label={`Delete folder ${record.name}`}
            onclick={() => edit({ type: 'folder', record }, true)}>Remove</button
          >
        </li>
      {/if}
    {:else}
      <li class="mobile-detail">No folders yet.</li>
    {/each}
  </ul>
  <div class="mobile-title mobile-section-title">
    <h2>Tags</h2>
    <button type="button" onclick={() => edit({ type: 'tag', record: null })}>New tag</button>
  </div>
  <ul class="mobile-list">
    {#each hosts.tags as record (record.id)}
      <li>
        <span class="mobile-label">{record.name}</span>
        <button
          type="button"
          aria-label={`Edit tag ${record.name}`}
          onclick={() => edit({ type: 'tag', record })}>Edit</button
        >
        <button
          type="button"
          aria-label={`Delete tag ${record.name}`}
          onclick={() => edit({ type: 'tag', record }, true)}>Remove</button
        >
      </li>
    {:else}
      <li class="mobile-detail">No tags yet.</li>
    {/each}
  </ul>
  <MobileImport />
</section>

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
