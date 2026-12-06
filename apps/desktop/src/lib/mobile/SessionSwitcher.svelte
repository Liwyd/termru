<script lang="ts">
  import BottomSheet from '../components/BottomSheet.svelte';
  import { overlaysSettled } from '../overlay-history';
  import { sessions, type Pane, type Tab } from '../stores/sessions.svelte';
  import { hasSession } from '../terminal/session-view';
  import HostAvatar from './HostAvatar.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import { sessionUi } from './session-ui.svelte';
  import { paneDot, statusLine, worstPane } from './sessions-view';

  /**
   * The switcher the title of the session screen opens: every session, and
   * under a session with several panes each of its panes, with the one in
   * front marked. A tap goes there. New session and Local shell sit at the
   * foot, so a second shell is one tap from here.
   */
  let { onshell }: { onshell: () => void } = $props();

  function close(): void {
    sessionUi.switcher = false;
  }

  async function then(action: () => unknown): Promise<void> {
    close();
    await overlaysSettled();
    await action();
  }

  function paneName(pane: Pane, index: number): string {
    return `${index + 1} · ${pane.host?.name ?? (pane.local ? 'Local shell' : 'Choose a host')}`;
  }

  function go(tab: Tab, pane?: Pane): void {
    sessions.setActive(tab.id);
    if (pane) sessions.focusPane(pane);
  }

  const now = $derived(Date.now());
</script>

<BottomSheet open={sessionUi.switcher} onclose={close} title="Sessions" closeButton>
  <ul class="sheet-rows" aria-label="Open sessions">
    {#each sessions.tabs as tab (tab.id)}
      {@const worst = worstPane(tab)}
      {@const current = tab.id === sessions.activeId}
      {#if worst}
        {@const line = statusLine(worst, now, sessionUi.ended.get(worst.id))}
        <li>
          <button
            type="button"
            class="sheet-row session"
            class:accent={current && tab.panes.length === 1}
            aria-current={current && tab.panes.length === 1 ? 'true' : undefined}
            onclick={() => void then(() => go(tab))}
          >
            {#if worst.host}
              <HostAvatar name={worst.host.name} />
            {:else}
              <span class="lead tile"><MobileIcon name="prompt" /></span>
            {/if}
            <span class="grow">
              {tab.title}
              <span class="sub"
                ><span class="dot {line.dot}" aria-hidden="true"></span>{line.text}</span
              >
            </span>
            {#if current && tab.panes.length === 1}
              <span class="value"><MobileIcon name="check" size={20} /></span>
            {/if}
          </button>
          {#if tab.panes.length > 1}
            <ul class="sheet-rows panes" aria-label={`Panes of ${tab.title}`}>
              {#each tab.panes as pane, index (pane.id)}
                {@const here = current && pane.id === tab.activePaneId}
                <li>
                  <button
                    type="button"
                    class="sheet-row pane"
                    class:accent={here}
                    aria-current={here ? 'true' : undefined}
                    onclick={() => void then(() => go(tab, pane))}
                  >
                    <span class="dot {paneDot(pane)}" aria-hidden="true"></span>
                    <span class="grow">{paneName(pane, index)}</span>
                    {#if hasSession(pane)}
                      <span class="value"
                        >{statusLine(pane, now, sessionUi.ended.get(pane.id)).text}</span
                      >
                    {/if}
                    {#if here}<span class="value"><MobileIcon name="check" size={20} /></span>{/if}
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/if}
    {/each}
  </ul>
  <ul class="sheet-rows foot">
    <li>
      <button
        type="button"
        class="sheet-row"
        onclick={() => void then(() => (sessionUi.creating = true))}
      >
        <MobileIcon name="plus" /><span>New session</span>
      </button>
    </li>
    <li>
      <button type="button" class="sheet-row" onclick={() => void then(onshell)}>
        <MobileIcon name="prompt" /><span>Local shell</span>
      </button>
    </li>
  </ul>
</BottomSheet>

<style>
  .tile {
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--termru-raised-2);
  }

  :global(.sheet-rows) .session {
    min-height: 64px;
  }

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

  /* The panes of a session, under it and indented to its text. */
  .panes {
    margin: 0 0 var(--termru-space-8) 56px;
    padding-left: var(--termru-space-8);
    border-left: 1px solid var(--termru-line);
  }

  :global(.sheet-rows) .pane {
    gap: var(--termru-space-12);
    min-height: 48px;
    font-size: 15px;
    line-height: 20px;
  }

  .foot {
    margin-top: var(--termru-space-8);
    padding-top: var(--termru-space-8);
    border-top: 1px solid var(--termru-line);
  }
</style>
