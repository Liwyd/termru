<script lang="ts">
  import PreferencesPage from '../pages/PreferencesPage.svelte';
  import SyncPage from '../pages/SyncPage.svelte';
  import { route } from '../stores/route.svelte';
  import MobileLibrary from './MobileLibrary.svelte';

  const sections = [
    { id: 'folders', name: 'Library' },
    { id: 'preferences', name: 'Preferences' },
    { id: 'sync', name: 'Sync' },
  ] as const;
</script>

<div class="mobile-settings">
  <nav class="mobile-tabs" aria-label="Settings">
    {#each sections as section (section.id)}
      <button
        type="button"
        aria-current={route.route === section.id ? 'page' : undefined}
        onclick={() => route.go(section.id, { replace: true })}
      >
        {section.name}
      </button>
    {/each}
  </nav>
  <div class="settings-screen">
    {#if route.route === 'folders'}
      <MobileLibrary />
    {:else if route.route === 'sync'}
      <SyncPage />
    {:else}
      <PreferencesPage mobile />
    {/if}
  </div>
</div>

<style>
  .mobile-settings,
  .settings-screen {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .settings-screen {
    flex: 1;
    min-width: 0;
    container: stage / inline-size;
    overflow: auto;
  }
  .mobile-tabs button {
    flex: 1;
  }
</style>
