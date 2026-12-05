<script lang="ts">
  import { autofocus } from '../actions/autofocus';
  import { openMoveMenu } from '../dock-entries';
  import { dockUi } from '../stores/dock-ui.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { tabHealth } from '../terminal/session-view';
  import SessionIcon from './SessionIcon.svelte';
  import type { Tab } from '../stores/sessions.svelte';

  /**
   * One tab of the strip: the dot, the name, `N panes` for a split tab, and
   * the close button. The state is the dot's colour and, when the session is
   * not connected, a word after the name (a connected tab says it to a screen
   * reader only: the quiet case stays quiet). A split tab shows its worst pane:
   * one that lost its connection makes the tab amber and "Disconnected", whichever
   * pane has the focus. Duplicate and Detach live in the
   * toolbar, where they act on the session you are looking at.
   *
   * The whole tab is the handle of a drag (`SessionDock`): a press that moves
   * 5 px grabs it, a press that does not is a click or a double-click. The
   * close button and the name field are not handles. A right click opens the
   * Move menu, the keyboard's way to do what the drag does.
   */
  let { tab, active }: { tab: Tab; active: boolean } = $props();

  /** The status of the tab is the status of its worst pane (see `tabHealth`). */
  const health = $derived(tabHealth(sessions.tabs.find((entry) => entry.id === tab.id) ?? tab));
  const tone = $derived(health.tone);
  const label = $derived(health.word);
  const connected = $derived(tone === 'ready');
  /** For the tooltip and the screen reader: `Disconnected: 1 of 2 panes`. */
  const detail = $derived(
    health.of > 1 && !connected ? `${label}: ${health.count} of ${health.of} panes` : label,
  );
  /** This tab is the one being dragged: it dims until it lands. */
  const lifted = $derived(dockUi.dragging?.tabId === tab.id && !dockUi.dragging.paneId);

  let renaming = $state(false);
  let draftTitle = $state('');
  /** Escape was pressed: the blur that follows must not commit. */
  let renameCancelled = false;
  function startRename(): void {
    draftTitle = tab.title;
    renameCancelled = false;
    renaming = true;
  }

  /** Enter or blur: keeps the new name (an empty name keeps the old one). */
  function commitRename(): void {
    if (!renaming || renameCancelled) return;
    renaming = false;
    sessions.rename(tab, draftTitle);
  }

  /** Escape: back to the old name. */
  function cancelRename(): void {
    renameCancelled = true;
    renaming = false;
  }

  /** Keyboard on the name button: F2 renames (Enter and Space press the button). */
  function onLabelKeyDown(event: KeyboardEvent): void {
    if (event.key === 'F2') {
      event.preventDefault();
      startRename();
    }
  }
</script>

<!-- One item of the list of open sessions: a name button and a close button.
     (Not role="tab": a tab may not contain buttons, and the strip does not
     have the arrow-key behaviour of a tab list.) -->
<!-- The tab is dragged by its whole body; the keyboard has the Move menu on this
     item (the Menu key or Shift+F10 on the name button). -->
<li
  class="tab"
  class:active
  class:lifted
  data-dock-tab={tab.id}
  data-tab-drag={tab.id}
  oncontextmenu={(event) => openMoveMenu({ tabId: tab.id }, event, event.currentTarget)}
