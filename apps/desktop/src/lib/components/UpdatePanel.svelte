<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../ipc';
  import { intents } from '../stores/intents.svelte';
  import { route } from '../stores/route.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { unsaved } from '../stores/unsaved.svelte';
  import { updates } from '../stores/updates.svelte';

  let {
    mode = 'settings',
    onOpenSettings,
  }: {
    mode?: 'banner' | 'settings';
    onOpenSettings?: () => void;
  } = $props();

  let confirming = $state(false);
  const release = $derived(updates.release);
  const restarts = $derived(release?.kind === 'restart' || release?.kind === 'android');
  // Debian and RPM packages are installed through the system's authorization prompt.
  const asksForPassword = $derived(/\.(deb|rpm)$/i.test(release?.assetName ?? ''));
  const editPending = $derived(unsaved.dirty || !!route.draft);
  const installBlocked = $derived(restarts && (editPending || !sessions.layoutLoaded));

  onMount(() => {
    if (mode === 'banner') updates.start();
  });

  function bytes(value: number): string {
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function showSettings(): void {
    intents.request({ kind: 'preferences-section', id: 'about-label' });
    if (onOpenSettings) onOpenSettings();
    else route.go('preferences');
  }

  function check(): void {
    confirming = false;
    void updates.check();
  }

  async function install(): Promise<void> {
    confirming = false;
    await updates.install(async () => {
      if (!restarts) return;
      if (editPending || !sessions.layoutLoaded) {
        throw new Error('Finish editing and wait for the workspace to load before installing.');
      }
      try {
        await api.layoutSave(sessions.toLayoutDoc());
      } catch {
        throw new Error('Termru could not save your workspace. Try installing again.');
      }
    });
  }
</script>

{#if mode === 'banner'}
  {#if release && updates.shouldNotify && route.route !== 'preferences'}
    <div class="update-banner">
      <p role="status">Termru {release.version} is available.</p>
      <div class="update-actions">
        <button type="button" class="primary" onclick={showSettings}>View update</button>
        <button type="button" onclick={() => updates.dismiss()}>Dismiss</button>
      </div>
    </div>
  {/if}
{:else}
  <section class="update-panel" aria-label="Software updates">
    <div class="update-actions">
      <button type="button" onclick={check} disabled={updates.busy !== null}>
        {updates.busy === 'check' ? 'Checking…' : 'Check for updates'}
      </button>
      {#if release}
        <button type="button" onclick={() => updates.openRelease()}>View GitHub release</button>
      {/if}
    </div>

    {#if updates.busy === 'check'}
      <p role="status">Checking GitHub for the latest release…</p>
    {:else if release}
      <p>
        <strong>Termru {release.version} is available.</strong>
        {#if updates.currentVersion}You have {updates.currentVersion}.{/if}
      </p>
      {#if release.downloadError}
        <p role="status">{release.downloadError}</p>
      {:else if release.kind === 'release'}
        <p>Download the package for this installation from the GitHub release.</p>
      {:else if updates.verifying}
        <p role="status">Verifying the downloaded update…</p>
      {:else if updates.progress}
        {@const { received, total } = updates.progress}
        <div class="update-transfer">
          <progress
            aria-label="Update download progress"
            aria-valuetext={total
              ? `${bytes(received)} of ${bytes(total)}`
              : `${bytes(received)} received`}
            max={total ?? 1}
            value={total ? received : undefined}
          ></progress>
          <span aria-hidden="true">{bytes(received)}{total ? ` of ${bytes(total)}` : ''}</span>
          <button type="button" onclick={() => updates.cancel()} disabled={updates.cancelling}>
            {updates.cancelling ? 'Cancelling…' : 'Cancel download'}
          </button>
        </div>
      {:else if updates.ready}
        <p>Update downloaded and verified.</p>
        {#if confirming}
          <p>
            {release.kind === 'android'
              ? 'Installing closes any active connections. Your saved workspace will be available when you reopen Termru.'
              : 'Termru will install the update, then close and open again. Active connections end; your saved workspace is restored when it reopens.'}
            {#if asksForPassword}Your system asks for your administrator password first.{/if}
          </p>
          <div class="update-actions">
            <button type="button" class="primary" onclick={install} disabled={installBlocked}>
              {release.kind === 'android' ? 'Continue to Android installer' : 'Install and restart'}
            </button>
            <button type="button" onclick={() => (confirming = false)}>Keep Termru open</button>
          </div>
        {:else}
          {#if installBlocked}
            <p>
              {editPending
                ? 'Finish editing your host before installing.'
                : 'Wait for your workspace to load before installing.'}
            </p>
          {/if}
          <div class="update-actions">
            <button
              type="button"
              class="primary"
              disabled={updates.busy !== null || installBlocked}
              onclick={() => (restarts ? (confirming = true) : void install())}
            >
              {#if updates.busy === 'install'}
                {release.kind === 'restart' ? 'Installing…' : 'Opening installer…'}
              {:else if release.kind === 'package'}
                Open system installer
              {:else}
                Install update
              {/if}
            </button>
            {#if release.kind === 'package'}
              <button
                type="button"
                onclick={() => updates.savePackage()}
                disabled={updates.busy !== null}
              >
                {updates.busy === 'save' ? 'Saving…' : 'Save verified package'}
              </button>
            {/if}
          </div>
        {/if}
      {:else if release.assetName}
        <button
          type="button"
          class="primary"
          onclick={() => updates.download()}
          disabled={updates.busy !== null}
        >
          Download update{release.size ? ` (${bytes(release.size)})` : ''}
        </button>
      {/if}
    {:else if updates.checked}
      <p role="status">
        Termru is up to date{updates.currentVersion ? ` (${updates.currentVersion})` : ''}.
      </p>
    {/if}
    {#if updates.status}<p role="status">{updates.status}</p>{/if}
    {#if updates.error}<p class="update-error" role="alert">{updates.error}</p>{/if}
  </section>
{/if}

<style>
  .update-panel,
  .update-banner {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    color: var(--termru-text-2);
  }

  .update-panel {
    align-items: flex-start;
    padding-block-start: var(--termru-space-8);
  }

  .update-banner {
    flex: none;
    flex-flow: row wrap;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 1rem;
    background: var(--termru-raised);
    border-bottom: 1px solid var(--termru-border);
  }

  p {
    margin: 0;
  }

  strong {
    color: var(--termru-text);
  }

  .update-actions,
  .update-transfer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  button {
    color: var(--termru-text);
    background: var(--termru-raised);
    border: 1px solid var(--termru-border);
    border-radius: var(--termru-radius-button);
    padding: 0.35rem 0.75rem;
  }

  button:hover:not(:disabled) {
    border-color: var(--termru-accent-text);
  }

  button.primary {
    background: var(--termru-primary-fill);
    color: var(--termru-accent-ink);
  }

  button.primary:hover:not(:disabled) {
    background: var(--termru-primary-fill-hover);
  }

  button:disabled {
    opacity: 0.65;
  }

  .update-transfer {
    max-inline-size: 100%;
    font-variant-numeric: tabular-nums;
  }

  progress {
    inline-size: min(12rem, 100%);
    accent-color: var(--termru-accent);
  }

  .update-error {
    color: var(--termru-err-text);
  }

  @media (pointer: coarse) {
    button {
      min-block-size: 2.75rem;
    }
  }
</style>
