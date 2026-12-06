<script lang="ts">
  import { onMount } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import { notices } from '../notify.svelte';
  import { enterOverlay, overlaysSettled } from '../overlay-history';
  import { connectFlow } from '../stores/connect.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { sync } from '../stores/sync.svelte';
  import type { Host } from '../types';
  import HostAvatar from './HostAvatar.svelte';
  import HostSheet from './HostSheet.svelte';
  import {
    ALL_HOSTS,
    chipSpecs,
    hostTarget,
    liveHosts,
    matchesChip,
    recentEntries,
    sameChip,
    sectionsOf,
    sinceText,
    type HostChip,
    type HostSection,
  } from './hosts-view';
  import MobileIcon from './MobileIcon.svelte';
  import MobileImport from './MobileImport.svelte';
  import Onboarding from './Onboarding.svelte';
  import PageFrame from './PageFrame.svelte';

  /**
   * The Hosts page: a large title with what is live, a search pill, filter
   * chips (All, Favorites, folders, tags), the Recent strip and the hosts
   * grouped by folder. Tap connects, long-press (or the ⋮) opens the host's
   * sheet. With no hosts at all it is the onboarding screen instead.
   *
   * Search is a mode of its own: the pill opens a field with the keyboard up,
   * and an empty field shows recent and favorite hosts, never a blank page.
   * Back leaves the mode (it is an overlay in the history, like a sheet).
   */
  let {
    onfiles,
    onshell,
  }: {
    /** Opens the files of a host (connecting first when it is not connected). */
    onfiles: (host: Host) => void;
    onshell: () => void;
  } = $props();

  let chip = $state<HostChip>(ALL_HOSTS);
  let searching = $state(false);
  let sheetHost = $state.raw<Host | null>(null);
  let menuOpen = $state(false);
  let importOpen = $state(false);
  let now = $state(Date.now());

  const live = $derived(liveHosts(sessions.tabs));
  const folderLabels = $derived(
    new Map(hosts.folderOptions.map((option) => [option.id, option.label])),
  );
  const groupIndex = $derived(new Map(hosts.groups.map((group) => [group.id, group])));
  const chips = $derived(chipSpecs(hosts.folderOptions, hosts.tags, hosts.hosts));
  const query = $derived(hosts.query.trim());

  /** The hosts that pass the search and the chip, in the order the list shows. */
  const rows = $derived(
    hosts.visible.filter((host) =>
      matchesChip(host, chip, (entry, id) => hosts.inFolder(entry, id, groupIndex)),
    ),
  );
  const sections = $derived(sectionsOf(rows, hosts.groups, folderLabels));
  const recents = $derived(recentEntries(hosts.hosts, hosts.recentAt, live));
  const favorites = $derived(hosts.hosts.filter((host) => host.favorite));
  const showRecent = $derived(chip.kind === 'all' && !query && recents.length > 0);
  const onboarding = $derived(hosts.loaded && !hosts.error && hosts.hosts.length === 0);

  // A chip whose folder or tag is gone falls back to All.
  $effect(() => {
    if (chip.kind === 'all' || chip.kind === 'favorites') return;
    if (!chips.some((spec) => sameChip(spec.chip, chip))) chip = ALL_HOSTS;
  });

  // The Recent strip reads the connection times the backend keeps: refresh
  // them when a session comes or goes.
  const readyCount = $derived(live.size);
  $effect(() => {
    void sessions.tabs.length;
    void readyCount;
    void hosts.refreshRecents();
  });

  onMount(() => {
    hosts.query = '';
    const tick = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(tick);
  });

  // One history step while searching: Back leaves the search.
  $effect(() => {
    if (!searching) return;
    const entry = enterOverlay(() => stopSearch());
    return () => entry.release();
  });

  function startSearch(): void {
    searching = true;
  }

  function stopSearch(): void {
    searching = false;
    hosts.query = '';
  }

  function focusOnMount(node: HTMLElement): void {
    node.focus();
  }

  function sessionOf(host: Host) {
    return sessions.tabs.find((tab) =>
      tab.panes.some((pane) => pane.host?.id === host.id && pane.status.state === 'ready'),
    );
  }

  /** Jumps to the running session of a host. */
  function openRunning(host: Host): void {
    const tab = sessionOf(host);
    if (!tab) {
      void connectFlow.request(host);
      return;
    }
    sessions.setActive(tab.id);
    route.switchRoot('sessions');
  }

  /** A tap: a host that is connected opens its session, any other connects. */
  function tap(host: Host): void {
    if (live.has(host.id)) openRunning(host);
    else void connectFlow.request(host);
  }

  function inMenu(action: () => void): void {
    menuOpen = false;
    void overlaysSettled().then(action);
  }

  function toggleChip(next: HostChip): void {
    chip = sameChip(chip, next) ? ALL_HOSTS : next;
  }

  const count = $derived(hosts.hosts.length);
  const liveCount = $derived(live.size);
