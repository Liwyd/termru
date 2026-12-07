<script lang="ts">
  import { onMount } from 'svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { sessions, type Tab } from '../stores/sessions.svelte';
  import { hasSession } from '../terminal/session-view';
  import Fab from './Fab.svelte';
  import HostAvatar from './HostAvatar.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import PageFrame from './PageFrame.svelte';
  import SessionPreview from './SessionPreview.svelte';
  import { sessionUi } from './session-ui.svelte';
  import { statusLine, summarize, worstPane } from './sessions-view';

  /**
   * The Sessions page: one card per open tab (the host's avatar, its name, a
   * state line with the dot that says live, trying or down, the number of
   * panes, and the last lines of the terminal), a menu per card, and the
   * extended "New session" button. A tap opens the session screen. With no
   * sessions it explains itself and offers the two ways to start one.
   *
   * A library with no hosts yet has nothing to connect to: the first action
   * is then the host editor, not a sheet whose only row is the local shell.
   */
  let { onshell }: { onshell: () => void } = $props();

  let now = $state(Date.now());
  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(tick);
  });

  const summary = $derived(summarize(sessions.tabs));
  const noHosts = $derived(hosts.loaded && !hosts.error && hosts.hosts.length === 0);
  const counts = $derived(
    [
      { dot: 'live', n: summary.live, word: 'live' },
      { dot: 'busy', n: summary.connecting, word: 'connecting' },
      { dot: 'busy', n: summary.reconnecting, word: 'reconnecting' },
      { dot: 'down', n: summary.offline, word: 'offline' },
    ].filter((part) => part.n > 0),
  );

  /** The pane a card shows: the one with the focus, or the first that has a session. */
  function shownPane(tab: Tab) {
    const focused = tab.panes.find((pane) => pane.id === tab.activePaneId);
    if (focused && hasSession(focused)) return focused;
    return tab.panes.find((pane) => hasSession(pane)) ?? focused ?? tab.panes[0];
  }

  function openTab(tab: Tab): void {
    sessions.setActive(tab.id);
    sessionUi.enter();
  }
</script>

<PageFrame title="Sessions" fab={sessions.tabs.length > 0}>
  {#snippet subtitle()}
    {#if counts.length === 0}
      No open sessions
    {:else}
      {#each counts as part, index (part.word)}
        {#if index > 0}<span class="sep" aria-hidden="true">·</span>{/if}
        <span class="dot {part.dot}" aria-hidden="true"></span>{part.n}
        {part.word}
      {/each}
    {/if}
  {/snippet}

  {#if sessions.tabs.length === 0}
    <section class="empty" aria-label="No open sessions">
      <span class="glyph" aria-hidden="true"><MobileIcon name="term" size={40} /></span>
      <h2>Nothing running yet</h2>
      <p>Connect to a host, or open a shell on this phone. Your sessions will wait here.</p>
      <div class="ctas">
        {#if noHosts}
          <button type="button" class="primary" onclick={() => route.edit(null)}>
            <MobileIcon name="plus" />Add your first host
          </button>
        {:else}
          <button type="button" class="primary" onclick={() => (sessionUi.creating = true)}>
            <MobileIcon name="plus" />New session
          </button>
        {/if}
        <button type="button" class="secondary" onclick={onshell}>
          <MobileIcon name="prompt" />Local shell
        </button>
      </div>
    </section>
  {:else}
    <ul class="cards" aria-label="Open sessions">
      {#each sessions.tabs as tab (tab.id)}
        {@const worst = worstPane(tab)}
        {@const shown = shownPane(tab)}
        {@const host = shown?.host ?? null}
        {#if worst && shown}
          {@const line = statusLine(worst, now, sessionUi.ended.get(worst.id))}
          <li class="card">
            <button
              type="button"
              class="open"
              aria-label={`Open ${tab.title}, ${line.text}`}
              aria-current={tab.id === sessions.activeId ? 'true' : undefined}
              onclick={() => openTab(tab)}
              oncontextmenu={(event) => {
                event.preventDefault();
                sessionUi.actionsTab = tab;
              }}
            >
              <span class="head">
                {#if host}
                  <HostAvatar name={host.name} />
                {:else}
                  <span class="tile" aria-hidden="true"><MobileIcon name="prompt" /></span>
                {/if}
                <span class="tx">
                  <strong class="nm">{tab.title}</strong>
                  <span class="st {line.dot}">
                    <span class="dot {line.dot}" aria-hidden="true"></span>{line.text}
                  </span>
                </span>
                {#if tab.panes.length > 1}
                  <span class="panes" role="img" aria-label={`${tab.panes.length} panes`}>
                    <MobileIcon name="panes" size={20} />{tab.panes.length}
                  </span>
                {/if}
              </span>
              <SessionPreview pane={shown} />
            </button>
            <button
              type="button"
              class="more"
              aria-label={`Actions for ${tab.title}`}
              onclick={() => (sessionUi.actionsTab = tab)}
            >
              <MobileIcon name="more" />
            </button>
          </li>
        {/if}
      {/each}
    </ul>
  {/if}
</PageFrame>

{#if sessions.tabs.length > 0}
  <Fab label="New session" onclick={() => (sessionUi.creating = true)} />
{/if}

<style>
  .sep {
    color: var(--termru-text-3);
  }

  /* The dots of the subtitle and of the cards: colour is never the only signal (the words are there). */
  .dot {
    display: inline-block;
    flex: none;
    width: 8px;
    height: 8px;
    margin-right: var(--termru-space-4);
    border-radius: 50%;
    background: var(--termru-text-3);
  }

  .dot.live {
    background: var(--termru-live);
  }

  .dot.busy {
    background: var(--termru-warn);
  }

  .dot.down {
    background: var(--termru-err);
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    margin: var(--termru-space-16) 0 0;
    padding: 0 var(--termru-space-16);
    list-style: none;
  }

  .card {
    position: relative;
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
  }

  .open {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    width: 100%;
    min-height: 0;
    padding: var(--termru-space-16);
    border-radius: 20px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
  }

  .head {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    /* The room of the menu button at the right. */
    padding-right: 40px;
  }

  .tile {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
  }

  .tx {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  .nm {
    overflow: hidden;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .st {
    display: flex;
    align-items: center;
    overflow: hidden;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    white-space: nowrap;
  }

  .st.live {
    color: var(--termru-live-text);
  }

  .st.busy {
    color: var(--termru-warn-text);
  }

  .st.down {
    color: var(--termru-err-text);
  }

  .panes {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-4);
    height: 32px;
    padding: 0 var(--termru-space-12) 0 var(--termru-space-8);
    border-radius: 999px;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }

  .more {
    position: absolute;
    top: var(--termru-space-12);
    right: var(--termru-space-4);
    display: grid;
    place-items: center;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-3);
  }

  /* ---- no sessions ---- */
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    margin: var(--termru-space-48) var(--termru-space-32) 0;
    text-align: center;
  }

  .glyph {
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    margin-bottom: var(--termru-space-24);
    border-radius: 50%;
    background: var(--termru-accent-soft);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--termru-accent) 24%, transparent);
    color: var(--termru-accent-text);
  }

  .empty h2 {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .empty p {
    max-width: 280px;
    margin: var(--termru-space-8) 0 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .ctas {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    width: 100%;
    margin-top: var(--termru-space-32);
  }

  .ctas button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    width: 100%;
    min-height: 56px;
    padding: 0 var(--termru-space-24);
    border-radius: 20px;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .primary {
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .secondary {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text);
  }
</style>
