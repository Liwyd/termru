<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * A root page of the Android shell: a 56 dp bar that stays, and under it a
   * large title that scrolls away. Once the title is out of sight the bar
   * shows it as a small title, so the page never loses its name.
   *
   * The bar draws under the status bar (`--inset-t`); the page scrolls inside
   * `.scroller`, the one scroll container of the page.
   */
  let {
    title,
    subtitle,
    actions,
    children,
    fab = false,
    label,
  }: {
    title: string;
    /** The line under the large title (a count, a live dot). */
    subtitle?: Snippet;
    /** The trailing icon buttons of the bar. */
    actions?: Snippet;
    children: Snippet;
    /** Leave room under the content for the extended button. */
    fab?: boolean;
    label?: string;
  } = $props();

  const uid = $props.id();
  let collapsed = $state(false);

  function scrolled(event: Event): void {
    collapsed = (event.currentTarget as HTMLElement).scrollTop > 40;
  }
</script>

<section class="mobile-frame" aria-labelledby="{uid}-title" aria-label={label}>
  <div class="scroller" class:fab onscroll={scrolled}>
    <div class="bar" class:collapsed>
      <span class="small" aria-hidden="true">{title}</span>
      <div class="acts">{@render actions?.()}</div>
    </div>
    <header class="large">
      <h1 id="{uid}-title">{title}</h1>
      {#if subtitle}<div class="sub">{@render subtitle()}</div>{/if}
    </header>
    {@render children()}
  </div>
</section>

<style>
  .mobile-frame {
    height: 100%;
    min-height: 0;
  }

  .scroller {
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-bottom: var(--termru-space-24);
  }

  .scroller.fab {
    padding-bottom: 104px;
  }

  .bar {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: calc(56px + var(--inset-t));
    padding: var(--inset-t) var(--termru-space-4) 0 var(--termru-space-16);
    background: var(--termru-base);
    box-shadow: 0 1px 0 transparent;
    transition: box-shadow var(--motion-nav) var(--ease-out);
  }

  .bar.collapsed {
    box-shadow: 0 1px 0 var(--termru-line);
  }

  .small {
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    opacity: 0;
    transform: translateY(4px);
    transition:
      opacity var(--motion-nav) var(--ease-out),
      transform var(--motion-nav) var(--ease-out);
  }

  .bar.collapsed .small {
    opacity: 1;
    transform: none;
  }

  .acts {
    display: flex;
    align-items: center;
    margin-left: auto;
  }

  /* The large title takes back the 8 px the 56 dp bar has above its icons. */
  .large {
    margin-top: calc(var(--termru-space-8) * -1);
    padding: 0 var(--termru-space-16);
  }

  .sub {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    margin-top: var(--termru-space-4);
    min-height: 16px;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }
</style>
