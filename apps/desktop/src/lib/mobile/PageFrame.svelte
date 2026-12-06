<script lang="ts">
  import type { Snippet } from 'svelte';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * A root page of the Android shell: a 56 dp bar that stays, and under it a
   * large title that scrolls away. Once the title is out of sight the bar
   * shows it as a small title, so the page never loses its name.
   *
   * A page one level down (a settings page, the host editor) passes `back`: the
   * bar then starts with a back arrow (or a ✕), carries the title as a small
   * title for good, and there is no large title. `footer` is a block that rests
   * on the bottom edge (a sticky "Save" button): it stays in view while the
   * page scrolls, and sits right above the keyboard (the activity resizes the
   * WebView for it).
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
    back,
    backLabel = 'Back',
    backIcon = 'arrow-l',
    footer,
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
    /** Makes this a page one level down: the arrow's action (history back, a guarded close). */
    back?: () => void;
    backLabel?: string;
    backIcon?: 'arrow-l' | 'x';
    /** A block pinned to the bottom edge (needs `back`). */
    footer?: Snippet;
  } = $props();

  const uid = $props.id();
  let collapsed = $state(false);

  function scrolled(event: Event): void {
    collapsed = (event.currentTarget as HTMLElement).scrollTop > 40;
  }
</script>

<section
  class="mobile-frame"
  class:nested={back !== undefined}
  aria-labelledby="{uid}-title"
  aria-label={label}
>
  <div class="scroller" class:fab class:nested={back !== undefined} onscroll={scrolled}>
    <div class="bar" class:collapsed class:nested={back !== undefined}>
      {#if back}
        <button type="button" class="nav" aria-label={backLabel} onclick={back}>
          <MobileIcon name={backIcon} />
        </button>
        <h1 id="{uid}-title" class="title">{title}</h1>
      {:else}
        <span class="small" aria-hidden="true">{title}</span>
      {/if}
      <div class="acts">{@render actions?.()}</div>
    </div>
    {#if back}
      <div class="content">{@render children()}</div>
      {#if footer}<div class="foot">{@render footer()}</div>{/if}
    {:else}
      <header class="large">
        <h1 id="{uid}-title">{title}</h1>
        {#if subtitle}<div class="sub">{@render subtitle()}</div>{/if}
      </header>
      {@render children()}
    {/if}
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

  /* A page one level down: back arrow, small title, no large one. */
  .mobile-frame.nested {
    animation: sub-in var(--motion-nav) var(--ease-out);
  }

  @keyframes sub-in {
    from {
      opacity: 0;
      transform: translateX(16px);
    }
  }

  .scroller.nested {
    display: flex;
    flex-direction: column;
    padding-bottom: 0;
  }

  .bar.nested {
    justify-content: flex-start;
    gap: var(--termru-space-4);
    padding-left: var(--termru-space-4);
  }

  .bar .nav {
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

  .bar .title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    letter-spacing: 0;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .content {
    flex: 1 0 auto;
    padding-bottom: var(--termru-space-24);
  }

  .foot {
    position: sticky;
    bottom: 0;
    z-index: 5;
    flex: none;
    padding: var(--termru-space-32) var(--termru-space-16)
      max(var(--termru-space-16), var(--inset-b));
    background: linear-gradient(to bottom, transparent, var(--termru-base) 40%);
    pointer-events: none;
  }

  .foot > :global(*) {
    pointer-events: auto;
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
