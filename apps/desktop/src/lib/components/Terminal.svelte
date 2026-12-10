<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte';
  import { matchBinding } from '../keybindings';
  import TerminalKeys from '../mobile/TerminalKeys.svelte';
  import {
    encodeTerminalKey,
    noTerminalModifiers,
    withModifiers,
    type TerminalKey,
  } from '../mobile/terminal-keys';
  import { prefs } from '../stores/prefs.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { terminalUi } from '../stores/terminal-ui.svelte';
  import { activateLink } from '../terminal/actions';
  import { appearanceFromPrefs } from '../terminal/appearance';
  import { pushSize, sendInput, startConnection } from '../terminal/connect';
  import {
    applyAppearance,
    createTerminal,
    fitTerminal,
    isVisible,
    remeasure,
    setAccelerated,
    whenFontsReady,
  } from '../terminal/create';
  import { focusIsFree } from '../terminal/focus';
  import { pasteGate } from '../terminal/paste.svelte';
  import { attachTerminal, detachTerminal, getTerminal } from '../terminal/registry';
  import type { TerminalHandle } from '../terminal/registry';
  import { claimResizeOwner, type ResizeOwner } from '../terminal/resize';
  import type { Pane } from '../stores/sessions.svelte';

  /**
   * Hosts the terminal of a pane.
   *
   * The xterm instance lives in the terminal registry, not in this
   * component: mounting re-parents its element into the container, and
   * unmounting detaches it without disposing it, so the scrollback and the
   * session survive a route change, a split or an unsplit. The terminal is
   * disposed by the session store when the pane is really removed.
   *
   * This component is the one owner of the pane's size: a single
   * ResizeObserver (see `terminal/resize.ts`) fits the grid once per frame
   * and tells the backend after the size settled.
   */
  let {
    pane,
    focused = false,
    mobile = false,
    lost,
  }: {
    pane: Pane;
    focused?: boolean;
    mobile?: boolean;
    /** The Android shell draws its "connection lost" card over the dimmed terminal. */
    lost?: Snippet;
  } = $props();

  // The palette of the terminal, for the chrome around xterm (padding, the
  // connecting overlay): it follows the theme, not the UI surfaces.
  const look = $derived(appearanceFromPrefs());

  let modifiers = $state({ ...noTerminalModifiers });
  function sendKey(key: TerminalKey): void {
    if (!handle) return;
    const bytes = encodeTerminalKey(key, modifiers, handle.term.modes.applicationCursorKeysMode);
    modifiers = { ...noTerminalModifiers };
    sendInput(pane.id, bytes);
    handle.term.focus();
  }

  /** A printable key of the extra-keys bar: the latched modifiers apply to it like to the IME's. */
  function sendChar(text: string): void {
    if (!handle) return;
    const bytes = withModifiers(text, modifiers);
    modifiers = { ...noTerminalModifiers };
    sendInput(pane.id, bytes);
    handle.term.focus();
  }

  /** Where the terminal's element is shown (the padded wrapper). */
  let container: HTMLDivElement | undefined = $state();
  /** The terminal of the pane, once this component mounted. */
  let handle = $state.raw<TerminalHandle | null>(null);
  let resizer: ResizeOwner | null = null;

  /** True while this pane's tab is the one on screen. */
  const tabActive = $derived(
    sessions.activeId !== null && sessions.tabOfPane(pane.id)?.id === sessions.activeId,
  );

  onMount(() => {
    const host = container as HTMLDivElement;
    const paneId = pane.id;
    const existing = getTerminal(paneId);
    const instance =
      existing ??
      createTerminal(paneId, host, appearanceFromPrefs(), {
        onData: (data) => {
          if (mobile && (modifiers.ctrl || modifiers.alt || modifiers.shift)) {
            data = withModifiers(data, modifiers);
            modifiers = { ...noTerminalModifiers };
          }
          sendInput(paneId, data);
        },
        isAppKey: (event) => !mobile && matchBinding(event, prefs.prefs.keybindings) !== null,
        onPaste: (text) => void pasteGate.request(paneId, text),
        onFind: () => terminalUi.openSearch(paneId),
        onTitle: (title) => sessions.setPaneTitle(paneId, title),
        onSize: (cols, rows) => sessions.setPaneSize(paneId, cols, rows),
        onLink: (event, uri) => void activateLink(event, uri),
      });
    attachTerminal(instance, host);
    // The theme or the font may have changed while the terminal was away.
    applyAppearance(instance, appearanceFromPrefs());
    sessions.setPaneSize(paneId, instance.term.cols, instance.term.rows);
    handle = instance;

    // The context menu: right click, the Menu key and Shift+F10 all end up
    // here. The browser's own menu has nothing for a terminal.
    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      const box = host.getBoundingClientRect();
      const fromKeyboard = event.clientX === 0 && event.clientY === 0;
      terminalUi.openMenu({
        paneId,
        x: fromKeyboard ? box.left + 24 : event.clientX,
        y: fromKeyboard ? box.top + 24 : event.clientY,
        link: instance.hoverLink,
        animate: event.button === 2,
      });
    };
    if (!mobile) host.addEventListener('contextmenu', onContextMenu);

    // The pane's one size owner. A fit that finds the terminal hidden
    // gives its GPU context back and computes no 0x0 grid.
    resizer = claimResizeOwner(paneId, {
      fit: async () => {
        if (!isVisible(instance)) {
          setAccelerated(instance, false);
          return false;
        }
        await whenFontsReady(instance);
        if (handle !== instance || instance.host !== host || !isVisible(instance)) return false;
        setAccelerated(instance, !mobile);
        return fitTerminal(instance);
      },
      push: () => {
        const sessionId = pane.sessionId;
        if (sessionId && handle === instance && instance.host === host)
          pushSize(instance, sessionId);
      },
    });
    resizer.start(host);

    // A web font that finishes loading changes the cell size: measure again
    // and fit to the new grid.
    const onFontsLoaded = (): void => {
      remeasure(instance);
      resizer?.schedule();
    };
    document.fonts?.addEventListener?.('loadingdone', onFontsLoaded);

    return () => {
      document.fonts?.removeEventListener?.('loadingdone', onFontsLoaded);
      host.removeEventListener('contextmenu', onContextMenu);
      resizer?.stop();
      resizer = null;
      // Another pane view may have taken over the terminal during docking.
      if (instance.host === host) setAccelerated(instance, false);
      detachTerminal(instance, host);
      handle = null;
    };
  });

  $effect(() => {
    void pane.generation;
    if (mobile) modifiers = { ...noTerminalModifiers };
  });

  // Appearance changes (font, theme, scrollback, cursor) apply to the live
  // terminal; a change of the cell size needs a new fit.
  $effect(() => {
    const instance = handle;
    if (!instance) return;
    const appearance = appearanceFromPrefs();
    if (applyAppearance(instance, appearance)) resizer?.schedule();
  });

  // (Re)connect whenever the pane asks for a new connection attempt.
  // `untrack` keeps the effect bound to `generation` and the terminal only:
  // reading `pane.sessionId` while connecting must not re-trigger it. A
  // remount finds the terminal already connected for this generation.
  $effect(() => {
    const instance = handle;
    const generation = pane.generation;
    if (!instance) return;
    untrack(() => {
      void startConnection(pane, instance, generation);
    });
  });

  // A pane that becomes the active pane of the visible tab takes the
  // keyboard, unless the user is typing somewhere else (a field, a dialog,
  // the menu) or is on another page of the app.
  $effect(() => {
    const instance = handle;
    if (mobile || !instance || !focused || !tabActive) return;
    untrack(() => {
      if (focusIsFree() && isVisible(instance)) instance.term.focus();
    });
  });
