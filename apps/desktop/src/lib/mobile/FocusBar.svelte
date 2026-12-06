<script lang="ts">
  import type { Snippet } from 'svelte';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * The slim top bar of the session screens (the terminal and its files): a
   * 56 dp row under the status bar with the back arrow, a two-line title and
   * the actions. The bottom navigation is not there while a session is open,
   * so the arrow is the way out.
   */
  let {
    back,
    onback,
    title,
    actions,
  }: {
    /** The accessible name of the arrow (where it goes). */
    back: string;
    onback: () => void;
    /** The two lines: a name and what is under it. */
    title: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<header class="bar">
  <button type="button" class="icon" aria-label={back} onclick={onback}>
    <MobileIcon name="arrow-l" />
  </button>
  <div class="titles">{@render title()}</div>
  <div class="acts">{@render actions?.()}</div>
</header>

<style>
  .bar {
    position: relative;
    z-index: 5;
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-4);
    min-height: calc(56px + var(--inset-t));
    padding: var(--inset-t) var(--termru-space-4) 0;
    background: var(--termru-side);
    box-shadow: 0 1px 0 var(--termru-line);
  }

  .titles {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  .acts {
    display: flex;
    align-items: center;
  }

  .bar :global(.icon) {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text);
  }
</style>
