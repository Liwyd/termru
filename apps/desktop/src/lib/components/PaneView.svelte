<script lang="ts">
  import { untrack } from 'svelte';
  import { openMoveMenu, paneSource } from '../dock-entries';
  import { dockUi } from '../stores/dock-ui.svelte';
  import { sessions } from '../stores/sessions.svelte';
  import { connectFlow } from '../stores/connect.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { terminalUi } from '../stores/terminal-ui.svelte';
  import { focusIsFree } from '../terminal/focus';
  import {
    hasSession,
    inputLine,
    paneTone,
    reconnectLabel,
    reconnectState,
    shellLabel,
    sizeLabel,
    sshTarget,
  } from '../terminal/session-view';
  import SessionIcon from './SessionIcon.svelte';
  import FilesPane from './FilesPane.svelte';
  import Terminal from './Terminal.svelte';
  import TerminalSearch from './TerminalSearch.svelte';
  import type { Pane } from '../stores/sessions.svelte';

  /**
   * One pane of a tab: a 12 px card on the terminal colour.
   *
   * Header (34 px, mono 11): `host · title`, the grid (on hover, focus or
   * resize only), and in a split Expand and Close. Footer (28 px): the state of
   * the session and why, with the one Reconnect when it is over; the terminal
   * above it is never covered or dimmed, so the last output stays readable. The focused pane
   * of a split has a 1 px champagne line inside its edge and an accent
   * header; a pane alone in its tab has neither (there is nothing to tell it
   * from). A change of focus does not animate: a key moves it as often as a
   * click does.
   *
   * The header is the handle of a drag (`SessionDock`), except the buttons in
   * it and except while the pane is expanded; a right click on it opens the
   * Move menu. A pane that dims is the one being dragged.
   */
  let {
    pane,
    focused,
    single = false,
    zoomed = false,
  }: {
    pane: Pane;
    focused: boolean;
    /** The only pane of its tab: no split controls, no footer. */
    single?: boolean;
    /** This pane is expanded over its siblings. */
    zoomed?: boolean;
  } = $props();

  /** What the user typed to find a host for an empty pane. */
  let query = $state('');
  let filter = $state<HTMLInputElement | null>(null);

  /** Every host that matches the search (not only the first few). */
  const candidates = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    const all = hosts.sortedAll;
    if (!needle) return all;
    return all.filter((host) =>
      [host.name, host.address, host.username].some((field) =>
        field.toLowerCase().includes(needle),
      ),
    );
  });

  function pick(host: (typeof candidates)[number]): void {
    void connectFlow.pick(pane, host);
  }

  /** The pane shows the files of its session; the terminal keeps running under them. */
  const filesOpen = $derived(pane.host !== null && pane.view === 'files');

  const path = $derived(
    hasSession(pane)
      ? filesOpen
        ? `${pane.title} · files`
        : `${pane.title} · ${shellLabel(pane)}`
      : 'empty pane',
  );
  /** Where the session is: the tooltip of the header (`user@host:22 · Folder`). */
  const where = $derived.by(() => {
    if (pane.local) return `${pane.shell ?? 'shell'} on this computer`;
    const host = pane.host;
    if (!host) return 'empty pane';
    const folder = host.group_id
      ? hosts.folderOptions.find((option) => option.id === host.group_id)?.label
      : null;
    return folder ? `${sshTarget(host)} · ${folder}` : sshTarget(host);
  });
  /**
   * The name of the pane for a screen reader. Panes are landmarks, and two of
   * them with one name (two local shells, two sessions to one host) would not
   * tell them apart: a repeated title gets its number.
   */
  const landmark = $derived.by(() => {
    const same = sessions.tabs.flatMap((tab) => tab.panes).filter((p) => p.title === pane.title);
    if (same.length < 2) return pane.title;
    const index = same.findIndex((p) => p.id === pane.id);
    return index < 0 ? pane.title : `${pane.title} ${index + 1}`;
  });
  const size = $derived(sizeLabel(pane.cols ?? 0, pane.rows ?? 0));
  const footer = $derived(inputLine(pane));
  /** An empty pane is waiting for a host, not in trouble: no tone. */
  const tone = $derived(hasSession(pane) ? paneTone(pane) : 'empty');
  const reconnect = $derived(reconnectState(pane));
  /** This pane is the one being dragged: it dims until it lands. */
  const lifted = $derived(dockUi.dragging?.paneId === pane.id);

  /** The grid just changed: show it for a moment (not for the first measure). */
  let sizeShown = $state(false);
  let lastSize = '';
  let sizeTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const now = size;
    untrack(() => {
      if (lastSize && now && now !== lastSize) {
        sizeShown = true;
        clearTimeout(sizeTimer);
        sizeTimer = setTimeout(() => (sizeShown = false), 1600);
      }
      lastSize = now;
    });
    return () => clearTimeout(sizeTimer);
  });

  // A new empty pane waits for a host: the search takes the keyboard.
  $effect(() => {
    if (!focused || !filter) return;
    untrack(() => {
      if (focusIsFree()) filter?.focus();
    });
  });
