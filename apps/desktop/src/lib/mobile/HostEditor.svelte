<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { hasExecFields } from '../forwards';
  import { HostForm, newHost } from '../host-form.svelte';
  import { execApproval } from '../stores/exec-approval.svelte';
  import { api } from '../ipc';
  import { connectFlow } from '../stores/connect.svelte';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { unsaved } from '../stores/unsaved.svelte';
  import type { AuthKind, ForwardKind, Host } from '../types';

  let { host }: { host: Host | null } = $props();
  const base = untrack(() => host ?? newHost());
  const form = untrack(
    () => new HostForm(host, { lookup: (id) => hosts.hosts.find((entry) => entry.id === id) }),
  );
  const authLabels: Record<AuthKind, string> = {
    password: 'Password',
    private_key: 'Private key',
    keyboard_interactive: 'Server prompts',
    agent: 'SSH agent',
  };
  let busy = $state(false);
  let stored = $state(false);
  let removing = $state(false);
  let error = $state('');
  let advanced = $state(false);
  let approve = $state(false);
  const authoredExec = $derived(
    form.startupCommand.trim() !== (base.startup_command ?? '') ||
      JSON.stringify(form.toHost().forwards ?? []) !== JSON.stringify(base.forwards ?? []) ||
      JSON.stringify(form.toHost().env ?? []) !== JSON.stringify(base.env ?? []),
  );
  onMount(() => unsaved.hold(() => form.dirty));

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
    form.submit();
    if (form.firstInvalid) {
      error = form.errors[form.firstInvalid] ?? 'Check the highlighted host fields.';
      advanced = true;
      return;
    }
    if (form.authType === 'agent' || form.authOrder?.includes('agent')) {
      error = 'Choose password, private key, or server prompts for Android.';
      advanced = true;
      return;
    }
    busy = true;
    try {
      const draft = form.toHost();
      const saved = await hosts.save(draft, {
        approveExec: authoredExec && approve && hasExecFields(draft),
      });
      if (!saved) {
        error = hosts.saveError ?? 'Could not save the host.';
        return;
      }
      route.back('hosts', { force: true });
      if (event.submitter?.getAttribute('value') === 'connect') {
        // The step back through the history must finish before the session
        // page is pushed on top of Hosts.
        await route.whenIdle();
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
      if (await hosts.remove(host.id)) route.back('hosts', { force: true });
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
      <input bind:value={form.name} required maxlength="128" />
    </label>
    <label>
      Hostname or IP address
      <input
        bind:value={form.address}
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
          bind:value={form.username}
          required
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
        />
      </label>
      <label>
        Port
        <input bind:value={form.portText} inputmode="numeric" required maxlength="5" />
      </label>
    </div>
    <label>
      Authentication
      <select
        value={form.authType === 'private_key' ? 'key' : form.authType}
        onchange={(event) => {
          form.authType = event.currentTarget.value === 'key' ? 'private_key' : 'password';
          if (form.authType === 'private_key' && !form.identityId)
            form.identityId = hosts.identities[0]?.id ?? '';
        }}
      >
        <option value="password">Password</option>
        <option value="key">Private key</option>
        {#if form.authType === 'agent'}<option value="agent" disabled>SSH agent (desktop)</option
          >{/if}
      </select>
    </label>
    {#if form.authType === 'private_key'}
      <label>
        Private key
        <select bind:value={form.identityId} required>
          <option value="" disabled>Choose a key</option>
          {#each hosts.identities as identity (identity.id)}
            <option value={identity.id}>{identity.name}</option>
          {/each}
        </select>
      </label>
      {#if !hosts.identities.length}
        <p class="mobile-detail">Import or generate a key from Keys first.</p>
      {/if}
    {/if}

    <details class="mobile-details" bind:open={advanced}>
      <summary>Organize and configure</summary>
      <div class="mobile-fields">
        <label>
          Folder
          <select bind:value={form.groupId}>
            <option value="">No folder</option>
            {#each hosts.folderOptions as folder (folder.id)}
              <option value={folder.id}>{folder.label}</option>
            {/each}
          </select>
        </label>
        {#if hosts.tags.length}
          <fieldset>
            <legend>Tags</legend>
            {#each hosts.tags as tag (tag.id)}
              <label class="mobile-check">
                <input
                  type="checkbox"
                  checked={form.tags.includes(tag.id)}
                  onchange={() => form.toggleTag(tag.id)}
                />
                {tag.name}
              </label>
            {/each}
          </fieldset>
        {/if}
        <label class="mobile-check"
          ><input type="checkbox" bind:checked={form.favorite} /> Favorite</label
        >
        <label>Notes <textarea bind:value={form.description} rows="2"></textarea></label>
        <div class="mobile-columns">
          <label>Terminal type <input bind:value={form.term} /></label>
          <label
            >Keepalive (s) <input
              bind:value={form.keepaliveText}
              inputmode="numeric"
              placeholder="Auto"
            /></label
          >
        </div>
        <fieldset>
          <legend>Jump hosts</legend>
          {#each form.jumpChain as hop, index (hop)}
            <div class="mobile-actions editor-row">
              <span class="mobile-label"
                >{hosts.hosts.find((entry) => entry.id === hop)?.name ?? 'Missing host'}</span
              >
              <button
                type="button"
                aria-label="Move jump host up"
                disabled={index === 0}
                onclick={() => form.moveHop(hop, -1)}>↑</button
              >
              <button
                type="button"
                aria-label="Move jump host down"
                disabled={index === form.jumpChain.length - 1}
                onclick={() => form.moveHop(hop, 1)}>↓</button
              >
              <button
                type="button"
                aria-label="Remove jump host"
                onclick={() => form.removeHop(hop)}>×</button
              >
            </div>
          {/each}
          {#if form.canAddHop}
            <select
              aria-label="Add jump host"
              value=""
              onchange={(event) => {
                if (event.currentTarget.value) form.addHop(event.currentTarget.value);
                event.currentTarget.value = '';
              }}
            >
              <option value="">Add a jump host…</option>
              {#each hosts.hosts.filter((entry) => entry.id !== form.hostId && !form.jumpChain.includes(entry.id)) as entry (entry.id)}
                <option value={entry.id}>{entry.name}</option>
              {/each}
            </select>
          {/if}
        </fieldset>
        <fieldset>
          <legend>Authentication order</legend>
          <label class="mobile-check">
            <input
              type="checkbox"
              checked={form.authOrder !== null}
              onchange={(event) => form.setCustomAuthOrder(event.currentTarget.checked)}
            />
            Customize order
          </label>
          {#if form.authOrder}
            {#each form.authOrder as method, index (method)}
              <div class="mobile-actions editor-row">
                <span class="mobile-label">{authLabels[method]}</span>
                <button
                  type="button"
                  aria-label="Move method up"
                  disabled={index === 0}
                  onclick={() => form.moveAuth(method, -1)}>↑</button
                >
                <button
                  type="button"
                  aria-label="Move method down"
                  disabled={index === form.authOrder.length - 1}
                  onclick={() => form.moveAuth(method, 1)}>↓</button
                >
                <button
                  type="button"
                  aria-label="Remove method"
                  onclick={() => form.removeAuth(method)}>×</button
                >
              </div>
            {/each}
            <select
              aria-label="Add authentication method"
              value=""
              onchange={(event) => {
                if (event.currentTarget.value) form.addAuth(event.currentTarget.value as AuthKind);
                event.currentTarget.value = '';
              }}
            >
              <option value="">Add an authentication method…</option>
              {#each (['password', 'private_key', 'keyboard_interactive'] as const).filter((method) => (method !== 'private_key' || form.authType === 'private_key') && !form.authOrder?.includes(method)) as method (method)}
                <option value={method}>{authLabels[method]}</option>
              {/each}
            </select>
          {/if}
        </fieldset>
        <fieldset>
          <legend>Port forwards</legend>
          {#each form.forwardRows as row, index (row.key)}
            <div class="mobile-fields forward-fields">
              <div class="mobile-actions editor-row">
                <label class="mobile-check mobile-label"
                  ><input type="checkbox" bind:checked={row.enabled} /> Enabled</label
                >
                <button
                  type="button"
                  aria-label="Remove forward"
                  onclick={() => form.removeForward(row.key)}>Remove</button
                >
              </div>
              <label
                >Kind
                <select
                  value={row.kind}
                  onchange={(event) =>
                    form.setForwardKind(row, event.currentTarget.value as ForwardKind)}
                >
                  <option value="local">Local</option><option value="remote">Remote</option><option
                    value="dynamic">SOCKS5</option
                  >
                </select>
              </label>
              <div class="mobile-columns">
                <label
                  >Bind address <input bind:value={row.bindAddress} placeholder="Loopback" /></label
                >
                <label>Bind port <input bind:value={row.bindPortText} inputmode="numeric" /></label>
              </div>
              {#if row.kind !== 'dynamic'}
                <div class="mobile-columns">
                  <label>Target host <input bind:value={row.targetHost} /></label>
                  <label
                    >Target port <input
                      bind:value={row.targetPortText}
                      inputmode="numeric"
                    /></label
                  >
                </div>
              {/if}
              {#if form.submitted && form.forwardCheck.rows[index]}
                {#each Object.values(form.forwardCheck.rows[index]).filter(Boolean) as issue (issue)}
                  <small class="mobile-error">{issue}</small>
                {/each}
              {/if}
            </div>
          {/each}
          <button type="button" disabled={!form.canAddForward} onclick={() => form.addForward()}
            >Add port forward</button
          >
        </fieldset>
        <fieldset>
          <legend>Remote startup</legend>
          <label
            >Startup command <input
              bind:value={form.startupCommand}
              spellcheck="false"
              autocapitalize="off"
            /></label
          >
          {#each form.envRows as row (row.key)}
            <div class="mobile-actions editor-row">
              <label class="mobile-label"
                >Name <input bind:value={row.name} spellcheck="false" autocapitalize="off" /></label
              >
              <label class="mobile-label">Value <input bind:value={row.value} /></label>
              <button
                type="button"
                aria-label="Remove environment variable"
                onclick={() => form.removeEnv(row.key)}>×</button
              >
            </div>
          {/each}
          <button type="button" disabled={!form.canAddEnv} onclick={() => form.addEnv()}
            >Add environment variable</button
          >
          {#if authoredExec && hasExecFields(form.toHost())}
            <label class="mobile-check"
              ><input type="checkbox" bind:checked={approve} /> Apply these startup and exposed forwarding
              settings when connecting</label
            >
          {/if}
          {#if host && hasExecFields(host)}
            <button type="button" onclick={() => void execApproval.show(host.id)}
              >Review saved settings</button
            >
          {/if}
        </fieldset>
      </div>
    </details>

    {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
    <div class="mobile-actions">
      <button type="submit" class="mobile-primary" value="connect" disabled={busy}
        >Save and connect</button
      >
      <button type="submit" disabled={busy}>Save</button>
      <button type="button" disabled={busy} onclick={() => route.back('hosts')}>Cancel</button>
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
