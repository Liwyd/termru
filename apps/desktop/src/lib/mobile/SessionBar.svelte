<script lang="ts">
  import type { Pane, Tab } from '../stores/sessions.svelte';
  import FocusBar from './FocusBar.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import { sessionUi } from './session-ui.svelte';
  import { statusLine, userAtHost } from './sessions-view';

  /**
   * The top bar of the terminal screen: back to the Sessions list, the host's
   * name with its state dot and a chevron (a tap opens the switcher between
   * sessions and panes), `user@host` in mono under it (the state in words when
   * the session is not up), and the Files and ⋮ actions.
   */
  let {
    tab,
    pane,
    now,
    onback,
    onfiles,
  }: {
    tab: Tab;
    pane: Pane;
    now: number;
    onback: () => void;
    onfiles: () => void;
  } = $props();

  const line = $derived(statusLine(pane, now, sessionUi.ended.get(pane.id)));
  const name = $derived(pane.host?.name ?? (pane.local ? 'Local shell' : tab.title));
  const ready = $derived(pane.status.state === 'ready' && !pane.dead);
  // Up: where the session is. Not up: what became of it, in the colour of the dot.
  const second = $derived(
    ready ? (pane.host ? userAtHost(pane.host) : 'On this phone') : line.text,
  );
  const canFiles = $derived(pane.host !== null && ready && pane.sessionId !== null);
</script>

<FocusBar back="Back to sessions" {onback}>
  {#snippet title()}
    <button
      type="button"
      class="switch"
      aria-haspopup="dialog"
      aria-label={`${name}, ${line.text}. Switch session`}
      onclick={() => (sessionUi.switcher = true)}
    >
      <span class="first">
        <span class="dot {line.dot}" aria-hidden="true"></span>
        <span class="nm">{name}</span>
        <MobileIcon name="chev-d" size={20} />
      </span>
      <span class="sub" class:mono={ready} class:down={!ready && line.dot === 'down'}>
        {second}
      </span>
    </button>
  {/snippet}
  {#snippet actions()}
    {#if canFiles}
      <button type="button" class="icon" aria-label="Files" onclick={onfiles}>
        <MobileIcon name="folder" />
      </button>
    {/if}
    <button
      type="button"
      class="icon"
      aria-label="Session actions"
      onclick={() => (sessionUi.actionsTab = tab)}
    >
      <MobileIcon name="more" />
    </button>
  {/snippet}
</FocusBar>

<style>
  .switch {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-height: 48px;
    max-width: 100%;
    padding: 0 var(--termru-space-8);
    border-radius: 12px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
  }

  .first {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
    min-width: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .switch :global(.mobile-icon) {
    color: var(--termru-text-3);
  }

  .nm {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--termru-text-3);
  }

  .dot.live {
    background: var(--termru-live);
    box-shadow: 0 0 0 3px var(--termru-live-soft);
  }

  .dot.busy {
    background: var(--termru-warn);
  }

  .dot.down {
    background: var(--termru-err);
  }

  .sub {
    overflow: hidden;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sub.mono {
    font-family: var(--termru-font-mono);
  }

  .sub.down {
    color: var(--termru-err-text);
  }
</style>
