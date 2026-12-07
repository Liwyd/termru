<script lang="ts">
  import { invoke } from '../ipc-backend';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import type { SshConfigImportReport, SshConfigPreview } from '../types';

  /** `sheet`: the importer's body alone, for a bottom sheet (no disclosure around it). */
  let { sheet = false }: { sheet?: boolean } = $props();

  let file = $state<File | null>(null);
  let username = $state('');
  let preview = $state<SshConfigPreview | null>(null);
  let selected = $state<string[]>([]);
  let report = $state<SshConfigImportReport | null>(null);
  let busy = $state(false);
  let error = $state('');
  let source = '';
  let previewUsername = '';

  function reset(): void {
    preview = null;
    selected = [];
    report = null;
    error = '';
    source = '';
  }

  async function inspect(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!file || busy) return;
    reset();
    if (file.size > 1024 * 1024) {
      error = 'The SSH config exceeds 1 MiB.';
      return;
    }
    busy = true;
    try {
      source = await file.text();
      previewUsername = username;
      preview = await invoke<SshConfigPreview>('ssh_config_preview_android', { source, username });
      selected = preview.candidates
        .filter((entry) => !entry.problem && !entry.existing_host_id)
        .map((entry) => entry.alias);
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  function choose(alias: string, checked: boolean): void {
    selected = checked ? [...selected, alias] : selected.filter((entry) => entry !== alias);
  }

  async function importHosts(): Promise<void> {
    if (!preview || !selected.length || busy) return;
    busy = true;
    error = '';
    try {
      report = await invoke<SshConfigImportReport>('ssh_config_import_android', {
        source,
        username: previewUsername,
        selection: selected,
      });
      source = '';
      preview = null;
      selected = [];
      await hosts.load();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

{#snippet panel()}
  <div class="mobile-fields">
    <p class="mobile-detail">
      Select a standalone config to import hosts and ProxyJump routes. Import any private keys
      separately from Keys.
    </p>
    <form class="mobile-fields" onsubmit={inspect}>
      <label>
        OpenSSH config file
        <input
          type="file"
          required
          disabled={busy}
          onchange={(event) => {
            file = event.currentTarget.files?.[0] ?? null;
            reset();
          }}
        />
      </label>
      <label>
        Default username
        <input
          bind:value={username}
          disabled={busy}
          oninput={reset}
          placeholder="For hosts without a User entry"
          autocapitalize="off"
        />
      </label>
      <button type="submit" disabled={!file || busy}>Preview hosts</button>
    </form>
    {#if error}<p class="mobile-error" role="alert">{error}</p>{/if}
    {#if preview}
      {#each preview.warnings as warning, index (index)}
        <small class="mobile-detail">{warning}</small>
      {/each}
      <ul class="mobile-list">
        {#each preview.candidates as entry, index (index)}
          <li>
            <label class="mobile-check">
              <input
                type="checkbox"
                checked={selected.includes(entry.alias)}
                disabled={busy || !!entry.existing_host_id || !!entry.problem}
                onchange={(event) => choose(entry.alias, event.currentTarget.checked)}
              />
              <span class="mobile-label">
                <strong>{entry.alias}</strong>
                <small class="mobile-detail">
                  {entry.problem ??
                    (entry.existing_host_id
                      ? 'Already saved'
                      : `${entry.user}@${entry.host}:${entry.port}`)}
                </small>
              </span>
            </label>
          </li>
        {:else}
          <li class="mobile-detail">No specific Host entries found.</li>
        {/each}
      </ul>
      <button
        type="button"
        class="mobile-primary"
        disabled={busy || !selected.length}
        onclick={() => void importHosts()}
      >
        Import {selected.length}
        {selected.length === 1 ? 'host' : 'hosts'}
      </button>
    {/if}
    {#if report}
      <p role="status">
        Imported {report.imported.length}
        {report.imported.length === 1 ? 'host' : 'hosts'}.
      </p>
      {#each report.skipped as entry (entry.alias)}
        <small class="mobile-detail">{entry.alias}: {entry.reason}</small>
      {/each}
      {#each report.warnings as warning, index (index)}
        <small class="mobile-detail">{warning}</small>
      {/each}
    {/if}
  </div>
{/snippet}

{#if sheet}
  {@render panel()}
{:else}
  <details class="mobile-details">
    <summary>Import OpenSSH config</summary>
    {@render panel()}
  </details>
{/if}
