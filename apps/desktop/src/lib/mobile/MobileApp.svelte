<script lang="ts">
  import { onMount } from 'svelte';
  import AuthPromptDialog from '../components/AuthPromptDialog.svelte';
  import CloseConfirm from '../components/CloseConfirm.svelte';
  import ConnectDialog from '../components/ConnectDialog.svelte';
  import ExecApprovalDialog from '../components/ExecApprovalDialog.svelte';
  import HostKeyDialog from '../components/HostKeyDialog.svelte';
  import PasteConfirm from '../components/PasteConfirm.svelte';
  import Terminal from '../components/Terminal.svelte';
  import Toasts from '../components/Toasts.svelte';
  import UpdatePanel from '../components/UpdatePanel.svelte';
  import { forwardRows, hostPort } from '../forwards';
  import { listen, type UnlistenFn } from '../ipc-backend';
  import { connectFlow } from '../stores/connect.svelte';
  import { execApproval } from '../stores/exec-approval.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { prefs } from '../stores/prefs.svelte';
  import { route, type RouteId } from '../stores/route.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { sync } from '../stores/sync.svelte';
  import HostEditor from './HostEditor.svelte';
  import KeysPage from './KeysPage.svelte';
  import MobileFiles from './MobileFiles.svelte';
  import MobileSettings from './MobileSettings.svelte';
  import './mobile.css';

  const pages: { id: RouteId; title: string }[] = [
    { id: 'hosts', title: 'Hosts' },
    { id: 'sessions', title: 'Sessions' },
    { id: 'identities', title: 'Keys' },
    { id: 'preferences', title: 'Settings' },
  ];
  const settingsRoutes: RouteId[] = ['folders', 'sync', 'preferences'];
  const active = $derived(sessions.active);
  const pane = $derived(sessions.activePane);
  const inSettings = $derived(settingsRoutes.includes(route.route));
  const selectedPage = $derived(inSettings ? 'preferences' : route.route);
  let resumed = $state(false);
  let tools = $state(false);
  let files = $state<Record<string, boolean>>({});
  let folder = $state('');
  let tag = $state('');
  let favorites = $state(false);
  const hostRows = $derived(
    hosts.visible.filter(
      (host) =>
        (!folder || (folder === 'unfiled' ? !host.group_id : hosts.inFolder(host, folder))) &&
        (!tag || host.tags.includes(tag)) &&
        (!favorites || host.favorite),
    ),
  );
  const forwards = $derived(
    forwardRows(pane?.host ?? null, pane?.forwards, pane?.execPending === true),
  );

  onMount(() => {
    void (async () => {
      await Promise.all([prefs.load(), hosts.load()]);
      await sessions.restoreLayout();
    })();

    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    void listen('sync-applied', () => void sync.reloadApplied())
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});

    const onVisibility = () => {
      if (
        !document.hidden &&
        sessions.activePane?.status.state === 'ready' &&
        !sessions.activePane.local
      )
        resumed = true;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      unlisten?.();
      document.removeEventListener('visibilitychange', onVisibility);
    };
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

  function localShell(): void {
    sessions.openLocal();
    route.go('sessions');
  }
</script>

