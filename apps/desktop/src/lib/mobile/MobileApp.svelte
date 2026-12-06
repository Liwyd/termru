<script lang="ts">
  import { onMount, setContext } from 'svelte';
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
  import { notify } from '../notify.svelte';
  import { SHEET_CONTEXT } from '../sheet-context';
  import { connectFlow } from '../stores/connect.svelte';
  import { execApproval } from '../stores/exec-approval.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { prefs } from '../stores/prefs.svelte';
  import { route, type RouteId } from '../stores/route.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { sync } from '../stores/sync.svelte';
  import type { Host } from '../types';
  import BottomNav from './BottomNav.svelte';
  import HostEditor from './HostEditor.svelte';
  import HostsPage from './HostsPage.svelte';
  import { liveTabCount } from './hosts-view';
  import { setLightSystemBars, watchInsets } from './insets';
  import KeysPage from './KeysPage.svelte';
  import MobileFiles from './MobileFiles.svelte';
  import MobileSettings from './MobileSettings.svelte';
  import PageFrame from './PageFrame.svelte';
  import './mobile.css';

  // Every dialog below is drawn as a bottom sheet, and the system Back
  // button walks the history page by page (see `route.svelte.ts`).
  setContext(SHEET_CONTEXT, true);
  route.browserHistory = true;

  const settingsRoutes: RouteId[] = ['folders', 'sync', 'preferences'];
  const active = $derived(sessions.active);
  const pane = $derived(sessions.activePane);
  const inSettings = $derived(settingsRoutes.includes(route.route));
  const selectedPage = $derived(inSettings ? 'preferences' : route.route);
  let resumed = $state(false);
  let tools = $state(false);
  let files = $state<Record<string, boolean>>({});
  /** A host whose files were asked for before it was connected. */
  let filesFor = $state<string | null>(null);
  const liveTabs = $derived(liveTabCount(sessions.tabs));
  const forwards = $derived(
    forwardRows(pane?.host ?? null, pane?.forwards, pane?.execPending === true),
  );

  onMount(() => {
    void (async () => {
      await Promise.all([prefs.load(), hosts.load()]);
      await sessions.restoreLayout();
      // An app that starts on another page still has Hosts under it.
      route.anchorHome();
    })();
    void sync.load();
    const stopInsets = watchInsets();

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
      stopInsets();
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

  // The status bar icons follow the app's theme, not the system's.
  $effect(() => {
    const theme = prefs.prefs.theme;
    const light =
      theme === 'light' ||
      (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: light)').matches === true);
    setLightSystemBars(light);
  });

  // Pages without the bottom navigation: a snackbar sits on the bottom edge.
  const showNav = $derived(route.route !== 'host-edit');
  $effect(() => {
    document.documentElement.dataset.mobileNav = showNav ? 'on' : 'off';
  });

  // The peak of the app: the first time a pane connects, say so (once per pane).
  const announced = new Set<string>();
  $effect(() => {
    for (const tab of sessions.tabs) {
      for (const entry of tab.panes) {
        if (entry.status.state !== 'ready' || entry.local || !entry.host) continue;
        if (announced.has(entry.id)) continue;
        announced.add(entry.id);
        // A session the app found already running is not news.
        if (Date.now() - (entry.connectedAt ?? 0) > 10_000) continue;
        notify({
          key: 'session.connected',
          entityId: entry.host.id,
          values: { name: entry.host.name },
        });
      }
    }
  });

  // The files of a host that was not connected when they were asked for open
  // as soon as its session is ready.
  $effect(() => {
    if (!filesFor) return;
    const found = sessions.tabs
      .flatMap((tab) => tab.panes)
      .find((entry) => entry.host?.id === filesFor && entry.status.state === 'ready');
    if (!found) return;
    filesFor = null;
    files[found.id] = true;
  });

  /** The Files action of a host: its running session's files, or connect first. */
  function openFiles(host: Host): void {
    const tab = sessions.tabs.find((entry) =>
      entry.panes.some((candidate) => candidate.host?.id === host.id),
    );
    const running = tab?.panes.find(
      (candidate) => candidate.host?.id === host.id && candidate.status.state === 'ready',
    );
    if (tab && running) {
      sessions.setActive(tab.id);
      sessions.focusPane(running);
      files[running.id] = true;
      route.switchRoot('sessions');
      return;
    }
    filesFor = host.id;
    void connectFlow.request(host);
  }

  function localShell(): void {
    sessions.openLocal();
    route.switchRoot('sessions');
  }
</script>

<div class="mobile-shell">
  <div class="mobile-banner"><UpdatePanel mode="banner" /></div>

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
      <HostsPage onfiles={openFiles} onshell={localShell} />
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
        <PageFrame title="Sessions">
          {#snippet subtitle()}No open sessions{/snippet}
          <div class="mobile-empty">
            <p>Connect to a host, or open a shell on this phone.</p>
            <div class="mobile-actions">
              <button type="button" class="mobile-primary" onclick={() => route.switchRoot('hosts')}
                >Choose a host</button
              >
              <button type="button" onclick={localShell}>Local shell</button>
            </div>
          </div>
        </PageFrame>
      {/if}
    </section>
  </main>

  {#if showNav}
    <BottomNav current={selectedPage} live={liveTabs} onselect={(page) => route.switchRoot(page)} />
  {/if}
</div>

<ConnectDialog
  request={connectFlow.pending}
  oncancel={() => {
    connectFlow.cancel();
    filesFor = null;
  }}
  onsubmit={(secrets, remember, hops) => connectFlow.submit(secrets, remember, hops)}
/>
<HostKeyDialog />
<AuthPromptDialog />
<ExecApprovalDialog />
<CloseConfirm />
<PasteConfirm />
<Toasts mobile />