</script>

{#snippet hostRow(host: Host)}
  <li class="row">
    <button
      type="button"
      class="mobile-host main"
      onclick={() => tap(host)}
      oncontextmenu={(event) => {
        event.preventDefault();
        sheetHost = host;
      }}
    >
      <HostAvatar name={host.name} />
      <span class="tx">
        <strong class="nm">{host.name}</strong>
        <small class="ad">{hostTarget(host)}</small>
      </span>
      <span class="tr">
        {#if host.favorite}
          <span class="fav" role="img" aria-label="Favorite"
            ><MobileIcon name="star" size={20} filled /></span
          >
        {/if}
        {#if live.has(host.id)}
          <span class="dot" role="img" aria-label="Connected"></span>
        {/if}
      </span>
    </button>
    <button
      type="button"
      class="more"
      aria-label={`Actions for ${host.name}`}
      onclick={() => (sheetHost = host)}
    >
      <MobileIcon name="more" />
    </button>
  </li>
{/snippet}

{#snippet groups(list: HostSection[])}
  {#each list as section (section.id)}
    <h2 class="sect">
      {#if section.folder}<MobileIcon name="folder" size={20} />{/if}
      {section.label}
      <span class="cnt">{section.hosts.length}</span>
    </h2>
    <ul class="group" aria-label={section.label}>
      {#each section.hosts as host (host.id)}
        {@render hostRow(host)}
      {/each}
    </ul>
  {/each}
{/snippet}

{#snippet recentCard(entry: ReturnType<typeof recentEntries>[number])}
  <button type="button" class="recent-card" onclick={() => tap(entry.host)}>
    <HostAvatar name={entry.host.name} size="s" />
    {#if entry.live}<span class="dot" role="img" aria-label="Connected"></span>{/if}
    <span class="nm">{entry.host.name}</span>
    <span class="since" class:on={entry.live}>{sinceText(entry.at, entry.live, now)}</span>
  </button>
{/snippet}

{#if onboarding}
  <Onboarding
    onadd={() => route.edit(null)}
    onimport={() => (importOpen = true)}
    onsync={() => route.go('sync')}
    {onshell}
  />
{:else if searching}
  <section class="search-view" aria-label="Search hosts">
    <div class="searchbar">
      <label class="field">
        <MobileIcon name="search" />
        <input
          type="search"
          placeholder="Search hosts, tags, addresses"
          aria-label="Search hosts"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          bind:value={hosts.query}
          use:focusOnMount
        />
        {#if hosts.query}
          <button
            type="button"
            class="clear"
            aria-label="Clear search"
            onclick={() => (hosts.query = '')}
          >
            <MobileIcon name="x" size={20} />
          </button>
        {/if}
      </label>
      <button type="button" class="cancel" onclick={stopSearch}>Cancel</button>
    </div>
    <div class="results">
      {#if !query}
        {#if recents.length === 0 && favorites.length === 0}
          <p class="empty">Search by name, address, user or tag.</p>
        {/if}
        {#if recents.length > 0}
          <h2 class="sect">Recent</h2>
          <ul class="group" aria-label="Recent hosts">
            {#each recents as entry (entry.host.id)}
              {@render hostRow(entry.host)}
            {/each}
          </ul>
        {/if}
        {#if favorites.length > 0}
          <h2 class="sect">Favorites</h2>
          <ul class="group" aria-label="Favorite hosts">
            {#each favorites as host (host.id)}
              {@render hostRow(host)}
            {/each}
          </ul>
        {/if}
      {:else if rows.length === 0}
        <p class="empty" role="status">No hosts match “{query}”.</p>
      {:else}
        {@render groups(sections)}
      {/if}
    </div>
  </section>
{:else}
  <PageFrame title="Hosts" fab>
    {#snippet subtitle()}
      {#if liveCount > 0}
        <span class="dot" aria-hidden="true"></span>{liveCount} live<span class="sep">·</span>
      {/if}
      {count}
      {count === 1 ? 'host' : 'hosts'}
    {/snippet}
    {#snippet actions()}
      <button
        type="button"
        class="icon"
        aria-label={sync.signedIn ? 'Sync, signed in' : 'Sync'}
        onclick={() => route.go('sync')}
      >
        <MobileIcon name={sync.signedIn ? 'cloud-check' : 'cloud'} />
      </button>
      <button type="button" class="icon" aria-label="More" onclick={() => (menuOpen = true)}>
        <MobileIcon name="more" />
      </button>
    {/snippet}

    {#if hosts.loading}
      <p class="state" role="status">Loading hosts…</p>
    {:else if hosts.error}
      <div class="state">
        <p class="error" role="alert">{hosts.error}</p>
        <button type="button" onclick={() => void hosts.load()}>Retry</button>
      </div>
    {:else}
      <button type="button" class="search" aria-label="Search hosts" onclick={startSearch}>
        <MobileIcon name="search" /><span>Search hosts, tags, addresses</span>
      </button>
      <div class="chips" role="group" aria-label="Filter hosts">
        <button
          type="button"
          class="chip"
          class:on={chip.kind === 'all'}
          class:sel={chip.kind === 'all'}
          aria-pressed={chip.kind === 'all'}
          onclick={() => (chip = ALL_HOSTS)}
        >
          {#if chip.kind === 'all'}<MobileIcon name="check" size={20} />{/if}All
        </button>
        <button
          type="button"
          class="chip"
          class:on={chip.kind === 'favorites'}
          class:sel={chip.kind === 'favorites'}
          aria-pressed={chip.kind === 'favorites'}
          onclick={() => toggleChip({ kind: 'favorites' })}
        >
          <MobileIcon name={chip.kind === 'favorites' ? 'check' : 'star'} size={20} />Favorites
        </button>
        {#each chips as spec (spec.key)}
          <button
            type="button"
            class="chip"
            class:tag={spec.chip.kind === 'tag'}
            class:on={sameChip(chip, spec.chip)}
            class:sel={sameChip(chip, spec.chip)}
            aria-pressed={sameChip(chip, spec.chip)}
            onclick={() => toggleChip(spec.chip)}
          >
            {#if sameChip(chip, spec.chip)}
              <MobileIcon name="check" size={20} />
            {:else if spec.chip.kind !== 'tag'}
              <MobileIcon name="folder" size={20} />
            {/if}
            {spec.chip.kind === 'tag' ? `#${spec.label}` : spec.label}
          </button>
        {/each}
      </div>

      {#if showRecent}
        <h2 class="sect">Recent</h2>
        <div class="recent" role="list" aria-label="Recent hosts">
          {#each recents as entry (entry.host.id)}
            <div role="listitem">{@render recentCard(entry)}</div>
          {/each}
        </div>
      {/if}

      {#if rows.length === 0}
        <div class="state">
          <p>No matching hosts.</p>
          <button type="button" class="text" onclick={() => (chip = ALL_HOSTS)}
            >Show all hosts</button
          >
        </div>
      {:else}
        {@render groups(sections)}
      {/if}
    {/if}
  </PageFrame>

  <button
    type="button"
    class="mobile-fab"
    style:--lift="{notices.visible.filter((notice) => !notice.leaving).length * 72}px"
    onclick={() => route.edit(null)}
  >
    <MobileIcon name="plus" />New host
  </button>
{/if}

<HostSheet
  host={sheetHost}
  live={sheetHost ? live.has(sheetHost.id) : false}
  onclose={() => (sheetHost = null)}
  onconnect={(host) => void connectFlow.request(host)}
  onopen={openRunning}
  {onfiles}
  onedit={(host) => route.edit(host)}
/>

<BottomSheet open={menuOpen} title="Hosts" onclose={() => (menuOpen = false)}>
  <ul class="menu">
    <li>
      <button type="button" onclick={() => inMenu(() => (importOpen = true))}>
        <MobileIcon name="file-down" /><span>Import from SSH config</span>
      </button>
    </li>
    <li>
      <button type="button" onclick={() => inMenu(onshell)}>
        <MobileIcon name="prompt" /><span>Open local shell</span>
      </button>
    </li>
    <li>
      <button type="button" onclick={() => inMenu(() => route.go('folders'))}>
        <MobileIcon name="folder" /><span>Folders and library</span>
      </button>
    </li>
    <li>
      <button type="button" onclick={() => inMenu(() => route.go('sync'))}>
        <MobileIcon name="cloud" /><span>Sync</span>
      </button>
    </li>
  </ul>
</BottomSheet>

<BottomSheet
  open={importOpen}
  title="Import from SSH config"
  closeButton
  onclose={() => (importOpen = false)}
>
  <MobileImport sheet />
</BottomSheet>

<style>
  /* ---- the bar's icon buttons and the search pill ---- */
  .icon {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    min-height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text);
  }

  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px var(--termru-live-soft);
  }

  .sep {
    color: var(--termru-text-3);
  }

  .search {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    width: calc(100% - 2 * var(--termru-space-16));
    height: 48px;
    margin: var(--termru-space-8) var(--termru-space-16) 0;
    padding: 0 var(--termru-space-16);
    border-radius: 999px;
    background: var(--termru-raised);
    color: var(--termru-text-3);
    font-size: 15px;
    line-height: 20px;
    font-weight: 400;
    text-align: left;
  }

  /* ---- filter chips ---- */
  .chips {
    display: flex;
    gap: var(--termru-space-8);
    margin-top: var(--termru-space-12);
    padding: 0 var(--termru-space-16);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .chips::-webkit-scrollbar {
    display: none;
  }

  .chip {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-8);
    height: 40px;
    min-height: 40px;
    padding: 0 var(--termru-space-16);
    border-radius: 999px;
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
    white-space: nowrap;
  }

  .chip.sel {
    padding-left: var(--termru-space-12);
  }

  .chip.tag {
    font-family: var(--termru-font-mono);
  }

  .chip.on {
    background: var(--termru-accent-soft);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 40%, transparent);
    color: var(--termru-accent-text);
  }

  /* ---- section titles ---- */
  .sect {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    height: 16px;
    margin: var(--termru-space-16) 0 var(--termru-space-8);
    padding: 0 20px;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }

  .sect :global(.mobile-icon) {
    color: var(--termru-text-3);
  }

  .cnt {
    color: var(--termru-text-3);
    font-weight: 400;
  }

  /* ---- the Recent strip ---- */
  .recent {
    display: flex;
    gap: var(--termru-space-12);
    padding: 0 var(--termru-space-16);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .recent::-webkit-scrollbar {
    display: none;
  }

  .recent-card {
    position: relative;
    display: flex;
    flex: none;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
    width: 152px;
    height: 104px;
    min-height: 104px;
    padding: var(--termru-space-12);
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
    color: var(--termru-text);
    text-align: left;
  }

  .recent-card .dot {
    position: absolute;
    top: 20px;
    right: 20px;
  }

  .recent-card .nm {
    max-width: 100%;
    margin-top: var(--termru-space-12);
    overflow: hidden;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .since {
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 400;
  }

  .since.on {
    color: var(--termru-live-text);
  }

  /* ---- the grouped list ---- */
  .group {
    margin: 0 var(--termru-space-16);
    padding: var(--termru-space-4);
    list-style: none;
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
  }

  .row {
    position: relative;
    display: flex;
    align-items: center;
    height: 64px;
    border-radius: 16px;
  }

  .row + .row::before {
    content: '';
    position: absolute;
    top: 0;
    left: 64px;
    right: var(--termru-space-12);
    height: 1px;
    background: var(--termru-line);
  }

  .row > .main {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--termru-space-12);
    min-width: 0;
    height: 100%;
    padding: 0 0 0 var(--termru-space-12);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
    -webkit-touch-callout: none;
    user-select: none;
  }

  .tx {
    display: block;
    flex: 1;
    min-width: 0;
  }

  .nm {
    display: block;
    overflow: hidden;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ad {
    display: block;
    overflow: hidden;
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tr {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-8);
  }

  .fav {
    display: flex;
    color: var(--termru-accent-text);
  }

  .more {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    height: 48px;
    min-height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-3);
  }

  /* ---- states ---- */
  .state {
    margin: var(--termru-space-24) var(--termru-space-16) 0;
    color: var(--termru-text-2);
  }

  .state p {
    margin: 0 0 var(--termru-space-8);
  }

  .state .error {
    color: var(--termru-err-text);
  }

  .text {
    background: transparent;
    color: var(--termru-accent-text);
    font-weight: 600;
  }

  /* ---- the extended button ---- */
  .mobile-fab {
    position: absolute;
    right: var(--termru-space-16);
    bottom: var(--termru-space-16);
    z-index: 25;
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    height: 56px;
    min-height: 56px;
    padding: 0 var(--termru-space-20) 0 var(--termru-space-16);
    border-radius: 20px;
    background: var(--termru-primary-fill);
    color: var(--termru-accent-ink);
    box-shadow:
      var(--termru-primary-edge),
      0 10px 28px -6px rgba(0, 0, 0, 0.45);
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
    transition: transform var(--motion-nav) var(--ease-out);
  }

  /* A snackbar takes the button's place: the button rides above them. */
  .mobile-fab {
    transform: translateY(calc(var(--lift, 0px) * -1));
  }

  /* ---- search mode ---- */
  .search-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding-top: var(--inset-t);
  }

  .searchbar {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-4);
    padding: var(--termru-space-8) var(--termru-space-4) var(--termru-space-8)
      var(--termru-space-16);
  }

  .field {
    display: flex;
    flex: 1;
    align-items: center;
    gap: var(--termru-space-12);
    height: 48px;
    padding: 0 var(--termru-space-4) 0 var(--termru-space-16);
    border-radius: 999px;
    background: var(--termru-raised);
    box-shadow: inset 0 0 0 2px var(--termru-accent);
    color: var(--termru-text-2);
  }

  .field input {
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--termru-text);
    font-size: 15px;
    outline: none;
  }

  .clear {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    min-height: 40px;
    padding: 0;
    border-radius: 20px;
    background: transparent;
    color: var(--termru-text-2);
  }

  .cancel {
    flex: none;
    min-height: 48px;
    padding: 0 var(--termru-space-12);
    border-radius: 24px;
    background: transparent;
    color: var(--termru-accent-text);
    font-weight: 600;
  }

  .results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-bottom: var(--termru-space-24);
  }

  .results :global(.sect:first-child) {
    margin-top: var(--termru-space-8);
  }

  .empty {
    margin: var(--termru-space-24) var(--termru-space-16);
    color: var(--termru-text-2);
    text-align: center;
  }

  /* ---- the overflow menu ---- */
  .menu {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .menu button {
    display: flex;
    align-items: center;
    gap: var(--termru-space-16);
    width: 100%;
    min-height: 56px;
    padding: 0 var(--termru-space-8);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-text);
    font-size: 17px;
    line-height: 24px;
    font-weight: 400;
    text-align: left;
  }

  .menu button :global(.mobile-icon) {
    color: var(--termru-text-2);
  }
</style>