<div class="mobile-shell">
  <UpdatePanel mode="banner" />
  {#if route.route !== 'host-edit'}
    <nav class="mobile-nav" aria-label="Termru">
      {#each pages as page (page.id)}
        <button
          type="button"
          aria-current={selectedPage === page.id ? 'page' : undefined}
          onclick={() => route.go(page.id)}
        >
          {#if page.id === 'hosts'}
            <img src="/termru-mascot.png" alt="" width="18" height="18" />
          {/if}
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
    {:else if inSettings}
      <MobileSettings />
    {:else if route.route === 'hosts'}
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
          <div class="mobile-host-filters">
            <input
              type="search"
              aria-label="Search hosts"
              placeholder="Search hosts"
              bind:value={hosts.query}
            />
            <button
              type="button"
              aria-label="Show favorite hosts"
              aria-pressed={favorites}
              onclick={() => (favorites = !favorites)}>★</button
            >
            {#if hosts.groups.length}
              <select aria-label="Filter hosts by folder" bind:value={folder}>
                <option value="">All folders</option>
                <option value="unfiled">No folder</option>
                {#each hosts.folderOptions as record (record.id)}
                  <option value={record.id}>{record.label}</option>
                {/each}
              </select>
            {/if}
            {#if hosts.tags.length}
              <select aria-label="Filter hosts by tag" bind:value={tag}>
                <option value="">All tags</option>
                {#each hosts.tags as record (record.id)}
                  <option value={record.id}>{record.name}</option>
                {/each}
              </select>
            {/if}
          </div>
          <ul class="mobile-list">
            {#each hostRows as host (host.id)}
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

    <section class="mobile-sessions" hidden={route.route !== 'sessions'} aria-label="Sessions">
      {#if active}
        <nav class="mobile-tabs" aria-label="Open sessions">
          {#each sessions.tabs as tab (tab.id)}
            <button
              type="button"
              aria-current={tab.id === sessions.activeId ? 'true' : undefined}
              onclick={() => {
                sessions.setActive(tab.id);
                tools = false;
              }}>{tab.title}</button
            >
          {/each}
          <button type="button" aria-label="Open local shell" onclick={localShell}>+ Shell</button>
        </nav>
        {#if active.panes.length > 1}
          <nav class="mobile-tabs mobile-panes" aria-label="Panes">
            {#each active.panes as entry, index (entry.id)}
              <button
                type="button"
                aria-current={entry.id === pane?.id ? 'true' : undefined}
                onclick={() => sessions.focusPane(entry)}
              >
                {index + 1} · {entry.host?.name ?? (entry.local ? 'Local' : 'Choose host')}
              </button>
            {/each}
          </nav>
        {/if}
        <div class="mobile-session-actions">
          {#if pane?.dead}
            <p class="mobile-detail" role="status">
              {pane.lastFailure?.message ?? (pane.local ? 'Shell exited' : 'Disconnected')}
            </p>
            <button
              type="button"
              class="mobile-primary"
              onclick={() => pane && void connectFlow.reconnect(pane)}
            >
              {pane.local ? 'Restart' : 'Reconnect'}
            </button>
          {:else}
            <p class="mobile-detail">
              {pane?.host?.name ?? (pane?.local ? 'App sandbox' : 'Choose a host')}
            </p>
          {/if}
          {#if pane?.host && pane.status.state === 'ready' && !files[pane.id]}
            {@const paneId = pane.id}
            <button type="button" onclick={() => (files[paneId] = true)}>Files</button>
          {/if}
          <button
            type="button"
            aria-label="Session actions"
            aria-expanded={tools}
            onclick={() => (tools = !tools)}>•••</button
          >
        </div>
        {#if tools}
          <div class="mobile-session-tools">
            <div class="mobile-actions">
              <button
                type="button"
                onclick={() => {
                  sessions.splitActive('rows');
                  tools = false;
                }}>Add pane</button
              >
              <button
                type="button"
                disabled={!pane?.sessionId}
                onclick={() => {
                  if (active) sessions.duplicate(active);
                  tools = false;
                }}>Duplicate</button
              >
              <button
                type="button"
                onclick={() => {
                  if (pane) sessions.requestClosePane(pane);
                  tools = false;
                }}>Close pane</button
              >
              {#if active.panes.length > 1}
                <button
                  type="button"
                  onclick={() => {
                    if (active) sessions.requestClose(active);
                    tools = false;
                  }}>Close tab</button
                >
              {/if}
              {#if pane?.host && pane.execPending}
                {@const id = pane.host.id}
                <button type="button" onclick={() => void execApproval.show(id)}
                  >Review synced settings</button
                >
              {/if}
            </div>
            {#each forwards as forward (forward.id)}
              <small
                >{forward.line} ·
                {forward.status.state === 'listening'
                  ? `Listening on ${hostPort(forward.status.address, forward.status.port)}`
                  : forward.status.state === 'failed'
                    ? forward.status.reason
                    : forward.status.state === 'blocked'
                      ? 'Needs approval'
                      : 'Waiting'}
              </small>
            {/each}
          </div>
        {/if}
        {#if resumed && pane?.status.state === 'ready' && !pane.local}
          <div class="mobile-resume">
            <small>Android may pause SSH while the app is in the background.</small>
            <button type="button" onclick={() => (resumed = false)}>Dismiss</button>
          </div>
        {/if}
        <div class="mobile-terminal-stack">
          {#each sessions.tabs as tab (tab.id)}
            {#each tab.panes as terminalPane (terminalPane.id)}
              {#if terminalPane.host || terminalPane.local}
                <div
                  class="mobile-terminal"
                  hidden={tab.id !== sessions.activeId || terminalPane.id !== pane?.id}
                >
                  <div class="mobile-terminal" hidden={files[terminalPane.id] === true}>
                    <Terminal pane={terminalPane} mobile />
                  </div>
                  {#if terminalPane.host && files[terminalPane.id] !== undefined}
                    <div class="mobile-terminal" hidden={!files[terminalPane.id]}>
                      <MobileFiles
                        pane={terminalPane}
                        onterminal={() => (files[terminalPane.id] = false)}
                      />
                    </div>
                  {/if}
                </div>
              {:else if terminalPane.id === pane?.id && tab.id === sessions.activeId}
                <div class="mobile-page">
                  <h1>Choose a host</h1>
                  <ul class="mobile-list">
                    {#each hosts.hosts as host (host.id)}
                      <li>
                        <button
                          type="button"
                          class="mobile-label mobile-host"
                          onclick={() => void connectFlow.pick(terminalPane, host)}
                          >{host.name}</button
                        >
                      </li>
                    {:else}
                      <li>
                        <button type="button" onclick={() => route.edit(null)}>Add a host</button>
                      </li>
                    {/each}
                  </ul>
                </div>
              {/if}
            {/each}
          {/each}
        </div>
      {:else}
        <div class="mobile-page">
          <h1>Sessions</h1>
          <p class="mobile-detail">No open sessions.</p>
          <div class="mobile-actions">
            <button type="button" class="mobile-primary" onclick={() => route.go('hosts')}
              >Choose a host</button
            >
            <button type="button" onclick={localShell}>Local shell</button>
          </div>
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
<ExecApprovalDialog />
<CloseConfirm />
<PasteConfirm />
<Toasts />
