<script lang="ts">
  import BottomSheet from '../components/BottomSheet.svelte';
  import { forwardRows, hostPort } from '../forwards';
  import { overlaysSettled } from '../overlay-history';
  import { connectFlow } from '../stores/connect.svelte';
  import { execApproval } from '../stores/exec-approval.svelte';
  import { sessions, type Pane, type Tab } from '../stores/sessions.svelte';
  import HostAvatar from './HostAvatar.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import { sessionUi } from './session-ui.svelte';
  import { statusLine, userAtHost, worstPane } from './sessions-view';

  /**
   * What a session can do, as a bottom sheet (the ⋮ of a card and of the
   * session screen): Open, Files, Reconnect, Add pane, Duplicate, Review the
   * synced settings that wait for approval, Close; and what became of the
   * port forwards. Everything goes through the store actions the desktop
   * uses; the sheet only decides what to show.
   *
   * What an action causes (another screen, another sheet) waits until this
   * sheet has left the history (`overlaysSettled`), like the host sheet does.
   */
  let { onfiles }: { onfiles: (pane: Pane) => void } = $props();

  // What the sheet shows while it leaves, after the tab is gone.
  let last = $state.raw<Tab | null>(null);
  $effect(() => {
    if (sessionUi.actionsTab) last = sessionUi.actionsTab;
  });
  const shown = $derived(sessionUi.actionsTab ?? last);
  // The store's copy: a pane that connected meanwhile shows at once.
  const tab = $derived(
    shown ? (sessions.tabs.find((entry) => entry.id === shown.id) ?? shown) : null,
  );
  const pane = $derived(tab ? (sessions.activePaneOf(tab) ?? worstPane(tab)) : null);
  const line = $derived(pane ? statusLine(pane, Date.now(), sessionUi.ended.get(pane.id)) : null);
  const ready = $derived(pane?.status.state === 'ready' && pane.dead !== true);
  const canFiles = $derived(
    pane !== null && pane.host !== null && ready && pane.sessionId !== null,
  );
  const down = $derived(pane !== null && (pane.dead || pane.status.state === 'failed'));
  const forwards = $derived(
    pane ? forwardRows(pane.host, pane.forwards, pane.execPending === true) : [],
  );

  function close(): void {
    sessionUi.actionsTab = null;
  }

  /** Closes the sheet, then runs what the user chose. */
  async function then(action: () => unknown): Promise<void> {
    close();
    await overlaysSettled();
    await action();
  }

  function forwardText(status: (typeof forwards)[number]['status']): string {
    switch (status.state) {
      case 'listening':
        return `Listening on ${hostPort(status.address, status.port)}`;
      case 'failed':
        return status.reason;
      case 'blocked':
        return 'Needs approval';
      default:
        return 'Waiting';
    }
  }
</script>

<BottomSheet
  open={sessionUi.actionsTab !== null}
  onclose={close}
  title={tab?.title ?? 'Session'}
  description={line ? `${line.text}${pane?.host ? ` · ${userAtHost(pane.host)}` : ''}` : undefined}
>
  {#snippet lead()}
    {#if pane?.host}
      <HostAvatar name={pane.host.name} />
    {/if}
  {/snippet}

  {#if tab && pane}
    <ul class="sheet-rows">
      {#if !sessionUi.open}
        <li>
          <button
            type="button"
            class="sheet-row accent"
            data-autofocus
            onclick={() =>
              void then(() => {
                sessions.setActive(tab.id);
                sessionUi.enter();
              })}
          >
            <MobileIcon name="term" /><span>Open</span>
          </button>
        </li>
      {/if}
      {#if canFiles}
        <li>
          <button type="button" class="sheet-row" onclick={() => void then(() => onfiles(pane))}>
            <MobileIcon name="folder" /><span>Files</span>
          </button>
        </li>
      {/if}
      {#if down && (pane.host || pane.local)}
        <li>
          <button
            type="button"
            class="sheet-row"
            onclick={() => void then(() => connectFlow.reconnect(pane))}
          >
            <MobileIcon name="refresh" /><span>{pane.local ? 'Restart' : 'Reconnect'}</span>
          </button>
        </li>
      {/if}
      <li>
        <button
          type="button"
          class="sheet-row"
          onclick={() =>
            void then(() => {
              sessions.setActive(tab.id);
              if (sessions.splitActive('rows')) sessionUi.enter();
            })}
        >
          <MobileIcon name="panes" /><span>Add pane</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          class="sheet-row"
          disabled={!pane.sessionId}
          onclick={() => void then(() => sessions.duplicate(tab))}
        >
          <MobileIcon name="copy" /><span>Duplicate</span>
        </button>
      </li>
      {#if pane.host && pane.execPending}
        {@const id = pane.host.id}
        <li>
          <button
            type="button"
            class="sheet-row"
            onclick={() => void then(() => execApproval.show(id))}
          >
            <MobileIcon name="shield-check" /><span>Review synced settings</span>
          </button>
        </li>
      {/if}
      {#if tab.panes.length > 1}
        <li>
          <button
            type="button"
            class="sheet-row"
            onclick={() => void then(() => sessions.requestClosePane(pane))}
          >
            <MobileIcon name="x" /><span>Close pane</span>
          </button>
        </li>
      {/if}
      <li>
        <button
          type="button"
          class="sheet-row danger"
          onclick={() => void then(() => sessions.requestClose(tab))}
        >
          <MobileIcon name="trash" /><span
            >{tab.panes.length > 1 ? 'Close all panes' : 'Close session'}</span
          >
        </button>
      </li>
    </ul>
    {#if forwards.length > 0}
      <section class="forwards" aria-label="Port forwards">
        <h3>Port forwards</h3>
        {#each forwards as forward (forward.id)}
          <p class="sheet-note">{forward.line} · {forwardText(forward.status)}</p>
        {/each}
      </section>
    {/if}
  {/if}
</BottomSheet>

<style>
  .forwards {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-4);
    padding-top: var(--termru-space-8);
  }

  .forwards h3 {
    margin: 0 var(--termru-space-8) var(--termru-space-4);
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }
</style>
