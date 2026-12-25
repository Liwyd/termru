<script lang="ts">
  import { onMount, setContext, untrack } from 'svelte';
  import AuthPromptDialog from '../components/AuthPromptDialog.svelte';
  import CloseConfirm from '../components/CloseConfirm.svelte';
  import ConnectDialog from '../components/ConnectDialog.svelte';
  import ExecApprovalDialog from '../components/ExecApprovalDialog.svelte';
  import HostKeyDialog from '../components/HostKeyDialog.svelte';
  import PasteConfirm from '../components/PasteConfirm.svelte';
  import Terminal from '../components/Terminal.svelte';
  import Toasts from '../components/Toasts.svelte';
  import { listen, type UnlistenFn } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { SHEET_CONTEXT } from '../sheet-context';
  import { connectFlow } from '../stores/connect.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { prefs } from '../stores/prefs.svelte';
  import { route, type RouteId } from '../stores/route.svelte';
  import { sessions, type Pane } from '../stores/sessions.svelte';
  import { sync } from '../stores/sync.svelte';
  import type { UpdatesStore } from '../stores/updates.svelte';
  import type { Host } from '../types';
  import BottomNav from './BottomNav.svelte';
  import HostEditor from './HostEditor.svelte';
  import HostPicker from './HostPicker.svelte';
  import HostsPage from './HostsPage.svelte';
  import { liveTabCount } from './hosts-view';
  import { setLightSystemBars, watchInsets } from './insets';
  import KeysPage from './KeysPage.svelte';
  import LostCard from './LostCard.svelte';
  import MobileFiles from './MobileFiles.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import MobileLibrary from './MobileLibrary.svelte';
  import MobileSync from './MobileSync.svelte';
  import NewSessionSheet from './NewSessionSheet.svelte';
  import SessionBar from './SessionBar.svelte';
  import SessionSheet from './SessionSheet.svelte';
  import SessionsPage from './SessionsPage.svelte';
  import { sessionUi } from './session-ui.svelte';
  import SessionSwitcher from './SessionSwitcher.svelte';
  import SettingsPage from './SettingsPage.svelte';
  import { settingsUi } from './settings-ui.svelte';
  import './mobile.css';
  import './groups.css';

  // Every dialog below is drawn as a bottom sheet, and the system Back
  // button walks the history page by page (see `route.svelte.ts`).
  setContext(SHEET_CONTEXT, true);
  route.browserHistory = true;

  const settingsRoutes: RouteId[] = ['folders', 'sync', 'preferences'];
  const persian = import.meta.env.VITE_TERMRU_DISTRIBUTION === 'myket';
  // The Google Play build is updated by Play: it never checks for, downloads or
  // installs an update itself, and has no update UI (Settings > About says so).
  // The updater is loaded behind a build-time condition, so the Play bundle
  // does not even contain its commands (CI checks this).
  let updates = $state.raw<UpdatesStore | null>(null);
  const active = $derived(sessions.active);
  const pane = $derived(sessions.activePane);
  const inSettings = $derived(settingsRoutes.includes(route.route));
  const selectedPage = $derived(inSettings ? 'preferences' : route.route);
  let resumed = $state(false);
  /** A host whose files were asked for before it was connected. */
  let filesFor = $state<string | null>(null);
  let now = $state(Date.now());
  const liveTabs = $derived(liveTabCount(sessions.tabs));
  /** The session screen (the terminal, no bottom navigation) is open. */
  const focused = $derived(
    route.route === 'sessions' && sessionUi.open && active !== null && pane !== null,
  );
  const filesOpen = $derived(focused && pane !== null && sessionUi.filesPaneId === pane.id);

  onMount(() => {
    const html = document.documentElement;
    const oldDir = html.dir;
    const oldLang = html.lang;
    if (persian) {
      html.dir = 'rtl';
      html.lang = 'fa';
    }
    return () => {
      if (persian) {
        html.dir = oldDir;
        html.lang = oldLang;
      }
    };
  });

  onMount(() => {
    void (async () => {
      await Promise.all([prefs.load(), hosts.load()]);
      await sessions.restoreLayout();
      // An app that starts on another page still has Hosts under it.
      route.anchorHome();
    })();
    void sync.load();
    // The background check that lights the dot on Settings.
    if (
      import.meta.env.VITE_TERMRU_DISTRIBUTION !== 'play' &&
      import.meta.env.VITE_TERMRU_DISTRIBUTION !== 'myket'
    ) {
      void import('../stores/updates.svelte').then((module) => {
        updates = module.updates;
        module.updates.start();
      });
    }
    const stopInsets = watchInsets();
    const tick = setInterval(() => (now = Date.now()), 30_000);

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
      clearInterval(tick);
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

  // Pages without the bottom navigation (the editor, a session, a page one level
  // below Settings): a snackbar sits on the bottom edge.
  const showNav = $derived(
    route.route !== 'host-edit' &&
      route.route !== 'sync' &&
      route.route !== 'folders' &&
      !(route.route === 'preferences' && settingsUi.page !== null) &&
      !focused,
  );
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
    const tab = sessions.tabOfPane(found.id);
    if (tab) sessions.setActive(tab.id);
    sessions.focusPane(found);
    route.switchRoot('sessions');
    sessionUi.showFiles(found.id);
  });

  // A session the user starts (a host, a local shell, a duplicate) opens on
  // its screen at once; the ones the app restored wait in the list.
  let knownTabs: Set<string> | null = null;
  $effect(() => {
    if (!sessions.layoutLoaded) return;
    const ids = sessions.tabs.map((tab) => tab.id);
    const known = knownTabs;
    knownTabs = new Set(ids);
    if (!known) return;
    if (ids.some((id) => !known.has(id)) && route.route === 'sessions') {
      untrack(() => sessionUi.enter());
    }
  });

  // A page of Settings only exists over the Settings list.
  $effect(() => {
    if (route.route !== 'preferences' && settingsUi.page !== null) {
      untrack(() => settingsUi.close());
    }
  });

  // The session screen only exists over a session, on the Sessions page.
  $effect(() => {
    if (sessionUi.open && (route.route !== 'sessions' || active === null || pane === null)) {
      untrack(() => sessionUi.leave());
    }
  });

  // When each session went down, for "Disconnected · 09:38".
  $effect(() => {
    const panes = sessions.tabs.flatMap((tab) => tab.panes);
    for (const entry of panes) void [entry.status.state, entry.restored, entry.awaitingReconnect];
    untrack(() => sessionUi.trackEnded(panes));
  });

  // The Files of a pane that was closed go with it.
  $effect(() => {
    const alive = new Set(sessions.tabs.flatMap((tab) => tab.panes.map((entry) => entry.id)));
    for (const id of Object.keys(sessionUi.filesMounted)) {
      if (!alive.has(id)) untrack(() => sessionUi.forgetFiles(id));
    }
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
      route.switchRoot('sessions');
      sessionUi.showFiles(running.id);
      return;
    }
    filesFor = host.id;
    void connectFlow.request(host);
  }

  function localShell(): void {
    sessions.openLocal();
    route.switchRoot('sessions');
  }

  /** The ⋮ of the session screen on a pane's files. */
  function filesOfPane(target: Pane): void {
    sessions.setActive(sessions.tabOfPane(target.id)?.id ?? '');
    sessions.focusPane(target);
    sessionUi.showFiles(target.id);
  }