>
  {#if renaming}
    <input
      class="rename"
      aria-label="Tab name"
      bind:value={draftTitle}
      use:autofocus
      onblur={commitRename}
      onkeydown={(event) => {
        // The keys of the field stay in the field (the tab has its own).
        event.stopPropagation();
        if (event.key === 'Enter') commitRename();
        else if (event.key === 'Escape') cancelRename();
      }}
      onclick={(event) => event.stopPropagation()}
    />
  {:else}
    <button
      type="button"
      class="label"
      aria-current={active ? 'true' : undefined}
      title="Double-click or press F2 to rename"
      onclick={() => sessions.setActive(tab.id)}
      ondblclick={startRename}
      onkeydown={onLabelKeyDown}
    >
      <span class="dot {tone}" aria-hidden="true"></span>
      <span class="name">{tab.title}</span>
      {#if tab.panes.length > 1}
        <span class="panes">{tab.panes.length} panes</span>
      {/if}
      <span class="state" class:quiet={connected} title={detail}>{label}</span>
    </button>
  {/if}

  <button
    type="button"
    class="close sx-press"
    data-no-drag
    aria-label={`Close ${tab.title}`}
    title="Close session"
    onclick={() => sessions.requestClose(tab)}
  >
    <SessionIcon name="close" size={12} />
  </button>
</li>

<style>
  .tab {
    position: relative;
    list-style: none;
    display: flex;
    align-items: center;
    gap: var(--termru-space-4);
    flex: 0 1 auto;
    min-width: 0;
    max-width: 280px;
    height: var(--termru-tab-h);
    padding: 0 var(--termru-space-6) 0 var(--termru-space-12);
    border-radius: var(--termru-radius-input);
    color: var(--termru-text-2);
    /* Pressing and moving grabs the tab; a horizontal swipe still scrolls the strip. */
    touch-action: pan-x;
    user-select: none;
    /* No transition: switching tabs is often a keyboard action. */
  }

  /* The tab that is being dragged stays in its place, dimmed, until it lands:
     it fades down as it is picked up and is whole again the moment it is put down. */
  .tab.lifted {
    opacity: 0.45;
    transition: opacity var(--motion-fast) var(--ease-out);
  }

  /* The open tab is raised one step: no rule, no outline. */
  .tab.active {
    background: var(--termru-raised);
    color: var(--termru-text);
  }

  @media (hover: hover) and (pointer: fine) {
    .tab:not(.active):hover {
      background: color-mix(in srgb, var(--termru-text) 5%, transparent);
      color: var(--termru-text);
    }
  }

  .label {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    min-width: 0;
    min-height: 0;
    height: 100%;
    padding: 0;
    border: none;
    border-radius: 0;
    background: none;
    color: inherit;
    font-size: var(--termru-text-body-size);
    line-height: var(--termru-text-body-lh);
    font-weight: var(--termru-text-control-weight);
    text-align: left;
    /* A tab is switched from the keyboard as often as with the pointer: the
       name does not press, fade or move. */
    transition: none;
  }

  .label:active {
    transform: none;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .panes,
  .state {
    flex: none;
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
    font-weight: var(--termru-text-meta-weight);
    white-space: nowrap;
  }

  .panes {
    color: var(--termru-text-3);
  }

  /* The word of a session that is not connected, in the colour of its dot. */
  .state {
    color: var(--termru-warn-text);
  }

  .dot.failed ~ .state {
    color: var(--termru-err-text);
  }

  .dot.idle ~ .state {
    color: var(--termru-text-3);
  }

  /* Connected is said to a screen reader only. */
  .state.quiet {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  /* The dot of the sidebar's Live list: a live session has a soft halo. */
  .dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-live) 16%, transparent);
  }

  .dot.busy {
    background: var(--termru-warn);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-warn) 16%, transparent);
  }

  .dot.failed {
    background: var(--termru-err);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-err) 16%, transparent);
  }

  /* A session that dropped: amber like one that is reconnecting. */
  .dot.closed {
    background: var(--termru-warn);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-warn) 16%, transparent);
  }

  /* Never connected in this window (restored): quiet grey. */
  .dot.idle {
    background: var(--termru-text-3);
    box-shadow: none;
  }

  /* The field of the app is 36 px tall; the name field fits the 32 px tab. */
  .tab input.rename:not([type='checkbox']):not([type='radio']) {
    width: 10rem;
    min-height: 26px;
    height: 26px;
    padding: 0 var(--termru-space-8);
    border: var(--termru-border-w) solid var(--termru-accent);
    border-radius: var(--termru-radius-sm);
    background: var(--termru-base);
    color: var(--termru-text);
    font: inherit;
    font-size: var(--termru-text-control-size);
  }

  .close {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 0;
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: var(--termru-radius-sm);
    background: none;
    color: var(--termru-text-3);
  }

  @media (hover: hover) and (pointer: fine) {
    button.close:hover:not(:disabled) {
      background: color-mix(in srgb, var(--termru-text) 8%, transparent);
      color: var(--termru-text);
    }
  }
</style>
