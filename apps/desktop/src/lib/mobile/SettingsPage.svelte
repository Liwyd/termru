<script lang="ts">
  import AboutPage from './AboutPage.svelte';
  import AppearancePage from './AppearancePage.svelte';
  import KeyboardPage from './KeyboardPage.svelte';
  import MotionPage from './MotionPage.svelte';
  import SettingsRoot from './SettingsRoot.svelte';
  import TerminalPage from './TerminalPage.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /**
   * Settings: the list, and over it the page that was opened from it. The list
   * stays mounted underneath (it keeps its scroll position and what it shows),
   * and is inert while a page covers it.
   */
  const page = $derived(settingsUi.page);
</script>

<div class="stack">
  <div class="root" inert={page !== null} aria-hidden={page !== null ? 'true' : undefined}>
    <SettingsRoot />
  </div>
  {#if page}
    <div class="over">
      {#if page === 'appearance'}
        <AppearancePage />
      {:else if page === 'terminal'}
        <TerminalPage />
      {:else if page === 'keyboard'}
        <KeyboardPage />
      {:else if page === 'motion'}
        <MotionPage />
      {:else}
        <AboutPage />
      {/if}
    </div>
  {/if}
</div>

<style>
  .stack {
    position: relative;
    height: 100%;
    min-height: 0;
  }

  .root,
  .over {
    height: 100%;
    min-height: 0;
  }

  /* A stacking context of its own: the sticky bar of the list must not rise over the page. */
  .root {
    position: relative;
    z-index: 0;
  }

  .over {
    position: absolute;
    inset: 0;
    z-index: 4;
    background: var(--termru-base);
  }
</style>
