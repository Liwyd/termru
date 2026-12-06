<script lang="ts">
  import type { RouteId } from '../stores/route.svelte';
  import MobileIcon, { type MobileIconName } from './MobileIcon.svelte';

  /**
   * The Material 3 bottom navigation (80 dp + the gesture inset): four
   * destinations, a line icon and a label each, a champagne pill behind the
   * icon of the one that is open. Sessions carries the number of live tabs;
   * Settings carries a dot while an update waits in About (`update`).
   */
  let {
    current,
    live = 0,
    update = false,
    onselect,
  }: {
    current: RouteId;
    live?: number;
    /** A new version is waiting in Settings > About. */
    update?: boolean;
    onselect: (page: RouteId) => void;
  } = $props();

  const items: { id: RouteId; label: string; icon: MobileIconName }[] = [
    { id: 'hosts', label: 'Hosts', icon: 'server' },
    { id: 'sessions', label: 'Sessions', icon: 'term' },
    { id: 'identities', label: 'Keys', icon: 'key' },
    { id: 'preferences', label: 'Settings', icon: 'gear' },
  ];
</script>

<nav class="mobile-nav" aria-label="Termru">
  {#each items as item (item.id)}
    <button
      type="button"
      class="item"
      aria-current={current === item.id ? 'page' : undefined}
      onclick={() => onselect(item.id)}
    >
      <span class="pill">
        <MobileIcon name={item.icon} />
        {#if item.id === 'sessions' && live > 0}
          <span class="n badge" aria-hidden="true">{live}</span>
          <span class="sr-only">, {live} live</span>
        {/if}
        {#if item.id === 'preferences' && update}
          <span class="dot" aria-hidden="true"></span>
          <span class="sr-only">, update available</span>
        {/if}
      </span>
      <span class="label">{item.label}</span>
    </button>
  {/each}
</nav>

<style>
  .mobile-nav {
    display: flex;
    flex: none;
    height: calc(var(--mobile-nav-h) + var(--inset-b));
    padding-bottom: var(--inset-b);
    background: var(--termru-side);
    box-shadow: 0 -1px 0 var(--termru-line);
    z-index: 30;
  }

  .item {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    gap: var(--termru-space-4);
    min-width: 0;
    min-height: 0;
    padding: var(--termru-space-12) 0 0;
    border-radius: 0;
    background: transparent;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 400;
  }

  .pill {
    position: relative;
    display: grid;
    place-items: center;
    width: 64px;
    height: 32px;
  }

  /* The indicator grows from the middle, the way the Material bar does. */
  .pill::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 16px;
    background: color-mix(in srgb, var(--termru-accent) 18%, transparent);
    opacity: 0;
    transform: scaleX(0.4);
    transition:
      transform var(--motion-nav) var(--ease-out),
      opacity var(--motion-nav) var(--ease-out);
  }

  .pill :global(.mobile-icon) {
    position: relative;
  }

  .item[aria-current='page'] {
    color: var(--termru-text);
    font-weight: 600;
  }

  .item[aria-current='page'] .pill {
    color: var(--termru-accent-text);
  }

  .item[aria-current='page'] .pill::before {
    opacity: 1;
    transform: none;
  }

  .dot {
    position: absolute;
    top: 0;
    left: calc(50% + 6px);
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--termru-accent);
    box-shadow: 0 0 0 2px var(--termru-side);
  }

  .badge {
    position: absolute;
    top: -6px;
    left: calc(50% + 2px);
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 10px;
    background: var(--termru-live-text);
    color: var(--termru-accent-ink);
    box-shadow: 0 0 0 2px var(--termru-side);
    font-size: 13px;
    line-height: 20px;
    font-weight: 600;
    text-align: center;
  }
</style>
