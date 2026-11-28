<script lang="ts">
  import type { RowSession } from '../host-signals';

  /**
   * What the sessions of a host say, in one vocabulary wherever a host is listed
   * (the Hosts rows, the Folders page): a dot and a word, in the colour of the
   * state. Green "Live"; amber "Reconnecting" or "Disconnected"; red "Failed".
   * Never the colour alone.
   */
  let { session }: { session: RowSession } = $props();
</script>

<span class="word {session.tone}"><span class="dot" aria-hidden="true"></span>{session.text}</span>

<style>
  .word {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-weight: 500;
    white-space: nowrap;
    color: var(--termru-live-text);
  }

  .word.warn {
    color: var(--termru-warn-text);
  }

  .word.err {
    color: var(--termru-err-text);
  }

  .dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-live) 16%, transparent);
  }

  .warn .dot {
    background: var(--termru-warn);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-warn) 16%, transparent);
  }

  .err .dot {
    background: var(--termru-err);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-err) 16%, transparent);
  }
</style>
