<script lang="ts">
  import { lastInputWasKeyboard } from '../input-modality';
  import { notices, type ActiveNotice } from '../notify.svelte';
  import Icon, { type IconName } from './Icon.svelte';

  /**
   * The one adapter that draws notices (Doc C.03): a fixed viewport at the
   * top right, below the title bar and the navigation, outside the route
   * outlet. It holds no policy; `notify.svelte.ts` decides what is shown.
   *
   * A failure or a warning is `role="alert"`, everything else
   * `role="status"`. Nothing takes the focus: the action and the dismiss
   * button are reachable with Tab, in the order the notices appear. The
   * timer of a notice waits while the pointer or the keyboard focus is on it.
   *
   * `mobile` (the Android shell) draws the same list as snackbars: full width
   * above the bottom navigation, 56 px tall, a jade check for a success.
   */
  let { mobile = false }: { mobile?: boolean } = $props();

  // The extended button of a page rides above the snackbars: report how tall
  // the stack is (`--snackbar-lift`, read by `mobile/Fab.svelte`).
  let viewport = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!mobile || !viewport || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const node = viewport;
    const report = () => {
      const height = node.offsetHeight;
      root.style.setProperty('--snackbar-lift', height > 0 ? `${height + 8}px` : '0px');
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--snackbar-lift');
    };
  });

  const ICONS: Record<ActiveNotice['kind'], IconName> = {
    success: 'check-circle',
    info: 'info',
    warning: 'alert-circle',
    error: 'alert-circle',
  };

  /**
   * Adds the open state one frame after the notice appeared, so it transitions
   * in. A notice that follows a key press (a copy by shortcut, say) is simply
   * there: nothing a key triggers moves.
   */
  function enter(node: HTMLElement): { destroy(): void } {
    if (lastInputWasKeyboard()) {
      node.classList.add('shown', 'still');
      return { destroy() {} };
    }
    const frame = requestAnimationFrame(() => node.classList.add('shown'));
    return { destroy: () => cancelAnimationFrame(frame) };
  }
</script>

<!-- The transfers in progress: a bar and a Cancel each, below the notices and
     above the status bar. They are not live regions (a bar that changes ten
     times a second must not be read out); the bar carries the numbers. -->