</script>

<div class="terminal-layout" class:mobile style:--terminal-bg={look.theme.colors.background}>
  <div class="terminal-wrap">
    <div class="terminal" bind:this={container}></div>

    <!-- Connecting has nothing to show yet: the overlay covers the empty screen. A
       session that has output and lost its connection keeps that output readable:
       what happened and Reconnect are in the pane's footer, and a retry in
       progress is a small chip, never a cover. -->
    {#if pane.status.state === 'connecting' || pane.status.state === 'authenticating'}
      <div class="overlay" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <span>
          {pane.local
            ? 'Starting the shell…'
            : `Connecting to ${pane.host?.address ?? 'the host'}…`}
        </span>
      </div>
    {:else if pane.status.state === 'reconnecting'}
      <div class="chip" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <span>
          Reconnecting (attempt {pane.status.attempt}) in {Math.round(
            pane.status.delay_ms / 1000,
          )}s…
        </span>
      </div>
    {:else if pane.awaitingReconnect}
      <div class="chip" role="status">
        <span class="spinner" aria-hidden="true"></span>
        <span>Connection lost. Retrying…</span>
      </div>
    {/if}
    {@render lost?.()}
  </div>
  {#if mobile}
    <TerminalKeys
      ready={pane.status.state === 'ready' && !pane.dead}
      {modifiers}
      onmodifier={(name) => {
        modifiers = { ...modifiers, [name]: !modifiers[name] };
        handle?.term.focus();
      }}
      onkey={sendKey}
      onchar={sendChar}
      onkeyboard={() => handle?.term.focus()}
    />
  {/if}
</div>

<style>
  .terminal-layout {
    height: 100%;
    min-height: 0;
  }

  .terminal-layout.mobile {
    display: flex;
    flex-direction: column;
  }

  .mobile .terminal-wrap {
    flex: 1;
    height: auto;
    --pane-pad-x: 8px;
  }

  .terminal-wrap {
    position: relative;
    height: 100%;
    min-height: 0;
    background: var(--terminal-bg);
  }

  /* The padding sits on this wrapper: the fit addon measures the terminal
     surface inside it, which has none. The pane sets the side padding (18px). */
  .terminal {
    height: 100%;
    padding: var(--termru-space-6) var(--pane-pad-x, 18px);
    background: var(--terminal-bg);
    overflow: hidden;
  }

  .overlay {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    padding: var(--termru-space-16);
    background: color-mix(in srgb, var(--terminal-bg) 88%, transparent);
    color: var(--termru-text-2);
    font-size: var(--termru-text-body-size);
    line-height: var(--termru-text-body-lh);
  }

  /* A retry in progress: a raised chip at the foot of the screen. The output
     above it is not dimmed. */
  .chip {
    position: absolute;
    left: 50%;
    bottom: var(--termru-space-12);
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    max-width: calc(100% - 2 * var(--termru-space-16));
    padding: var(--termru-space-6) var(--termru-space-12);
    border-radius: var(--termru-radius-row);
    background: var(--termru-raised-2);
    box-shadow: var(--termru-shadow-float);
    color: var(--termru-text);
    font-size: var(--termru-text-secondary-size);
    line-height: var(--termru-text-secondary-lh);
  }

  .spinner {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 2px solid var(--termru-border);
    border-top-color: var(--termru-accent);
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation-duration: 3s;
    }
  }
</style>
