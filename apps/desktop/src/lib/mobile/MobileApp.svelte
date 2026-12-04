<script lang="ts">
  import { onMount } from 'svelte';
  import AuthPromptDialog from '../components/AuthPromptDialog.svelte';
  import CloseConfirm from '../components/CloseConfirm.svelte';
  import ConnectDialog from '../components/ConnectDialog.svelte';
  import HostKeyDialog from '../components/HostKeyDialog.svelte';
  import PasteConfirm from '../components/PasteConfirm.svelte';
  import Terminal from '../components/Terminal.svelte';
  import Toasts from '../components/Toasts.svelte';
  import { connectFlow } from '../stores/connect.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { prefs } from '../stores/prefs.svelte';
  import { route, type RouteId } from '../stores/route.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import HostEditor from './HostEditor.svelte';
  import KeysPage from './KeysPage.svelte';
  import './mobile.css';

  const pages: { id: RouteId; title: string }[] = [
    { id: 'hosts', title: 'Hosts' },
    { id: 'sessions', title: 'Sessions' },
    { id: 'identities', title: 'Keys' },
  ];
  const active = $derived(sessions.active);
  const pane = $derived(sessions.activePane);
  let resumed = $state(false);

  onMount(() => {
    void (async () => {
      await Promise.all([prefs.load(), hosts.load()]);
      await sessions.restoreLayout();
      if (!pages.some((page) => page.id === route.route)) route.go('hosts');
    })();

    const onVisibility = () => {
      if (!document.hidden && sessions.activePane?.status.state === 'ready') resumed = true;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  });

  $effect(() => {
    document.documentElement.dataset.theme =
      prefs.prefs.theme === 'system' ? '' : prefs.prefs.theme;
    document.documentElement.dataset.reducedMotion = prefs.prefs.reduced_motion;
    document.documentElement.dataset.focusVisibility = prefs.prefs.focus_visibility ? 'on' : '';
  });

  $effect(() => {
    void route.route;
    sessions.scheduleLayoutSave();
  });
</script>

<div class="mobile-shell">
  {#if route.route !== 'host-edit'}
    <nav class="mobile-nav" aria-label="Termru">
      {#each pages as page (page.id)}
        <button
          type="button"
          aria-current={route.route === page.id ? 'page' : undefined}
          onclick={() => route.go(page.id)}
        >
          {page.title}
        </button>
      {/each}
    </nav>
  {/if}

  <main>
    {#if route.route === 'host-edit'}
      {#key route.editToken}
        <HostEditor host={route.editHost} />
      {/key}
    {:else if route.route === 'identities'}
      <KeysPage />
    {:else if route.route !== 'sessions'}
      <section class="mobile-page" aria-labelledby="mobile-hosts-title">
        <div class="mobile-title">
          <h1 id="mobile-hosts-title">Hosts</h1>
          <button type="button" class="mobile-primary" onclick={() => route.edit(null)}
            >New host</button
          >
        </div>
        {#if hosts.loading}
          <p role="status">Loading hosts…</p>
        {:else if hosts.error}
          <p class="mobile-error" role="alert">{hosts.error}</p>
          <button type="button" onclick={() => void hosts.load()}>Retry</button>
        {:else if !hosts.hosts.length}
          <p class="mobile-detail">Add a host to make your first SSH connection.</p>
        {:else}
          <input
            class="mobile-search"
            type="search"
            aria-label="Search hosts"
            placeholder="Search hosts"
            bind:value={hosts.query}
          />
          <ul class="mobile-list">
            {#each hosts.visible as host (host.id)}
              <li>
                <button
                  class="mobile-label mobile-host"
                  type="button"
                  onclick={() => void connectFlow.request(host)}
                >
                  <strong>{host.name}</strong>
                  <small class="mobile-detail">{host.username}@{host.address}</small>
                </button>
                <button
                  type="button"
                  aria-label={`Edit ${host.name}`}
                  onclick={() => route.edit(host)}>Edit</button
                >
              </li>
            {:else}
              <li class="mobile-detail">No matching hosts.</li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    <section class="mobile-sessions" hidden={route.route !== 'sessions'} aria-label="SSH sessions">
      {#if active}
        <nav class="mobile-tabs" aria-label="Open SSH sessions">
          {#each sessions.tabs as tab (tab.id)}
            <button
              type="button"
              aria-current={tab.id === sessions.activeId ? 'true' : undefined}
              onclick={() => sessions.setActive(tab.id)}>{tab.title}</button
            >
          {/each}
        </nav>
        <div class="mobile-session-actions">
          {#if pane?.dead}
            <p class="mobile-detail" role="status">{pane.lastFailure?.message ?? 'Disconnected'}</p>
            <button
              type="button"
              class="mobile-primary"
              onclick={() => pane && void connectFlow.reconnect(pane)}>Reconnect</button
            >
          {:else}
            <p class="mobile-detail">{pane?.host?.name ?? active.title}</p>
          {/if}
          <button type="button" onclick={() => active && sessions.requestClose(active)}
            >Close</button
          >
        </div>
        {#if resumed && pane?.status.state === 'ready'}
          <div class="mobile-resume">
            <small>Android may pause SSH while the app is in the background.</small>
            <button type="button" onclick={() => (resumed = false)}>Dismiss</button>
          </div>
        {/if}
        <div class="mobile-terminal-stack">
          {#each sessions.tabs as tab (tab.id)}
            {@const terminalPane = sessions.activePaneOf(tab)}
            {#if terminalPane?.host}
              <div class="mobile-terminal" hidden={tab.id !== sessions.activeId}>
                {#key terminalPane.id}
                  <Terminal pane={terminalPane} mobile />
                {/key}
              </div>
            {/if}
          {/each}
        </div>
      {:else}
        <div class="mobile-page">
          <h1>Sessions</h1>
          <p class="mobile-detail">No open SSH sessions.</p>
          <button type="button" class="mobile-primary" onclick={() => route.go('hosts')}
            >Choose a host</button
          >
        </div>
      {/if}
    </section>
  </main>
</div>

<ConnectDialog
  request={connectFlow.pending}
  oncancel={() => connectFlow.cancel()}
  onsubmit={(secrets, remember, hops) => connectFlow.submit(secrets, remember, hops)}
/>
<HostKeyDialog />
<AuthPromptDialog />
<CloseConfirm />
<PasteConfirm />
<Toasts />