<section class="transfers" class:mobile aria-label="Transfers">
  {#each notices.transfers as transfer (transfer.id)}
    <div
      class="transfer"
      class:leaving={transfer.leaving}
      role="group"
      aria-label={`${transfer.title}: ${transfer.description}`}
      data-notice-key={transfer.key}
      use:enter
    >
      <div class="transfer-text">
        <p class="title">{transfer.title}</p>
        <p class="description" title={transfer.description}>{transfer.description}</p>
      </div>
      {#if transfer.action}
        <button type="button" class="cancel" onclick={() => notices.runAction(transfer.id)}>
          {transfer.action.label}
        </button>
      {/if}
      <div
        class="bar"
        class:indeterminate={transfer.total <= 0}
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={transfer.total > 0 ? transfer.percent : undefined}
        aria-label={`${transfer.title} ${transfer.description}`}
      >
        <span
          class="fill"
          style:transform={`scaleX(${transfer.total > 0 ? transfer.percent / 100 : 0.3})`}
        ></span>
      </div>
    </div>
  {/each}
</section>

<section class="viewport" class:mobile aria-label="Notices" bind:this={viewport}>
  {#each notices.visible as notice (notice.id)}
    <div
      class="notice {notice.kind}"
      class:leaving={notice.leaving}
      role={notice.kind === 'error' || notice.kind === 'warning' ? 'alert' : 'status'}
      aria-atomic="true"
      data-notice-key={notice.key}
      use:enter
      onpointerenter={() => notices.hold(notice.id)}
      onpointerleave={() => notices.release(notice.id)}
      onfocusin={() => notices.hold(notice.id)}
      onfocusout={() => notices.release(notice.id)}
    >
      <span class="glyph" aria-hidden="true"
        ><Icon name={ICONS[notice.kind]} size={mobile ? 20 : 16} /></span
      >
      <div class="text">
        <p class="title">{notice.title}</p>
        {#if notice.description}<p class="description">{notice.description}</p>{/if}
        {#if notice.action}
          <button type="button" class="action" onclick={() => notices.runAction(notice.id)}>
            {notice.action.label}
          </button>
        {/if}
      </div>
      <button
        type="button"
        class="dismiss"
        aria-label="Dismiss notification"
        onclick={() => notices.dismiss(notice.id)}
      >
        <Icon name="x" size={mobile ? 20 : 13} />
      </button>
    </div>
  {/each}
</section>

<style>
  /* A notice is compact: raised, a 12 px card, one line of title and at most a
     short description. top: the window chrome (a title bar on Windows and
     macOS) + the page header (56) + 8, so a notice never covers the primary
     action; right: 24. */
  .viewport {
    position: fixed;
    top: calc(var(--termru-chrome-top, 0px) + var(--termru-header-h) + var(--termru-space-8));
    right: var(--termru-space-24);
    z-index: 90;
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    width: min(20rem, calc(100vw - 2 * var(--termru-space-24)));
    /* The strip never blocks the page under it; only a notice takes clicks. */
    pointer-events: none;
  }

  /* The transfers sit at the bottom right, above the status bar, so a
     failure at the top is never covered by a bar that is only informing. */
  .transfers {
    position: fixed;
    right: var(--termru-space-24);
    bottom: calc(var(--termru-status-h) + var(--termru-space-12));
    z-index: 89;
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    width: min(28rem, calc(100vw - 2 * var(--termru-space-24)));
    pointer-events: none;
  }

  .transfer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--termru-space-12);
    row-gap: var(--termru-space-8);
    padding: var(--termru-space-12);
    border: var(--termru-border-w) solid var(--termru-border);
    border-radius: var(--termru-radius-pane);
    background: var(--termru-raised);
    color: var(--termru-text);
    box-shadow: var(--termru-shadow-float);
    pointer-events: auto;
    opacity: 0;
    transform: translateY(calc(var(--notice-shift) * -1));
    transition:
      opacity var(--motion-structure) var(--ease-out),
      transform var(--motion-structure) var(--ease-out);
  }

  .transfer:global(.shown) {
    opacity: 1;
    transform: none;
  }

  .transfer:global(.still) {
    transition: none;
  }

  .transfer.leaving {
    opacity: 0;
    transform: translateY(calc(var(--notice-shift) * -1));
    pointer-events: none;
    transition:
      opacity var(--motion-context) var(--ease-out),
      transform var(--motion-context) var(--ease-out);
  }

  .transfer-text {
    min-width: 0;
  }

  .transfer .description {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
  }

  .cancel {
    min-height: 28px;
    padding: 0 var(--termru-space-10);
    border-radius: var(--termru-radius-sm);
    background: var(--termru-raised-2);
    font-size: var(--termru-text-secondary-size);
  }

  /* The bar: a 3 px line in the accent; the track is the hairline. */
  .bar {
    grid-column: 1 / -1;
    width: 100%;
    height: 3px;
    border: none;
    border-radius: 2px;
    background: var(--termru-border);
    overflow: hidden;
  }

  .fill {
    display: block;
    height: 100%;
    background: var(--termru-accent);
    transform-origin: left center;
    transition: transform var(--motion-fast) linear;
  }

  .indeterminate .fill {
    opacity: 0.6;
  }

  @media (hover: hover) and (pointer: fine) {
    button.cancel:hover:not(:disabled) {
      background: color-mix(in srgb, var(--termru-text) 12%, var(--termru-raised-2));
    }
  }

  .notice {
    display: flex;
    align-items: flex-start;
    gap: var(--termru-space-10);
    padding: var(--termru-space-12);
    border: var(--termru-border-w) solid var(--termru-border);
    border-radius: var(--termru-radius-pane);
    background: var(--termru-raised);
    color: var(--termru-text);
    box-shadow: var(--termru-shadow-float);
    pointer-events: auto;
    /* Enter: down from above, 140 ms. Opacity and transform only. */
    opacity: 0;
    transform: translateY(var(--notice-shift));
    transition:
      opacity var(--motion-structure) var(--ease-out),
      transform var(--motion-structure) var(--ease-out);
  }

  .notice:global(.shown) {
    opacity: 1;
    transform: none;
  }

  /* No entrance for a notice that a key caused (its exit still plays). */
  .notice:global(.still) {
    transition: none;
  }

  /* Exit: faster than the enter (120 ms), and it no longer takes clicks. */
  .notice.leaving {
    opacity: 0;
    transform: translateY(var(--notice-shift));
    pointer-events: none;
    transition:
      opacity var(--motion-context) var(--ease-out),
      transform var(--motion-context) var(--ease-out);
  }

  .glyph {
    display: inline-flex;
    margin-top: 2px;
  }

  .success .glyph {
    color: var(--termru-accent-text);
  }

  .info .glyph {
    color: var(--termru-text-2);
  }

  .warning .glyph {
    color: var(--termru-warn-text);
  }

  .error .glyph {
    color: var(--termru-err-text);
  }

  .error {
    border-color: color-mix(in srgb, var(--termru-err-text) 45%, var(--termru-border));
  }

  .warning {
    border-color: color-mix(in srgb, var(--termru-warn-text) 45%, var(--termru-border));
  }

  .text {
    flex: 1;
    min-width: 0;
  }

  p {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .title {
    font-size: var(--termru-text-body-size);
    line-height: var(--termru-text-body-lh);
    font-weight: var(--termru-text-control-weight);
  }

  .description {
    margin-top: 2px;
    font-size: var(--termru-text-secondary-size);
    line-height: var(--termru-text-secondary-lh);
    color: var(--termru-text-2);
  }

  button {
    transition:
      transform var(--motion-fast) var(--ease-out),
      background-color var(--motion-fast) ease,
      color var(--motion-fast) ease;
  }

  button:active:not(:disabled) {
    transform: scale(var(--press-scale));
  }

  .action {
    min-height: 28px;
    margin-top: var(--termru-space-8);
    padding: 0 var(--termru-space-10);
    border-radius: var(--termru-radius-sm);
    background: var(--termru-raised-2);
    font-size: var(--termru-text-secondary-size);
  }

  /* A 28 px target for a 13 px glyph. */
  .dismiss {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 28px;
    min-height: 28px;
    margin: -4px -4px 0 0;
    padding: 0;
    border: none;
    background: none;
    color: var(--termru-text-2);
  }

  @media (hover: hover) and (pointer: fine) {
    button.dismiss:hover:not(:disabled) {
      background: var(--termru-raised-2);
      color: var(--termru-text);
    }

    button.action:hover:not(:disabled) {
      background: color-mix(in srgb, var(--termru-text) 12%, var(--termru-raised-2));
    }
  }

  /* The Android snackbar: the same notices, full width above the bottom
     navigation (`--mobile-nav-offset`, set by the shell), 20 px corners, a
     jade check for what worked. They come up from the bar, not down from the
     top. */
  .viewport.mobile {
    top: auto;
    right: var(--termru-space-16);
    bottom: calc(var(--mobile-nav-offset, 0px) + var(--termru-space-16));
    left: var(--termru-space-16);
    width: auto;
    flex-direction: column-reverse;
  }

  .transfers.mobile {
    right: var(--termru-space-16);
    bottom: calc(var(--mobile-nav-offset, 0px) + 88px);
    left: var(--termru-space-16);
    width: auto;
  }

  .mobile .notice {
    align-items: center;
    min-height: 56px;
    padding: var(--termru-space-8) var(--termru-space-8) var(--termru-space-8)
      var(--termru-space-12);
    border: 0;
    border-radius: 20px;
    background: var(--termru-raised-2);
    box-shadow:
      var(--termru-shadow-float),
      inset 0 0 0 1px var(--termru-line);
    transform: translateY(calc(var(--notice-shift) * -1));
  }

  .mobile .notice:global(.shown) {
    transform: none;
  }

  .mobile .notice.leaving {
    transform: translateY(calc(var(--notice-shift) * -1));
  }

  .mobile .glyph {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    margin: 0;
    border-radius: 50%;
  }

  .mobile .success .glyph {
    background: var(--termru-live-soft);
    color: var(--termru-live-text);
    box-shadow: 0 0 0 4px var(--termru-live-soft);
  }

  /* The check lands: it grows from 60 % while the notice comes up. */
  .mobile .success:not(:global(.still)) .glyph {
    opacity: 0.4;
    transform: scale(0.6);
    transition:
      opacity var(--motion-sheet) var(--ease-out),
      transform var(--motion-sheet) var(--ease-out);
  }

  .mobile .success:global(.shown):not(:global(.still)) .glyph {
    opacity: 1;
    transform: none;
  }

  .mobile .title {
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .mobile .description {
    margin-top: 0;
    font-size: 13px;
    line-height: 16px;
  }

  .mobile .action {
    min-height: 48px;
    margin-top: 0;
    background: transparent;
    color: var(--termru-accent-text);
    font-size: 15px;
    font-weight: 600;
  }

  .mobile .dismiss {
    width: 48px;
    min-height: 48px;
    margin: -8px 0;
    border-radius: 24px;
  }

  .mobile .transfer {
    border: 0;
    border-radius: 20px;
    background: var(--termru-raised-2);
  }
</style>
