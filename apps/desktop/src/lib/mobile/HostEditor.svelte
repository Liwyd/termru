<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { newHost } from '../host-form.svelte';
  import { api } from '../ipc';
  import { connectFlow } from '../stores/connect.svelte';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { unsaved } from '../stores/unsaved.svelte';
  import type { Host } from '../types';
  import { parsePort } from '../validation';

  let { host }: { host: Host | null } = $props();
  const base = untrack(() => host ?? newHost());
  let name = $state(base.name);
  let address = $state(base.address);
  let username = $state(base.username);
  let port = $state(String(base.port));
  let useKey = $state(base.auth.type === 'private_key');
  let identityId = $state(base.auth.type === 'private_key' ? base.auth.identity_id : '');
  let busy = $state(false);
  let stored = $state(false);
  let removing = $state(false);
  let error = $state('');
  const changed = $derived(
    name !== base.name ||
      address !== base.address ||
      username !== base.username ||
      port !== String(base.port) ||
      useKey !== (base.auth.type === 'private_key') ||
      (useKey && base.auth.type === 'private_key' && identityId !== base.auth.identity_id),
  );

  onMount(() => unsaved.hold(() => changed));

  $effect(() => {
    if (host?.auth.type !== 'password') return;
    let cancelled = false;
    void api
      .secretHas(host.id, 'password')
      .then((value) => {
        if (!cancelled) stored = value;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    error = '';
    const numericPort = parsePort(port);
    if (numericPort === null) {
      error = 'Enter a port from 1 to 65535.';
      return;
    }
    if (useKey && !identityId) {
      error = 'Choose an imported private key.';
      return;
    }
    busy = true;
    try {
      const saved = await hosts.save({
        ...base,
        name: name.trim(),
        address: address.trim(),
        username: username.trim(),
        port: numericPort,
        auth: useKey ? { type: 'private_key', identity_id: identityId } : { type: 'password' },
      });
      if (!saved) {
        error = hosts.saveError ?? 'Could not save the host.';
        return;
      }
      route.go('hosts', { force: true });
      if (event.submitter?.getAttribute('value') === 'connect') {
        await connectFlow.request(saved);
      }
    } finally {
      busy = false;
    }
  }

  async function forget(kind: 'password' | 'passphrase'): Promise<void> {
    if (!host || busy) return;
    busy = true;
    error = '';
    try {
      await api.secretDelete(host.id, kind);
      if (kind === 'password') stored = false;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function remove(): Promise<void> {
    if (!host || busy) return;
    busy = true;
    error = '';
    try {
      await api.secretDelete(host.id, 'password');
      if (await hosts.remove(host.id)) route.go('hosts', { force: true });
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<div class="mobile-page">
  <h1>{host ? 'Edit host' : 'New host'}</h1>
  <form class="mobile-form" onsubmit={save}>
    <label>
      Name
      <input bind:value={name} required maxlength="128" />
    </label>
    <label>
      Hostname or IP address
      <input
        bind:value={address}
        required
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
      />
    </label>
    <div class="mobile-columns">
      <label>
        Username
        <input
          bind:value={username}
          required
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
        />
      </label>
      <label>
        Port
        <input bind:value={port} inputmode="numeric" required maxlength="5" />
      </label>
    </div>
    <label>
      Authentication
      <select
        value={useKey ? 'key' : 'password'}
        onchange={(event) => {
          useKey = event.currentTarget.value === 'key';
          if (useKey && !identityId) identityId = hosts.identities[0]?.id ?? '';
        }}
      >
        <option value="password">Password</option>
        <option value="key">Private key</option>
      </select>
    </label>
    {#if useKey}
      <label>
        Private key
        <select bind:value={identityId} required>
          <option value="" disabled>Choose a key</option>
          {#each hosts.identities as identity (identity.id)}
            <option value={identity.id}>{identity.name}</option>
          {/each}
        </select>
      </label>
      {#if !hosts.identities.length}
        <p class="mobile-detail">Import an OpenSSH private key from Keys first.</p>
      {/if}
    {/if}

    {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
    <div class="mobile-actions">
      <button type="submit" class="mobile-primary" value="connect" disabled={busy}
        >Save and connect</button
      >
      <button type="submit" disabled={busy}>Save</button>
      <button type="button" disabled={busy} onclick={() => route.go('hosts')}>Cancel</button>
    </div>
    {#if stored}
      <button type="button" disabled={busy} onclick={() => void forget('password')}>
        Forget saved password
      </button>
    {:else if host?.auth.type === 'private_key'}
      <button type="button" disabled={busy} onclick={() => void forget('passphrase')}>
        Forget saved passphrase
      </button>
    {/if}
    {#if removing}
      <p>Remove {host?.name} from saved hosts?</p>
      <div class="mobile-actions">
        <button type="button" disabled={busy} onclick={() => void remove()}>Remove host</button>
        <button type="button" disabled={busy} onclick={() => (removing = false)}>Keep host</button>
      </div>
    {:else if host}
      <button type="button" disabled={busy} onclick={() => (removing = true)}>Remove host…</button>
    {/if}
  </form>
</div>

<SessionDialog
  open={unsaved.question !== null}
  title="Discard changes?"
  description="Changes to this host have not been saved."
  onclose={() => unsaved.keep()}
>
  {#snippet actions()}
    <button type="button" data-autofocus onclick={() => unsaved.keep()}>Keep editing</button>
    <button type="button" class="danger-outline" onclick={() => unsaved.discard()}>Discard</button>
  {/snippet}
</SessionDialog>
