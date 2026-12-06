<script lang="ts">
  import { connectFlow } from '../stores/connect.svelte';
  import { sessions, type Pane } from '../stores/sessions.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import { sessionUi } from './session-ui.svelte';
  import { lostCopy, userAtHost } from './sessions-view';

  /**
   * A session that is not running, over its dimmed scrollback: what happened
   * in one sentence, where it was (`user@host`, mono), the primary way back
   * (Reconnect, Restart for a local shell, Connect for a restored one) and
   * the quiet way out (Close session).
   */
  let { pane }: { pane: Pane } = $props();

  const copy = $derived(lostCopy(pane, sessionUi.ended.get(pane.id)));
  const tab = $derived(sessions.tabOfPane(pane.id));

  function close(): void {
    if (!tab) return;
    if (tab.panes.length > 1) sessions.requestClosePane(pane);
    else sessions.requestClose(tab);
  }
</script>

<div class="scrim">
  <section class="card" aria-labelledby="lost-{pane.id}">
    <span class="glyph" aria-hidden="true"><MobileIcon name="link-off" size={28} /></span>
    <h2 id="lost-{pane.id}">{copy.title}</h2>
    <p>{copy.body}</p>
    {#if pane.host}<p class="target">{userAtHost(pane.host)}</p>{/if}
    <button
      type="button"
      class="primary"
      data-autofocus
      onclick={() => void connectFlow.reconnect(pane)}
    >
      <MobileIcon name="refresh" />{copy.retry}
    </button>
    <button type="button" class="quiet" onclick={close}>Close session</button>
  </section>
</div>

<style>
  /* The terminal stays readable under it, dimmed. */
  .scrim {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--termru-space-24);
    background: color-mix(in srgb, var(--termru-terminal) 62%, transparent);
    overflow-y: auto;
  }

  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 360px;
    padding: var(--termru-space-24) var(--termru-space-24) var(--termru-space-16);
    border-radius: 20px;
    background: var(--termru-raised);
    box-shadow:
      var(--termru-shadow-float),
      inset 0 0 0 1px var(--termru-line);
    text-align: center;
  }

  .glyph {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    margin-bottom: var(--termru-space-16);
    border-radius: 50%;
    background: var(--termru-err-soft);
    color: var(--termru-err-text);
  }

  h2 {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  p {
    margin: var(--termru-space-8) 0 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .target {
    margin-top: var(--termru-space-12);
    color: var(--termru-text-3);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    overflow-wrap: anywhere;
  }

  button {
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
    margin-top: var(--termru-space-24);
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .quiet {
    margin-top: var(--termru-space-4);
    background: transparent;
    color: var(--termru-text-2);
  }
</style>
