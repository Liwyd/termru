<script lang="ts">
  import MobileIcon, { type MobileIconName } from './MobileIcon.svelte';

  /**
   * The extended button of a page ("New host", "New session", "Upload"): 56 dp
   * tall, a 20 px corner, champagne, in the bottom right corner of the page it
   * sits in (the nearest positioned ancestor).
   *
   * A snackbar takes the same corner: `Toasts` reports its height as
   * `--snackbar-lift` and the button rides above it, so the two never overlap.
   * `inset` adds the gesture bar for a page that has no bottom navigation.
   */
  let {
    label,
    icon = 'plus',
    inset = false,
    disabled = false,
    onclick,
  }: {
    label: string;
    icon?: MobileIconName;
    inset?: boolean;
    disabled?: boolean;
    onclick: () => void;
  } = $props();
</script>

<button type="button" class="mobile-fab" class:inset {disabled} {onclick}>
  <MobileIcon name={icon} />{label}
</button>

<style>
  .mobile-fab {
    position: absolute;
    right: var(--termru-space-16);
    bottom: var(--termru-space-16);
    z-index: 25;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    height: 56px;
    min-height: 56px;
    padding: 0 var(--termru-space-20) 0 var(--termru-space-16);
    border-radius: 20px;
    background: var(--termru-primary-fill);
    color: var(--termru-accent-ink);
    box-shadow:
      var(--termru-primary-edge),
      0 10px 28px -6px rgba(0, 0, 0, 0.45);
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
    transform: translateY(calc(var(--snackbar-lift, 0px) * -1));
    transition:
      transform var(--motion-nav) var(--ease-out),
      opacity var(--motion-nav) var(--ease-out);
  }

  .mobile-fab.inset {
    bottom: calc(var(--termru-space-16) + var(--inset-b));
  }

  :global(:root[data-theme='light']) .mobile-fab {
    box-shadow: var(--termru-primary-edge);
  }

  .mobile-fab:disabled {
    opacity: 0.55;
  }
</style>
