<script lang="ts" module>
  /** A drag that ends faster than this (px per ms) dismisses, however short. */
  const FLING_VELOCITY = 0.6;
  /** A drag that ends past this share of the sheet's height dismisses. */
  const DISMISS_SHARE = 0.35;
  /** The window the release velocity is measured over. */
  const VELOCITY_WINDOW_MS = 100;

  /** The duration of the sheet motion (`--motion-sheet`), in ms. */
  function sheetMs(): number {
    if (typeof document === 'undefined') return 0;
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--motion-sheet');
    const value = Number.parseFloat(raw);
    if (Number.isNaN(value)) return 240;
    return raw.trim().endsWith('ms') ? value : value * 1000;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { focusTrap } from '../actions/focus-trap';
  import { lastInputWasKeyboard } from '../input-modality';
  import { enterOverlay } from '../overlay-history';
  import { presence } from '../presence.svelte';
  import MobileIcon from '../mobile/MobileIcon.svelte';

  /**
   * The Android sheet: a panel that rises from the bottom edge over a scrim.
   *
   * - A drag handle; dragging the handle or the header down follows the
   *   finger, and releasing past a third of the height, or with speed,
   *   dismisses (otherwise it springs back).
   * - The scrim closes it (when `dismissible`); the focus stays inside; Escape
   *   and the system Back gesture close it (`overlay-history.ts` gives the
   *   open sheet its own history step, so Back closes the topmost one first).
   * - Under reduced motion it fades in place (`--motion-sheet`, `--sheet-shift`).
   *
   * The caller owns `open`, like `SessionDialog`: it turns false on every way
   * out and the sheet plays its exit before it leaves the page.
   */
  let {
    open,
    onclose,
    title,
    description,
    monoDescription = false,
    role = 'dialog',
    dismissible = true,
    closeButton = false,
    tone = 'default',
    onsubmit,
    lead,
    trailing,
    children,
    actions,
  }: {
    open: boolean;
    onclose: () => void;
    title: string;
    /** The line under the title (also the accessible description). */
    description?: string;
    /** The description is an address: mono. */
    monoDescription?: boolean;
    role?: 'dialog' | 'alertdialog';
    /** The scrim and a swipe down close the sheet. Off for a question that needs an answer. */
    dismissible?: boolean;
    /** A close button in the header (a form-like sheet). */
    closeButton?: boolean;
    tone?: 'default' | 'danger';
    /** Makes the body a form: Enter submits. */
    onsubmit?: (event: SubmitEvent) => void;
    /** What sits before the title (a host's avatar). */
    lead?: Snippet;
    /** What sits after the title (a live dot). */
    trailing?: Snippet;
    children?: Snippet;
    /** The buttons at the foot: stacked, thumb-sized. */
    actions?: Snippet;
  } = $props();

  const pop = presence(
    () => open,
    () => !lastInputWasKeyboard(),
    sheetMs,
  );
  const uid = $props.id();

  let panel = $state<HTMLElement | null>(null);
  let dragging = $state(false);
  let dragY = $state(0);
  let startY = 0;
  let samples: { y: number; t: number }[] = [];

  // One history step while the sheet is open: Back closes it.
  $effect(() => {
    if (!open) return;
    const entry = enterOverlay(() => onclose());
    return () => entry.release();
  });

  function down(event: PointerEvent): void {
    if (!dismissible || (event.pointerType === 'mouse' && event.button !== 0)) return;
    // A button in the header (close) is a tap, not the start of a drag.
    if ((event.target as HTMLElement).closest('button, a, input')) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragging = true;
    startY = event.clientY;
    samples = [{ y: event.clientY, t: event.timeStamp }];
  }

  function move(event: PointerEvent): void {
    if (!dragging) return;
    dragY = Math.max(0, event.clientY - startY);
    samples.push({ y: event.clientY, t: event.timeStamp });
    while (samples.length > 2 && event.timeStamp - samples[0].t > VELOCITY_WINDOW_MS) {
      samples.shift();
    }
  }

  function up(event: PointerEvent): void {
    if (!dragging) return;
    dragging = false;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const span = last && first ? last.t - first.t : 0;
    const velocity = span > 0 && first && last ? (last.y - first.y) / span : 0;
    const height = panel?.offsetHeight ?? 0;
    const far = height > 0 && dragY > height * DISMISS_SHARE;
    if (event.type === 'pointerup' && (far || velocity > FLING_VELOCITY)) {
      // The sheet leaves from where the finger let go.
      onclose();
      // `dragY` is released after the exit started so the transform eases on.
      queueMicrotask(() => (dragY = 0));
    } else {
      dragY = 0;
    }
  }

  const scrimOpacity = $derived.by(() => {
    if (!dragging && dragY === 0) return undefined;
    const height = panel?.offsetHeight || 1;
    return Math.max(0, 1 - dragY / height);
  });
</script>

{#snippet header()}
  <div class="head">
    {@render lead?.()}
    <div class="titles">
      <h2 id="{uid}-title">{title}</h2>
      {#if description}
        <p id="{uid}-description" class="description" class:mono={monoDescription}>
          {description}
        </p>
      {/if}
    </div>
    {@render trailing?.()}
    {#if closeButton}
      <button type="button" class="close" aria-label="Close" onclick={() => onclose()}>
        <MobileIcon name="x" />
      </button>
    {/if}
  </div>
{/snippet}

{#snippet content()}
  {#if children}<div class="body">{@render children()}</div>{/if}
  {#if actions}<div class="actions sheet-actions">{@render actions()}</div>{/if}
{/snippet}

{#if pop.mounted}
  <div class="root" class:shown={pop.shown} class:dragging>
    <div
      class="scrim"
      role="presentation"
      style:opacity={scrimOpacity}
      onclick={() => dismissible && onclose()}
    ></div>
    <div
      bind:this={panel}
      class="sheet sx-dialog"
      class:danger={tone === 'danger'}
      {role}
      aria-modal={open ? 'true' : undefined}
      aria-labelledby="{uid}-title"
      aria-describedby={description ? `${uid}-description` : undefined}
      tabindex="-1"
      style:transform={dragY > 0 ? `translateY(${dragY}px)` : undefined}
      use:focusTrap={{ onescape: () => onclose() }}
    >
      <div
        class="grab"
        role="presentation"
        onpointerdown={down}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
      >
        <span class="handle" aria-hidden="true"></span>
        {@render header()}
      </div>
      {#if onsubmit}
        <form class="column" {onsubmit}>
          {@render content()}
        </form>
      {:else}
        <div class="column">
          {@render content()}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .root {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    pointer-events: none;
  }

  .scrim {
    position: absolute;
    inset: 0;
    background: var(--termru-scrim);
    opacity: 0;
    transition: opacity var(--motion-sheet) var(--ease-out);
  }

  .root.shown .scrim {
    opacity: 1;
    pointer-events: auto;
  }

  .root.dragging .scrim {
    transition: none;
  }

  .sheet {
    position: relative;
    display: flex;
    flex-direction: column;
    max-height: calc(100% - var(--sat, 0px) - 24px);
    padding: 0 var(--termru-space-16) max(var(--termru-space-24), var(--inset-b, 0px));
    border-radius: 28px 28px 0 0;
    background: var(--termru-raised);
    color: var(--termru-text);
    box-shadow: var(--termru-shadow-sheet);
    opacity: 0;
    transform: translateY(var(--sheet-shift));
    transition:
      transform var(--motion-sheet) var(--ease-out),
      opacity var(--motion-sheet) var(--ease-out);
    pointer-events: auto;
    outline: none;
  }

  .root.shown .sheet {
    opacity: 1;
    transform: translateY(0);
  }

  .root.dragging .sheet {
    transition: none;
  }

  .sheet.danger {
    box-shadow:
      var(--termru-shadow-sheet),
      inset 0 2px 0 color-mix(in srgb, var(--termru-err) 55%, transparent);
  }

  /* The grab zone: the handle and the header. A finger on it moves the sheet,
     so the browser must not scroll or pan. */
  .grab {
    flex: none;
    touch-action: none;
    cursor: grab;
  }

  .handle {
    display: block;
    width: 32px;
    height: 4px;
    margin: var(--termru-space-12) auto var(--termru-space-8);
    border-radius: 2px;
    background: var(--termru-text-3);
    opacity: 0.6;
  }

  .head {
    display: flex;
    align-items: center;
    gap: var(--termru-space-16);
    padding: var(--termru-space-8) var(--termru-space-8) var(--termru-space-16);
  }

  .titles {
    flex: 1;
    min-width: 0;
  }

  h2 {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .danger h2 {
    color: var(--termru-err-text);
  }

  .description {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .description.mono {
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    overflow-wrap: anywhere;
  }

  .close {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    height: 48px;
    min-height: 48px;
    margin: -8px -8px -8px 0;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-2);
  }

  .column {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    gap: var(--termru-space-16);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 0 var(--termru-space-8);
    margin: 0 calc(var(--termru-space-8) * -1);
  }

  .actions {
    display: flex;
    flex-direction: column-reverse;
    gap: var(--termru-space-8);
    flex: none;
  }

  /* The footer buttons are the dialog's own (`primary`, `quiet`,
     `danger-outline`); on a sheet they are thumb-sized and full width. */
  .actions :global(button) {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-8);
    width: 100%;
    min-height: 56px;
    padding: 0 var(--termru-space-24);
    border-radius: 20px;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .actions :global(button.quiet) {
    background: transparent;
    color: var(--termru-text-2);
  }

  /* What a dialog puts in its body, made thumb-sized: fields 56 px tall with the
     focus ring in the accent, a checkbox as a Material switch with its label
     on the left, a note under a field in the quiet ink. */
  .body :global(label) {
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }

  .body :global(input:not([type='checkbox']):not([type='radio'])),
  .body :global(select),
  .body :global(textarea) {
    min-height: 56px;
    padding: 0 var(--termru-space-16);
    border: 0;
    border-radius: 16px;
    background-color: var(--termru-raised-2);
    box-shadow: inset 0 0 0 1px var(--termru-border);
    font-size: 17px;
  }

  .body :global(input:not([type='checkbox']):not([type='radio']):focus),
  .body :global(select:focus),
  .body :global(textarea:focus) {
    outline: none;
    box-shadow: inset 0 0 0 2px var(--termru-accent);
  }

  .body :global(label:has(> input[type='checkbox'])) {
    flex-direction: row-reverse;
    align-items: center;
    justify-content: space-between;
    gap: var(--termru-space-16);
    min-height: 56px;
    color: var(--termru-text);
    font-size: 15px;
    line-height: 20px;
    font-weight: 400;
  }

  .body :global(input[type='checkbox']) {
    appearance: none;
    position: relative;
    flex: none;
    width: 52px;
    height: 32px;
    min-height: 32px;
    margin: 0;
    border-radius: 16px;
    background: var(--termru-raised-2);
    box-shadow: inset 0 0 0 2px var(--termru-text-3);
    cursor: pointer;
    transition: background-color var(--motion-nav) var(--ease-out);
  }

  .body :global(input[type='checkbox']::after) {
    content: '';
    position: absolute;
    top: 8px;
    left: 8px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--termru-text-3);
    transition:
      transform var(--motion-nav) var(--ease-out),
      width var(--motion-nav) var(--ease-out),
      height var(--motion-nav) var(--ease-out);
  }

  .body :global(input[type='checkbox']:checked) {
    background: var(--termru-accent);
    box-shadow: none;
  }

  .body :global(input[type='checkbox']:checked::after) {
    top: 4px;
    width: 24px;
    height: 24px;
    background: var(--termru-accent-ink);
    transform: translateX(16px);
  }

  .body :global(input[type='checkbox']:focus-visible) {
    outline: var(--termru-focus-w) solid var(--termru-accent-text);
    outline-offset: var(--termru-focus-offset);
  }

  @media (max-height: 420px) {
    .actions {
      flex-direction: row-reverse;
    }
  }
</style>
