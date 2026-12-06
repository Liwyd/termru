<script lang="ts">
  import { onMount } from 'svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { api } from '../ipc';
  import { openUrl } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { network } from '../stores/network.svelte';
  import { defaultPrefs, prefs } from '../stores/prefs.svelte';
  import { route } from '../stores/route.svelte';
  import { sync } from '../stores/sync.svelte';
  import { PRIVACY_POLICY_URL } from './links';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import { settingsUi } from './settings-ui.svelte';
  import { settingsSummaries, syncLine } from './settings-view';

  /**
   * The Settings list (Android grouped list): Account & Sync with its live
   * status, the Library, the four pages of preferences, Privacy and About. Each
   * row opens a page of its own; the privacy policy opens in the browser.
   * "Restore defaults" sits under the list, with its own question.
   */
  let version = $state('');
  let now = $state(Date.now());
  let restoreOpen = $state(false);

  onMount(() => {
    void api
      .appInfo()
      .then((info) => (version = info.version))
      .catch(() => {});
    // "Synced 2 min ago" stays true.
    const tick = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(tick);
  });

  const line = $derived(
    syncLine(
      sync.status,
      { busy: sync.busy, online: network.online, conflicts: sync.conflictCount },
      now,
    ),
  );
  const summary = $derived(
    settingsSummaries(prefs.prefs, { folders: hosts.groups.length, hosts: hosts.hosts.length }),
  );
  const status = $derived(
    line.tone === 'ok'
      ? ('live' as const)
      : line.tone === 'failed'
        ? ('err' as const)
        : line.tone === 'attention' || line.tone === 'offline'
          ? ('warn' as const)
          : undefined,
  );

  async function restore(): Promise<void> {
    restoreOpen = false;
    try {
      const defaults = defaultPrefs();
      // The desktop shortcuts that arrived through sync are not an Android setting.
      defaults.keybindings = { ...prefs.prefs.keybindings };
      await prefs.update(defaults);
      notify({ key: 'prefs.restored' });
    } catch (err) {
      await prefs.load();
      notify({ key: 'prefs.save-failed', values: { detail: errorMessage(err) } });
    }
  }

  const distribution = import.meta.env.VITE_TERMRU_DISTRIBUTION === 'play' ? ' · Google Play' : '';
</script>

<PageFrame title="Settings">
  <section class="m-group top" aria-label="Account and library">
    <div class="m-card">
      <SettingsRow
        icon="cloud"
        title="Account & Sync"
        sub={line.row}
        {status}
        chevron
        onclick={() => route.go('sync')}
      />
      <SettingsRow
        icon="folder"
        title="Library"
        sub={summary.library}
        chevron
        onclick={() => route.go('folders')}
      />
    </div>
  </section>

  <section class="m-group" aria-label="Preferences">
    <div class="m-card">
      <SettingsRow
        icon="palette"
        title="Appearance"
        sub={summary.appearance}
        chevron
        onclick={() => settingsUi.open('appearance')}
      />
      <SettingsRow
        icon="term"
        title="Terminal"
        sub={summary.terminal}
        chevron
        onclick={() => settingsUi.open('terminal')}
      />
      <SettingsRow
        icon="keyboard"
        title="Keyboard"
        sub={summary.keyboard}
        chevron
        onclick={() => settingsUi.open('keyboard')}
      />
      <SettingsRow
        icon="access"
        title="Motion & accessibility"
        sub={summary.motion}
        chevron
        onclick={() => settingsUi.open('motion')}
      />
    </div>
  </section>

  <section class="m-group" aria-label="Privacy and about">
    <div class="m-card">
      <SettingsRow
        icon="shield"
        title="Privacy"
        sub="Privacy policy"
        external
        onclick={() => void openUrl(PRIVACY_POLICY_URL).catch(() => {})}
      />
      <SettingsRow
        icon="info"
        title="About"
        sub={version ? `Version ${version} · Licenses · Source` : 'Licenses · Source'}
        chevron
        onclick={() => settingsUi.open('about')}
      />
    </div>
  </section>

  <div class="restore">
    <button type="button" class="m-textbtn" onclick={() => (restoreOpen = true)}>
      Restore defaults
    </button>
  </div>
  <p class="m-footnote">{version ? `Termru ${version}` : 'Termru'}{distribution}</p>
</PageFrame>

<SessionDialog
  open={restoreOpen}
  title="Restore default preferences?"
  description="Font, theme, cursor, scrollback, notices and accessibility go back to their defaults. Hosts, keys and your account are not touched."
  onclose={() => (restoreOpen = false)}
>
  {#snippet actions()}
    <button type="button" class="primary" data-autofocus onclick={() => (restoreOpen = false)}>
      Cancel
    </button>
    <button type="button" class="danger-outline" onclick={() => void restore()}>
      Restore defaults
    </button>
  {/snippet}
</SessionDialog>

<style>
  .restore {
    display: flex;
    justify-content: center;
    margin-top: var(--termru-space-8);
  }
</style>
