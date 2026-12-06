<script lang="ts">
  import { sync } from '../stores/sync.svelte';
  import SessionDialog from './SessionDialog.svelte';

  /**
   * The question before a sync account is deleted: the password is typed
   * again (the server checks it, so a stolen token alone cannot delete the
   * account), and the sheet says what goes and what stays. Under the Android
   * shell `SessionDialog` draws it as a bottom sheet; on the desktop it is the
   * usual modal.
   */
  let {
    open,
    onclose,
    ondeleted,
  }: {
    open: boolean;
    onclose: () => void;
    /** The account is gone (the status is signed out by now). */
    ondeleted?: () => void;
  } = $props();

  const uid = $props.id();
  let password = $state('');

  const email = $derived(sync.status?.settings.email ?? '');
  const server = $derived.by(() => {
    const url = sync.status?.settings.server_url ?? '';
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  });

  // A question that opens again starts empty.
  $effect(() => {
    if (!open) return;
    password = '';
    sync.deleteError = null;
  });

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (sync.busy || password.length === 0) return;
    const done = await sync.deleteAccount(password);
    password = '';
    if (done) {
      onclose();
      ondeleted?.();
    }
  }
</script>

<SessionDialog
  {open}
  tone="danger"
  title="Delete this account?"
  description={email ? `${email} on ${server}` : undefined}
  monoDescription
  onclose={() => {
    if (!sync.busy) onclose();
  }}
  backdropCloses={!sync.busy}
  onsubmit={(event) => void submit(event)}
>
  <ul class="effects">
    <li>
      The account and everything synced to it are erased from the server: hosts, folders, identities
      and preferences. Every device is signed out.
    </li>
    <li>Your hosts, keys and preferences on this device stay.</li>
    <li>This cannot be undone.</li>
  </ul>
  <div class="field">
    <label for="{uid}-password">Type your password to confirm</label>
    <input
      id="{uid}-password"
      type="password"
      autocomplete="current-password"
      autocapitalize="off"
      spellcheck="false"
      required
      data-autofocus
      aria-invalid={sync.deleteError ? 'true' : undefined}
      aria-describedby={sync.deleteError ? `${uid}-error` : undefined}
      bind:value={password}
    />
    {#if sync.deleteError}
      <p class="problem" id="{uid}-error" role="alert">{sync.deleteError}</p>
    {/if}
  </div>
  {#snippet actions()}
    <button type="button" class="primary" disabled={sync.busy} onclick={onclose}>Cancel</button>
    <button type="submit" class="danger-outline" disabled={sync.busy || password.length === 0}>
      {sync.busy ? 'Deleting…' : 'Delete account'}
    </button>
  {/snippet}
</SessionDialog>

<style>
  .effects {
    margin: 0;
    padding-left: var(--termru-space-16);
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .effects li + li {
    margin-top: var(--termru-space-8);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
  }

  .field label {
    font-size: 13px;
    line-height: 16px;
    color: var(--termru-text-2);
  }

  .problem {
    margin: 0;
    font-size: 13px;
    line-height: 16px;
    color: var(--termru-err-text);
  }
</style>
