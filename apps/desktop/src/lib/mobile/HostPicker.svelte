<script lang="ts">
  import { hosts } from '../stores/hosts.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import type { Host } from '../types';
  import HostAvatar from './HostAvatar.svelte';
  import { hostTarget, liveHosts } from './hosts-view';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * A list of hosts to pick from (the "new session" sheet and an empty pane),
   * with the shell on this phone at the top. A host that already has a live
   * session says so. The filter field appears once the library is long enough
   * to need one.
   */
  let {
    onpick,
    onshell,
    onaddhost,
    label = 'Hosts',
  }: {
    onpick: (host: Host) => void;
    onshell: () => void;
    /** Opens the host editor; without it the picker has no way to add one. */
    onaddhost?: () => void;
    label?: string;
  } = $props();

  let query = $state('');
  const live = $derived(liveHosts(sessions.tabs));
  const needle = $derived(query.trim().toLocaleLowerCase());
  const rows = $derived(
    needle
      ? hosts.hosts.filter((host) =>
          `${host.name} ${host.address} ${host.username}`.toLocaleLowerCase().includes(needle),
        )
      : [...hosts.hosts].sort(
          (a, b) =>
            Number(live.has(b.id)) - Number(live.has(a.id)) ||
            Number(b.favorite) - Number(a.favorite) ||
            a.name.localeCompare(b.name),
        ),
  );
</script>

{#if hosts.hosts.length > 6}
  <input
    type="search"
    class="filter"
    aria-label="Filter hosts"
    placeholder="Search hosts"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    bind:value={query}
  />
{/if}
{#snippet addHostRow()}
  <li>
    <button type="button" class="sheet-row" onclick={onaddhost}>
      <span class="lead tile"><MobileIcon name="plus" /></span>
      <span class="grow">Add host</span>
    </button>
  </li>
{/snippet}

<ul class="sheet-rows" aria-label={label}>
  {#if !needle}
    <li>
      <button type="button" class="sheet-row" onclick={onshell}>
        <span class="lead tile"><MobileIcon name="prompt" /></span>
        <span class="grow">
          Local shell
          <span class="sub">On this phone</span>
        </span>
      </button>
    </li>
  {/if}
  {#each rows as host (host.id)}
    <li>
      <button type="button" class="sheet-row pick" onclick={() => onpick(host)}>
        <HostAvatar name={host.name} />
        <span class="grow">
          {host.name}
          <span class="sub mono">{hostTarget(host)}</span>
        </span>
        {#if live.has(host.id)}<span class="live" role="img" aria-label="Connected"></span>{/if}
      </button>
    </li>
  {:else}
    <li>
      <p class="none" role="status">
        {#if needle}No hosts match “{query.trim()}”.{:else}No hosts yet.{/if}
      </p>
    </li>
  {/each}
  {#if onaddhost}
    {@render addHostRow()}
  {/if}
</ul>

<style>
  .tile {
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--termru-raised-2);
  }

  .live {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px var(--termru-live-soft);
  }

  .none {
    margin: var(--termru-space-16) var(--termru-space-8);
    color: var(--termru-text-2);
  }

  /* Two lines per row need a taller row than the 56 dp one-liners. */
  :global(.sheet-rows) .pick {
    min-height: 64px;
  }

  .filter {
    margin-bottom: var(--termru-space-8);
  }
</style>