</script>

<section
  class="pane"
  class:focused={focused && !single}
  class:single
  class:lifted
  aria-label={landmark}
  aria-current={focused && !single ? 'true' : undefined}
  data-pane-id={pane.id}
  onpointerdowncapture={() => sessions.focusPane(pane)}
  onfocusin={() => {
    if (!focused) sessions.focusPane(pane);
  }}
>
  <!-- svelte-ignore a11y_no_static_element_interactions (the header is the pointer's handle; the keyboard moves a pane from the More menu) -->
  <header
    class="head"
    class:grab={!zoomed}
    data-pane-drag={zoomed ? undefined : pane.id}
    oncontextmenu={(event) => openMoveMenu(paneSource(pane.id), event, event.currentTarget)}
  >
    <span class="path" title={where}>{path}</span>
    {#if size && !filesOpen}<span class="size" class:recent={sizeShown}>{size}</span>{/if}
    {#if !single}
      {#if hasSession(pane)}
        <button
          type="button"
          class="tool sx-press"
          data-no-drag
          aria-label={zoomed ? 'Restore the panes' : 'Expand the pane'}
          title={zoomed ? 'Restore the panes' : 'Expand the pane'}
          onclick={() => sessions.toggleZoom(pane)}
        >
          <SessionIcon name={zoomed ? 'collapse' : 'expand'} size={14} />
        </button>
      {/if}
      <button
        type="button"
        class="tool sx-press"
        data-no-drag
        aria-label="Close the pane"
        title="Close the pane"
        onclick={() => sessions.requestClosePane(pane)}
      >
        <SessionIcon name="close" size={14} />
      </button>
    {/if}
  </header>

  <div class="body">
    {#if hasSession(pane)}
      {#key pane.id}
        <!-- Behind the files the terminal stays mounted (its session and its
             scrollback go on) but takes no keys and is not read out. -->
        <div class="layer" inert={filesOpen}>
          <Terminal {pane} {focused} />
        </div>
      {/key}
      {#if terminalUi.isSearchOpen(pane.id) && !filesOpen}
        <TerminalSearch paneId={pane.id} />
      {/if}
      {#if filesOpen}
        <div class="files-layer">
          <FilesPane {pane} {focused} />
        </div>
      {/if}
    {:else}
      <div class="empty">
        <p class="lead">No session in this pane</p>
        <button
          type="button"
          class="pick local sx-press"
          onclick={() => sessions.connectLocalPane(pane)}
        >
          <span class="name">Local terminal</span>
          <span class="address">this computer</span>
        </button>
        {#if hosts.hosts.length > 0}
          <input
            type="search"
            class="filter"
            placeholder="Search hosts"
            aria-label="Search hosts for this pane"
            bind:this={filter}
            bind:value={query}
            onkeydown={(event) => {
              if (event.key === 'Enter' && candidates[0]) {
                event.preventDefault();
                pick(candidates[0]);
              }
            }}
          />
          {#if candidates.length > 0}
            <ul>
              {#each candidates as host (host.id)}
                <li>
                  <button type="button" class="pick sx-press" onclick={() => pick(host)}>
                    <span class="name">{host.name}</span>
                    <span class="address">{host.username}@{host.address}</span>
                  </button>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="hint">No host matches “{query.trim()}”.</p>
          {/if}
        {:else}
          <p class="hint">No saved hosts yet.</p>
          <button type="button" class="primary new sx-press" onclick={() => route.edit(null)}>
            New host
          </button>
        {/if}
      </div>
    {/if}
  </div>

  <footer class="foot {tone}">
    <span
      class="state"
      title={footer}
      role="status"
      aria-live={tone === 'failed' || tone === 'closed' ? 'assertive' : 'polite'}
    >
      {footer}
    </span>
    {#if reconnect.can}
      <button
        type="button"
        class="again sx-press"
        title={reconnect.reason}
        onclick={() => void connectFlow.reconnect(pane)}
      >
        {reconnectLabel(pane)}
      </button>
    {/if}
  </footer>
</section>

<style>
  .pane {
    --pane-pad-x: 18px;
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border-radius: var(--termru-radius-pane);
    background: var(--termru-terminal);
  }

  /* The focused pane of a split: a 1 px champagne line inside its edge. It is
     drawn over the pane and takes no clicks. */
  .pane.focused::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 6;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 45%, transparent);
    pointer-events: none;
  }

  .head {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    height: var(--termru-pane-head-h);
    flex: none;
    padding: 0 var(--termru-space-6) 0 var(--termru-space-16);
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
    font-weight: var(--termru-text-meta-weight);
    color: var(--termru-text-3);
  }

  .pane.single .head {
    padding-right: var(--termru-space-16);
  }

  /* The header is the handle of the pane: a press that moves 5 px drags it. */
  .head.grab {
    cursor: grab;
    touch-action: none;
    user-select: none;
  }

  /* The pane that is being dragged stays in its place, dimmed, until it lands:
     it fades down as it is picked up and is whole again the moment it is put down. */
  .pane.lifted {
    opacity: 0.45;
    transition: opacity var(--motion-fast) var(--ease-out);
  }

  .path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pane.focused .path {
    color: var(--termru-accent-text);
  }

  /* The grid size is a diagnostic, not a label: it shows while the pointer is
     over the pane, while the pane has the focus and for a moment after a resize,
     and stays in the page (and the accessibility tree) the rest of the time. */
  .size {
    flex: none;
    font-variant-numeric: tabular-nums;
    opacity: 0;
    transition: opacity var(--motion-fast) ease;
  }

  .pane:hover .size,
  .pane:focus-within .size,
  .size.recent {
    opacity: 1;
  }

  .tool {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 0;
    width: 26px;
    height: 26px;
    padding: 0;
    border: none;
    border-radius: var(--termru-radius-sm);
    background: none;
    color: var(--termru-text-3);
  }

  @media (hover: hover) and (pointer: fine) {
    button.tool:hover:not(:disabled) {
      background: color-mix(in srgb, var(--termru-text) 7%, transparent);
      color: var(--termru-text);
    }
  }

  .body {
    flex: 1;
    min-height: 0;
    position: relative;
  }

  .layer {
    height: 100%;
    min-height: 0;
  }

  /* The files cover the terminal completely, up to the pane's own header and
     footer. */
  .files-layer {
    position: absolute;
    inset: 0;
    z-index: 5;
    background: var(--termru-terminal);
  }

  .foot {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    flex: none;
    height: var(--termru-pane-foot-h);
    padding: 0 var(--termru-space-16);
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
    line-height: var(--termru-text-meta-lh);
    font-weight: var(--termru-text-meta-weight);
    color: var(--termru-text-3);
  }

  .foot.busy .state {
    color: var(--termru-accent-text);
  }

  /* A session that is over says so in colour and in words, across the foot of
     the pane, and carries the one Reconnect. */
  .foot.failed {
    background: var(--termru-err-soft);
  }

  .foot.failed .state {
    color: var(--termru-err-text);
  }

  .foot.closed {
    background: var(--termru-warn-soft);
  }

  .foot.closed .state {
    color: var(--termru-warn-text);
  }

  .state {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Reconnect: the primary action of a pane that is over. */
  .again {
    flex: none;
    min-height: 0;
    height: 20px;
    padding: 0 var(--termru-space-10);
    border-radius: var(--termru-radius-sm);
    background: var(--termru-accent);
    color: var(--termru-accent-ink);
    font: inherit;
    font-weight: 600;
  }

  @media (hover: hover) and (pointer: fine) {
    button.again:hover:not(:disabled) {
      background-color: color-mix(in srgb, var(--termru-accent) 88%, var(--termru-text));
    }
  }

  .empty {
    height: 100%;
    min-height: 0;
    padding: var(--termru-space-16) 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    color: var(--termru-text-2);
    font-size: var(--termru-text-control-size);
  }

  .empty p {
    margin: 0;
  }

  .empty .lead {
    color: var(--termru-text);
    font-weight: var(--termru-text-control-weight);
  }

  .empty ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: min(24rem, 90%);
    min-height: 0;
    overflow-y: auto;
  }

  /* The ring is drawn inside the field: the list under it would cover one drawn
     outside, and the pane clips what leaves it. */
  .empty .filter:focus-visible {
    outline-offset: -2px;
  }

  .empty .filter {
    position: relative;
    z-index: 1;
    width: min(24rem, 90%);
    padding: 0 var(--termru-space-12);
    border: var(--termru-border-w) solid var(--termru-border);
    background: var(--termru-base);
    color: var(--termru-text);
    font-family: var(--termru-font-ui);
  }

  .empty .new {
    width: auto;
    text-align: center;
  }

  /* A host to put in the pane: a borderless row, raised under the pointer. */
  .pick {
    display: flex;
    align-items: baseline;
    gap: var(--termru-space-8);
    width: 100%;
    min-height: 36px;
    padding: 0 var(--termru-space-12);
    border-radius: var(--termru-radius-row);
    background: transparent;
    text-align: left;
  }

  @media (hover: hover) and (pointer: fine) {
    button.pick:hover:not(:disabled) {
      background: var(--termru-raised);
    }
  }

  .pick .name {
    flex: none;
  }

  /* The local terminal heads the list: same row, a rule under it. */
  .pick.local {
    width: min(24rem, 90%);
    min-height: 36px;
    background: var(--termru-raised);
  }

  .address {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--termru-text-3);
    font-family: var(--termru-font-mono);
    font-size: var(--termru-text-meta-size);
  }

  .hint {
    font-size: var(--termru-text-secondary-size);
  }
</style>
