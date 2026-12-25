<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import { api } from '../ipc';
  import { openUrl } from '../ipc-backend';
  import { isAndroidShell } from '../platform';
  import { PRIVACY_POLICY_URL, SOURCE_URL } from './links';
  import { LICENSES, loadLicense, type License } from './licenses';
  import MobileIcon from './MobileIcon.svelte';
  import { openMyket, type MyketAction } from './myket';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /**
   * About: the version, the update section (the one place updates show on
   * Android; absent from the Google Play build, which Play updates itself), the
   * licenses that ship in the APK, the source and the privacy policy.
   */
  // Read where it is used so the bundler can drop the updater from the Play build.
  const play = import.meta.env.VITE_TERMRU_DISTRIBUTION === 'play';
  const myket = import.meta.env.VITE_TERMRU_DISTRIBUTION === 'myket';
  // The update panel is a separate module that only a self-updating build loads.
  let UpdatePanel = $state.raw<Component | null>(null);
  if (!play && !myket) {
    void import('../components/UpdatePanel.svelte').then(
      (module) => (UpdatePanel = module.default),
    );
  }

  let version = $state('');
  let name = $state('');
  let infoFailed = $state(false);
  let licensesOpen = $state(false);
  let marketError = $state(false);
  /** The license whose text is open in the sheet. */
  let shown = $state<License['file'] | null>(null);

  onMount(() => {
    const unavailable = () => (marketError = true);
    window.addEventListener('termru-market-unavailable', unavailable);
    void api
      .appInfo()
      .then((info) => {
        version = info.version;
        name = info.name;
      })
      .catch(() => (infoFailed = true));
    return () => window.removeEventListener('termru-market-unavailable', unavailable);
  });

  const text = $derived(shown ? loadLicense(shown) : null);

  function openExternal(url: string): void {
    void openUrl(url).catch(() => {});
  }

  function launchMyket(action: MyketAction): void {
    marketError = !openMyket(action);
  }

  function toggle(file: License['file']): void {
    shown = shown === file ? null : file;
  }
</script>

<PageFrame title="About" back={() => settingsUi.close()}>
  <section class="m-group" aria-labelledby="ab-app">
    <h2 class="m-lbl" id="ab-app">Termru</h2>
    <div class="m-card">
      <SettingsRow compact title="Version" value={version || (infoFailed ? 'Unknown' : '…')} />
      {#if name}<SettingsRow compact title="Build" value={name} />{/if}
    </div>
  </section>

  {#if isAndroidShell() && !play}
    <section class="m-group" aria-labelledby="ab-myket">
      <h2 class="m-lbl" id="ab-myket">Myket</h2>
      <div class="m-card">
        <SettingsRow
          icon="ext"
          title="Open in Myket"
          external
          onclick={() => launchMyket('details')}
        />
        <SettingsRow
          icon="star"
          title="Rate and review in Myket"
          external
          onclick={() => launchMyket('comment')}
        />
        <SettingsRow
          icon="refresh"
          title="Check for updates in Myket"
          external
          onclick={() => launchMyket('check-update')}
        />
      </div>
      {#if marketError}
        <p role="alert">Could not open Myket. Install or enable the Myket app and try again.</p>
      {/if}
    </section>
  {/if}

  <section class="m-group" aria-labelledby="ab-updates">
    <h2 class="m-lbl" id="ab-updates">Updates</h2>
    {#if play || myket}
      <div class="m-card">
        {#if myket}
          <SettingsRow
            icon="shield-check"
            title="Updates are delivered by Myket"
            sub="Open Myket to see whether a new version is available."
            wrap
          />
        {:else}
          <SettingsRow
            icon="shield-check"
            title="Updates are delivered by Google Play"
            sub="Open Google Play to see whether a new version is available."
            wrap
          />
        {/if}
      </div>
    {:else}
      <div class="m-card updates">
        {#if UpdatePanel}<UpdatePanel />{/if}
      </div>
    {/if}
  </section>

  <section class="m-group" aria-labelledby="ab-legal">
    <h2 class="m-lbl" id="ab-legal">Legal and source</h2>
    <div class="m-card">
      <SettingsRow
        icon="book"
        title="Licenses"
        sub="Termru, Geist, IBM Plex Mono"
        chevron
        onclick={() => (licensesOpen = true)}
      />
      <SettingsRow
        icon="code"
        title="Source code"
        sub="github.com/Liwyd/termru"
        external
        onclick={() => openExternal(SOURCE_URL)}
      />
      <SettingsRow
        icon="shield"
        title="Privacy policy"
        sub="How Termru handles your data"
        external
        onclick={() => openExternal(PRIVACY_POLICY_URL)}
      />
    </div>
  </section>
</PageFrame>

<BottomSheet
  open={licensesOpen}
  onclose={() => {
    licensesOpen = false;
    shown = null;
  }}
  title="Licenses"
  description="The licenses that ship with this app."
>
  <ul class="sheet-rows">
    {#each LICENSES as license (license.file)}
      <li>
        <button
          type="button"
          class="sheet-row"
          aria-expanded={shown === license.file}
          onclick={() => toggle(license.file)}
        >
          <span class="grow">
            {license.title}
            <span class="sub">{license.kind}</span>
          </span>
          <span class="chev" class:open={shown === license.file}>
            <MobileIcon name="chev-d" />
          </span>
        </button>
        {#if shown === license.file}
          <!-- A scrolling region must take the keyboard: the text is long. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <pre class="license" tabindex="0" aria-label="{license.title} license text">{text ??
              'The license text is not available outside the Android app. It is in the LICENSE file of the source code.'}</pre>
        {/if}
      </li>
    {/each}
  </ul>
</BottomSheet>

<style>
  .updates {
    padding: var(--termru-space-16);
  }

  /* The updater is shared with the desktop: here its buttons are thumb-sized. */
  .updates :global(.update-panel) {
    padding: 0;
    gap: var(--termru-space-12);
    font-size: 15px;
    line-height: 20px;
  }

  .updates :global(.update-panel button) {
    min-height: 48px;
    padding: 0 var(--termru-space-16);
    border: 0;
    border-radius: 16px;
    background: var(--termru-raised-2);
    box-shadow: inset 0 0 0 1px var(--termru-border);
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .updates :global(.update-panel button.primary) {
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .chev {
    display: flex;
    color: var(--termru-text-3);
    transition: transform var(--motion-nav) var(--ease-out);
  }

  .chev.open {
    transform: rotate(180deg);
  }

  .license {
    max-height: 40vh;
    margin: 0 0 var(--termru-space-8);
    padding: var(--termru-space-12);
    overflow: auto;
    border-radius: 12px;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
