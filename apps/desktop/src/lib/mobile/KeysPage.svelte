<script lang="ts">
  import SessionDialog from '../components/SessionDialog.svelte';
  import { invoke } from '../ipc-backend';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { copyText } from '../terminal/links';
  import type { Identity } from '../types';

  type PublicKey = {
    public_key: string;
    fingerprint: string;
    algorithm: string;
    encrypted: boolean;
  };
  type GeneratedKey = { identity: Identity; key: PublicKey; passphrase_note: string | null };

  let name = $state('');
  let file = $state<File | null>(null);
  let input = $state<HTMLInputElement>();
  let busy = $state(false);
  let error = $state('');
  let removing = $state<Identity | null>(null);
  let detaching = $state(false);
  let attaching = $state<Identity | null>(null);
  let showing = $state<{ identity: Identity; key: PublicKey | null } | null>(null);
  let generateName = $state('');
  let passphrase = $state('');
  let remember = $state(false);
  let status = $state('');

  async function generate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    busy = true;
    status = '';
    error = '';
    try {
      const made = await invoke<GeneratedKey>('identity_generate_android', {
        name: generateName,
        passphrase,
        rememberPassphrase: remember,
      });
      hosts.identities = [...hosts.identities, made.identity];
      showing = { identity: made.identity, key: made.key };
      generateName = '';
      passphrase = '';
      remember = false;
      if (made.passphrase_note) error = made.passphrase_note;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function show(identity: Identity): Promise<void> {
    if (busy) return;
    busy = true;
    error = '';
    status = '';
    try {
      const key = await invoke<PublicKey | null>('identity_public_key_android', {
        id: identity.id,
      });
      showing = { identity, key };
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function copy(): Promise<void> {
    if (showing?.key)
      status = (await copyText(showing.key.public_key))
        ? 'Public key copied'
        : 'Could not copy the public key';
  }

  function attach(identity: Identity): void {
    attaching = identity;
    file = null;
    if (input) input.value = '';
    // Open from the user gesture so Android allows the picker to appear.
    input?.click();
  }

  async function detach(): Promise<void> {
    if (!showing || busy) return;
    const identity = showing.identity;
    busy = true;
    error = '';
    status = '';
    try {
      await invoke('identity_unlink_android', { id: identity.id });
      showing = { identity, key: null };
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
      detaching = false;
    }
  }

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
      const key = await file.text();
      if (attaching) {
        await invoke('identity_attach_android', { id: attaching.id, key });
        showing = null;
        status = `Key attached to ${attaching.name}`;
        attaching = null;
      } else {
        const identity = await invoke<Identity>('identity_import', { name, key });
        hosts.identities = [...hosts.identities, identity];
      }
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
      if (showing?.identity.id === id) showing = null;
      if (attaching?.id === id) attaching = null;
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
    {#if attaching}
      <p>Attach a private key to {attaching.name}</p>
    {:else}
      <label>
        Key name
        <input bind:value={name} required maxlength="128" />
      </label>
    {/if}
    <label>
      OpenSSH private key file
      <input
        bind:this={input}
        type="file"
        required
        onchange={(event) => (file = event.currentTarget.files?.[0] ?? null)}
      />
    </label>
    <div class="mobile-actions">
      <button type="submit" class="mobile-primary" disabled={busy || !file}
        >{attaching ? 'Attach key' : 'Import key'}</button
      >
      {#if attaching}
        <button
          type="button"
          disabled={busy}
          onclick={() => {
            attaching = null;
            file = null;
            if (input) input.value = '';
          }}>Cancel</button
        >
      {/if}
    </div>
  </form>
  <details class="mobile-details">
    <summary>Generate an Ed25519 key</summary>
    <form class="mobile-form generate" onsubmit={generate}>
      <label>Key name <input bind:value={generateName} required maxlength="128" /></label>
      <label
        >Passphrase <input
          bind:value={passphrase}
          type="password"
          autocomplete="new-password"
          placeholder="Optional"
        /></label
      >
      {#if passphrase}
        <label class="mobile-check"
          ><input type="checkbox" bind:checked={remember} /> Remember passphrase on this device</label
        >
      {/if}
      <button type="submit" class="mobile-primary" disabled={busy}>Generate key</button>
    </form>
  </details>
  {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
  {#if status}<p role="status" class="mobile-detail">{status}</p>{/if}
  {#if showing}
    <section class="key-card" aria-label={`Public key for ${showing.identity.name}`}>
      <div class="mobile-title">
        <strong>{showing.identity.name}</strong><button
          type="button"
          onclick={() => (showing = null)}>Close</button
        >
      </div>
      {#if showing.key}
        <small class="mobile-detail fingerprint">{showing.key.fingerprint}</small>
        <textarea
          class="fingerprint"
          aria-label="OpenSSH public key"
          readonly
          value={showing.key.public_key}
          rows="3"></textarea>
        <div class="mobile-actions">
          <button type="button" onclick={() => void copy()}>Copy public key</button>
          <button type="button" onclick={() => (detaching = true)} disabled={busy}
            >Detach from Android</button
          >
        </div>
      {:else}
        <p class="mobile-detail">
          Attach the private key for this identity to connect from Android.
        </p>
        <button type="button" disabled={busy} onclick={() => showing && attach(showing.identity)}
          >Choose key file</button
        >
      {/if}
    </section>
  {/if}
  <ul class="mobile-list">
    {#each hosts.identities as identity (identity.id)}
      <li>
        <button
          type="button"
          class="mobile-label mobile-host"
          onclick={() => void show(identity)}
          disabled={busy}
        >
          <strong>{identity.name}</strong>
          <small class="mobile-detail fingerprint">{identity.fingerprint ?? ''}</small>
        </button>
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
    <p>
      Remove the identity {removing.name} from your library? Sync applies this removal on other devices.
    </p>
    <div class="mobile-actions">
      <button type="button" disabled={busy} onclick={() => void remove()}>Remove key</button>
      <button type="button" disabled={busy} onclick={() => (removing = null)}>Keep key</button>
    </div>
  {/if}
</div>

<SessionDialog
  open={detaching}
  title="Remove the private key from this device?"
  description="Hosts using this identity will need the private key attached again."
  onclose={() => {
    if (!busy) detaching = false;
  }}
>
  {#snippet actions()}
    <button type="button" disabled={busy} onclick={() => (detaching = false)}>Cancel</button>
    <button type="button" class="danger-outline" disabled={busy} onclick={() => void detach()}
      >Remove from Android</button
    >
  {/snippet}
</SessionDialog>

<style>
  .generate {
    padding-inline: 12px;
  }
  .key-card {
    border: 1px solid var(--termru-border);
    border-radius: 9px;
    padding: 10px;
    margin-top: 12px;
  }
  .key-card small {
    display: block;
    margin-bottom: 8px;
  }
  .fingerprint {
    overflow-wrap: anywhere;
    font-family: var(--termru-font-mono);
  }
</style>