</script>

<div class="mobile-shell">
  <main>
    {#if route.route === 'host-edit'}
      {#key route.editToken}
        <HostEditor host={route.editHost} />
      {/key}
    {:else if route.route === 'identities'}
      <KeysPage />
    {:else if route.route === 'sync'}
      <MobileSync />
    {:else if route.route === 'folders'}
      <MobileLibrary />
    {:else if route.route === 'preferences'}
      <SettingsPage />
    {:else if route.route === 'hosts'}
      <HostsPage onfiles={openFiles} onshell={localShell} />
    {/if}

    <section class="mobile-sessions" hidden={route.route !== 'sessions'} aria-label="Sessions">
      {#if !focused}
        <SessionsPage onshell={localShell} />
      {/if}

      <!-- The session screen. The terminals stay mounted behind it (and behind the
           list): a terminal keeps its scrollback and its connection for as long
           as its pane lives. -->
      <div class="mobile-focus" hidden={!focused}>
        <div class="mobile-screen" hidden={filesOpen}>
          {#if active && pane}
            <SessionBar
              tab={active}
              {pane}
              {now}
              onback={() => sessionUi.leave()}
              onfiles={() => sessionUi.showFiles(pane.id)}
            />
            {#if resumed && pane.status.state === 'ready' && !pane.local}
              <div class="focus-banner" role="status">
                <MobileIcon name="alert" />
                <p>
                  <strong>Android may pause SSH while the app is in the background.</strong>
                  <span>Allow unrestricted battery use for Termru to keep sessions alive.</span>
                </p>
                <button type="button" aria-label="Dismiss" onclick={() => (resumed = false)}>
                  <MobileIcon name="x" />
                </button>
              </div>
            {/if}
          {/if}
          <div class="mobile-terminal-stack">
            {#each sessions.tabs as tab (tab.id)}
              {#each tab.panes as terminalPane (terminalPane.id)}
                {#if terminalPane.host || terminalPane.local}
                  <div
                    class="mobile-terminal"
                    hidden={tab.id !== sessions.activeId || terminalPane.id !== pane?.id}
                  >
                    <Terminal pane={terminalPane} mobile>
                      {#snippet lost()}
                        {#if terminalPane.dead || terminalPane.status.state === 'failed'}
                          <LostCard pane={terminalPane} />
                        {/if}
                      {/snippet}
                    </Terminal>
                  </div>
                {:else if terminalPane.id === pane?.id && tab.id === sessions.activeId}
                  <div class="mobile-terminal mobile-choose">
                    <h2>Choose a host</h2>
                    <p>This pane is empty. Pick the host it should connect to.</p>
                    <HostPicker
                      onpick={(host) => void connectFlow.pick(terminalPane, host)}
                      onshell={() => sessions.connectLocalPane(terminalPane)}
                    />
                    {#if hosts.hosts.length === 0}
                      <button type="button" onclick={() => route.edit(null)}>Add a host</button>
                    {/if}
                  </div>
                {/if}
              {/each}
            {/each}
          </div>
        </div>
        {#each sessions.tabs as tab (tab.id)}
          {#each tab.panes as filesPane (filesPane.id)}
            {#if filesPane.host && sessionUi.filesMounted[filesPane.id]}
              <div class="mobile-screen" hidden={sessionUi.filesPaneId !== filesPane.id}>
                <MobileFiles pane={filesPane} onterminal={() => sessionUi.hideFiles()} />
              </div>
            {/if}
          {/each}
        {/each}
      </div>
    </section>
  </main>

  {#if showNav}
    <BottomNav
      current={selectedPage}
      live={liveTabs}
      update={updates?.shouldNotify ?? false}
      onselect={(page) => route.switchRoot(page)}
    />
  {/if}
</div>

<SessionSheet onfiles={filesOfPane} />
<SessionSwitcher onshell={localShell} />
<NewSessionSheet />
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
