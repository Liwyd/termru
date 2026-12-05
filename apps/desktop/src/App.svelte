<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from './lib/ipc';
  import { listen, windowLabel } from './lib/ipc-backend';
  import {
    DOCK_MIME,
    dockTransport,
    isDockToken,
    POINTER_DROP,
    rejectDock,
    type DockPointer,
  } from './lib/window-docking';
  import { palette } from './lib/stores/palette.svelte';
  import { buildPaletteEntries } from './lib/palette-entries';
  import { matchBinding, type CommandId } from './lib/keybindings';
  import { shortcutAllowed } from './lib/shortcut-guard';
  import { chrome } from './lib/stores/chrome.svelte';
  import { connectFlow } from './lib/stores/connect.svelte';
  import { execApproval } from './lib/stores/exec-approval.svelte';
  import { errorMessage, hosts } from './lib/stores/hosts.svelte';
  import { intents } from './lib/stores/intents.svelte';
  import { prefs } from './lib/stores/prefs.svelte';
  import { route } from './lib/stores/route.svelte';
  import { sessions } from './lib/stores/sessions.svelte';
  import { shortcuts } from './lib/stores/shortcuts.svelte';
  import { sshImport } from './lib/stores/ssh-import.svelte';
  import { startLocalTerminal } from './lib/stores/new-session';
  import { sync } from './lib/stores/sync.svelte';
  import { terminalUi } from './lib/stores/terminal-ui.svelte';
  import { notify, notices } from './lib/notify.svelte';
  import AppShell from './lib/components/AppShell.svelte';
  import CommandPalette from './lib/components/CommandPalette.svelte';
  import ConnectDialog from './lib/components/ConnectDialog.svelte';
  import ExecApprovalDialog from './lib/components/ExecApprovalDialog.svelte';
  import SshImportDialog from './lib/components/SshImportDialog.svelte';
  import AuthPromptDialog from './lib/components/AuthPromptDialog.svelte';
  import HostKeyDialog from './lib/components/HostKeyDialog.svelte';
  import Toasts from './lib/components/Toasts.svelte';
  import UpdatePanel from './lib/components/UpdatePanel.svelte';
  import FoldersPage from './lib/pages/FoldersPage.svelte';
  import HostEditPage from './lib/pages/HostEditPage.svelte';
  import HostsPage from './lib/pages/HostsPage.svelte';
  import IdentitiesPage from './lib/pages/IdentitiesPage.svelte';
  import PreferencesPage from './lib/pages/PreferencesPage.svelte';
  import SessionsPage from './lib/pages/SessionsPage.svelte';
  import SyncPage from './lib/pages/SyncPage.svelte';
  import type { Host, ThemePreference } from './lib/types';

  // Apply the preferred theme to the document (design tokens follow it).
  // The motion and focus preferences drive the token overrides of Doc B.05
  // and the high-visibility focus ring.
  $effect(() => {
    const theme = prefs.prefs.theme;
    document.documentElement.dataset.theme = theme === 'system' ? '' : theme;
    document.documentElement.dataset.reducedMotion = prefs.prefs.reduced_motion;
    document.documentElement.dataset.focusVisibility = prefs.prefs.focus_visibility ? 'on' : '';
  });

  // The page the user is on is part of the saved layout: save it on
  // navigation too, not only when the tabs change.
  $effect(() => {
    void route.route;
    sessions.scheduleLayoutSave();
  });

  const nativeLabel = windowLabel();

  onMount(() => {
    const query = new URLSearchParams(window.location.search);
    const dock = query.get('dock');
    const attachId = query.get('attach');
    if (nativeLabel?.startsWith('session-')) sessions.windowLabel = nativeLabel;
    if (isDockToken(dock) && nativeLabel === `session-${dock}`) route.go('sessions');
    void dockTransport();
    void (async () => {
      // The preferences come first: the settings page copies them when it
      // opens, and a slow load would show the defaults.
      await prefs.load();
      await hosts.load();
      // A window opened for a moved session attaches to it instead of
      // restoring the saved layout. It never owns the saved layout.
      if (isDockToken(dock) && nativeLabel === `session-${dock}`) {
        const moved = await sessions.receiveWindowDock(dock, { kind: 'strip' });
        if (!moved) await api.windowClose(nativeLabel).catch(() => {});
        return;
      }
      if (attachId) {
        sessions.windowLabel = `session-${attachId}`;
        await attachToSession(attachId);
        return;
      }
      // Restored tabs reference hosts, so the layout is restored after them.
      await sessions.restoreLayout();
    })();
    void sync.load();

    // The button of a notice that offers one (a failed sync can be retried).
    notices.setActions({
      'retry-sync': () => void sync.syncNow(),
      // The notice is about a host: the review opens on that host.
      'review-host-exec': (hostId) => {
        if (hostId) void execApproval.show(hostId);
      },
    });

    // The backend applied a sync (pulled records): the local copies are
    // stale until they are read again.
    let unlistenSync: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;
    let disposed = false;
    void listen('sync-applied', () => void sync.reloadApplied()).then((fn) => {
      if (disposed) fn();
      else unlistenSync = fn;
    });

    if (nativeLabel) {
      void listen<DockPointer>(POINTER_DROP, ({ payload }) => {
        if (route.route !== 'sessions' && isDockToken(payload.token))
          void rejectDock(payload.token);
      })
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlistenDrop = unlisten;
        })
        .catch(() => {});
    }
    const onOtherPageDrop = (event: DragEvent) => {
      if (route.route === 'sessions' || !event.dataTransfer?.types.includes(DOCK_MIME)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (event.type !== 'drop') return;
      const token = event.dataTransfer.getData(DOCK_MIME);
      if (isDockToken(token)) void rejectDock(token);
    };
    window.addEventListener('dragover', onOtherPageDrop);
    window.addEventListener('drop', onOtherPageDrop);

    const onKeyDown = (event: KeyboardEvent) => {
      // The palette owns the keyboard while it is open.
      if (palette.open) return;
      // So does the recorder of a new keybinding.
      if (shortcuts.recording !== null) return;
      // The user's overrides are applied on top of the defaults.
      const binding = matchBinding(event, prefs.prefs.keybindings);
      if (!binding) return;
      // A dialog or a text field owns the keys it needs.
      if (!shortcutAllowed(event, binding.commandId)) return;
      event.preventDefault();
      runCommand(binding.commandId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      disposed = true;
      unlistenSync?.();
      unlistenDrop?.();
      window.removeEventListener('dragover', onOtherPageDrop);
      window.removeEventListener('drop', onOtherPageDrop);
      window.removeEventListener('keydown', onKeyDown);
    };
  });

  /** Applies new preferences; a refusal of the store is shown, not swallowed. */
  async function updatePrefs(next: typeof prefs.prefs): Promise<void> {
    try {
      await prefs.update(next);
    } catch (err) {
      notify({ key: 'prefs.save-failed', values: { detail: errorMessage(err) } });
    }
  }

  /** Runs a command from the registry (keyboard or palette). */
  function runCommand(id: CommandId): void {
    const active = sessions.active;
    switch (id) {
      case 'palette.open':
        openPalette();
        break;
      case 'tab.new':
        openPalette('hosts');
        break;
      case 'tab.newLocal':
        startLocalTerminal();
        break;
      case 'tab.close':
        // A tab with a live session asks before it goes.
        if (active) sessions.requestClose(active);
        break;
      case 'tab.next':
        sessions.cycleActive(1);
        break;
      case 'tab.previous':
        sessions.cycleActive(-1);
        break;
      case 'tab.duplicate':
        if (active) sessions.duplicate(active);
        break;
      case 'tab.detach':
        if (active) void sessions.moveToNewWindow(active);
        break;
      case 'host.new':
        route.edit(null);
        break;
      case 'host.search':
        // The page may not exist yet: the hosts page consumes the request
        // when it mounts (or at once when it is already there).
        hosts.searchFocus = true;
        if (route.route !== 'hosts') route.go('hosts');
        break;
      case 'view.toggleTheme': {
        // From "system" the toggle goes to the opposite of what is shown.
        const next = prefs.isDark ? 'light' : 'dark';
        void updatePrefs({ ...prefs.prefs, theme: next });
        break;
      }
      case 'view.toggleSidebar':
        chrome.toggleSidebar();
        break;
      case 'view.toggleInspector':
        // The inspector belongs to the hosts page: show it there.
        if (route.route !== 'hosts') route.go('hosts');
        chrome.toggleInspector();
        break;
      case 'host.import':
        void sshImport.show();
        break;
      case 'folder.new':
        // The page may not exist yet: it consumes the request when it mounts.
        intents.request({ kind: 'new-folder' });
        route.go('folders');
        break;
      case 'identity.new':
        intents.request({ kind: 'new-identity' });
        route.go('identities');
        break;
      case 'sync.now':
        void sync.syncNow();
        break;
      case 'pane.find': {
        const pane = sessions.activePane;
        if (!pane) break;
        route.go('sessions');
        terminalUi.openSearch(pane.id);
        break;
      }
      case 'view.increaseFont': {
        const size = Math.min(72, prefs.prefs.terminal.font_size + 1);
        void updatePrefs({
          ...prefs.prefs,
          terminal: { ...prefs.prefs.terminal, font_size: size },
        });
        break;
      }
      case 'view.decreaseFont': {
        const size = Math.max(6, prefs.prefs.terminal.font_size - 1);
        void updatePrefs({
          ...prefs.prefs,
          terminal: { ...prefs.prefs.terminal, font_size: size },
        });
        break;
      }
      case 'sync.open':
        route.go('sync');
        break;
      case 'settings.open':
        route.go('preferences');
        break;
      case 'route.hosts':
        route.go('hosts');
        break;
      case 'route.sessions':
        route.go('sessions');
        break;
      case 'route.folders':
        route.go('folders');
        break;
      case 'route.identities':
        route.go('identities');
        break;
      case 'route.sync':
        route.go('sync');
        break;
      case 'route.preferences':
        route.go('preferences');
        break;
      case 'pane.splitRight':
        sessions.splitActive('columns');
        break;
      case 'pane.splitDown':
        sessions.splitActive('rows');
        break;
      case 'pane.close': {
        const pane = sessions.activePane;
        if (pane) sessions.requestClosePane(pane);
        break;
      }
      case 'pane.next':
        sessions.cyclePane(1);
        break;
      case 'pane.previous':
        sessions.cyclePane(-1);
        break;
    }
  }

  /** Opens the command palette: the running sessions, the hosts, the pages and the actions. */
  function openPalette(scope: 'all' | 'hosts' = 'all'): void {
    const entries = buildPaletteEntries({
      run: runCommand,
      connect: (host) => void connectFlow.request(host),
      openRunning: openHost,
      showFiles: (pane) => {
        route.go('sessions');
        sessions.toggleFiles(pane);
      },
      setTheme: (theme: ThemePreference) => void updatePrefs({ ...prefs.prefs, theme }),
    });
    // "New tab" asks for a host: the palette with the hosts only, all of them in the list.
    palette.show(
      scope === 'hosts'
        ? entries
            .filter((entry) => entry.id.startsWith('host:'))
            .map((entry) => ({ ...entry, searchOnly: false }))
        : entries,
    );
  }

  /** Attaches this window to a session that another window moved here. */
  async function attachToSession(sessionId: string): Promise<void> {
    try {
      const sessions_ = await api.sessionList();
      const info = sessions_.find((entry) => entry.id === sessionId);
      if (!info) {
        notify({ key: 'session.unavailable' });
        return;
      }
      // A shell on this computer has no host: its window shows the shell.
      if (info.local) {
        sessions.attachLocalTab(sessionId, info.shell ?? null);
        route.go('sessions');
        return;
      }
      const host = hosts.hosts.find((entry) => entry.id === info.host_id);
      if (!host) {
        notify({ key: 'session.host-missing' });
        return;
      }
      sessions.attachTab(sessionId, host);
      route.go('sessions');
    } catch (err) {
      notify({ key: 'session.attach-failed', values: { detail: errorMessage(err) } });
    }
  }

  /** The "Open" row action: jumps to the running session of a host. */
  function openHost(host: Host): void {
    for (const tab of sessions.tabs) {
      const pane = tab.panes.find((entry) => entry.host?.id === host.id);
      if (pane) {
        sessions.focusPane(pane);
        break;
      }
    }
    route.go('sessions');
  }
</script>

<AppShell onpalette={() => openPalette()}>
  {#if !nativeLabel || nativeLabel === 'main'}
    <UpdatePanel mode="banner" />
  {/if}
  {#if route.route === 'hosts'}
    <HostsPage onconnect={(host) => void connectFlow.request(host)} onopen={openHost} />
  {:else if route.route === 'sessions'}
    <SessionsPage />
  {:else if route.route === 'folders'}
    <FoldersPage />
  {:else if route.route === 'identities'}
    <IdentitiesPage />
  {:else if route.route === 'sync'}
    <SyncPage />
  {:else if route.route === 'preferences'}
    <PreferencesPage />
  {:else if route.route === 'host-edit'}
    <HostEditPage />
  {/if}
</AppShell>

<ConnectDialog
  request={connectFlow.pending}
  oncancel={() => connectFlow.cancel()}
  onsubmit={(secrets, remember, hops) => connectFlow.submit(secrets, remember, hops)}
/>

<HostKeyDialog />
<ExecApprovalDialog />
<SshImportDialog />
<AuthPromptDialog />
<CommandPalette />
<Toasts />

{#if hosts.error}
  <p class="sr-only" role="status">{hosts.error}</p>
{/if}

<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }
</style>
