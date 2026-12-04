<script lang="ts">
  import { invoke } from '../ipc-backend';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import type { Identity } from '../types';

  let name = $state('');
  let file = $state<File | null>(null);
  let input = $state<HTMLInputElement>();
  let busy = $state(false);
  let error = $state('');
  let removing = $state<Identity | null>(null);

  async function importKey(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!file || busy) return;
    error = '';
    if (file.size > 128 * 1024) {
      error = 'The private key exceeds 128 KiB.';
      return;
    }
    busy = true;
    try {
      const identity = await invoke<Identity>('identity_import', { name, key: await file.text() });
      hosts.identities = [...hosts.identities, identity];
      name = '';
      file = null;
      if (input) input.value = '';
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function remove(): Promise<void> {
    if (!removing || busy) return;
    const id = removing.id;
    busy = true;
    error = '';
    try {
      await invoke<void>('identity_forget', { id });
      hosts.identities = hosts.identities.filter((identity) => identity.id !== id);
      removing = null;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<div class="mobile-page">
  <h1>Keys</h1>
  <form class="mobile-form" onsubmit={importKey}>
    <label>
      Key name
      <input bind:value={name} required maxlength="128" />
    </label>
    <label>
      OpenSSH private key file
      <input
        bind:this={input}
        type="file"
        required
        onchange={(event) => (file = event.currentTarget.files?.[0] ?? null)}
      />
    </label>
    <button type="submit" class="mobile-primary" disabled={busy || !file}>Import key</button>
  </form>
  {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
  <ul class="mobile-list">
    {#each hosts.identities as identity (identity.id)}
      <li>
        <div class="mobile-label">
          <strong>{identity.name}</strong>
          <small class="mobile-detail fingerprint">{identity.fingerprint ?? ''}</small>
        </div>
        <button
          type="button"
          aria-label={`Remove key ${identity.name}`}
          disabled={busy}
          onclick={() => (removing = identity)}>Remove</button
        >
      </li>
    {/each}
  </ul>
  {#if removing}
    <p>Remove {removing.name} from this device?</p>
    <div class="mobile-actions">
      <button type="button" disabled={busy} onclick={() => void remove()}>Remove key</button>
      <button type="button" disabled={busy} onclick={() => (removing = null)}>Keep key</button>
    </div>
  {/if}
</div>

<style>
  .fingerprint {
    overflow-wrap: anywhere;
    font-family: var(--termru-font-mono);
  }
</style>
