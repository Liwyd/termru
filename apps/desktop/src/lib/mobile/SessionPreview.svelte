<script lang="ts">
  import { onMount } from 'svelte';
  import type { Pane } from '../stores/sessions.svelte';
  import { getTerminal } from '../terminal/registry';
  import { promptSegments, tailLines, type Segment } from './terminal-tail';

  /**
   * The last lines of a session, drawn small on its card: what the terminal
   * shows right now, read from xterm's buffer once a second while the list is
   * on screen. The shell's own line (`user@host:~$`) is coloured like the terminal does;
   * a live session gets the cursor block after its last line.
   */
  let { pane, lines = 3 }: { pane: Pane; lines?: number } = $props();

  let tail = $state.raw<string[]>([]);

  function read(): void {
    const handle = getTerminal(pane.id);
    const next = handle ? tailLines(handle.term.buffer.active, lines) : [];
    if (next.length === tail.length && next.every((line, index) => line === tail[index])) return;
    tail = next;
  }

  onMount(() => {
    read();
    const timer = setInterval(() => {
      if (!document.hidden) read();
    }, 1000);
    return () => clearInterval(timer);
  });

  // A change of the pane's state (a new connection) shows at once.
  $effect(() => {
    void pane.status.state;
    void pane.generation;
    read();
  });

  const live = $derived(pane.status.state === 'ready' && !pane.dead);
  const waiting = $derived(
    pane.status.state === 'connecting' ||
      pane.status.state === 'authenticating' ||
      pane.status.state === 'reconnecting' ||
      pane.awaitingReconnect,
  );
  // A connection in progress takes the last line for its own word.
  const rows = $derived(
    (waiting ? tail.slice(-(lines - 1)) : tail).map((line): Segment[] => promptSegments(line)),
  );
  const quiet = $derived(pane.dead && !live);
</script>

<div class="preview" class:quiet aria-hidden="true">
  {#each rows as segments, index (index)}
    <div class="line">
      {#each segments as segment, at (at)}<span class={segment.tone}>
          {segment.text}
        </span>{/each}{#if live && index === rows.length - 1}<span class="cursor"></span>{/if}
    </div>
  {:else}
    <div class="line hint">{pane.restored ? 'Tap to reconnect' : 'Waiting for output…'}</div>
  {/each}
  {#if waiting}
    <div class="line wait">
      {pane.status.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}
    </div>
  {/if}
</div>

<style>
  .preview {
    position: relative;
    height: 84px;
    padding: var(--termru-space-12);
    border-radius: 12px;
    overflow: hidden;
    background: var(--termru-terminal);
    box-shadow: inset 0 0 0 1px var(--termru-line);
    color: var(--termru-text);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 20px;
  }

  /* The lines fade out at the right edge instead of being cut. */
  .preview::after {
    content: '';
    position: absolute;
    inset: 0 0 0 auto;
    width: 32px;
    background: linear-gradient(to right, transparent, var(--termru-terminal));
  }

  .preview.quiet {
    opacity: 0.55;
  }

  .line {
    height: 20px;
    overflow: hidden;
    white-space: pre;
  }

  .user {
    color: var(--termru-live-text);
  }

  .path {
    color: var(--termru-text-2);
  }

  .mark {
    color: var(--termru-text);
  }

  .hint {
    color: var(--termru-text-3);
  }

  .wait {
    color: var(--termru-warn-text);
  }

  .cursor {
    display: inline-block;
    width: 8px;
    height: 16px;
    margin-left: 4px;
    vertical-align: -3px;
    background: var(--termru-accent);
  }
</style>
