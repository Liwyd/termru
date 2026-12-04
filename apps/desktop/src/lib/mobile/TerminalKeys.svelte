<script lang="ts">
  import type { TerminalKey, TerminalModifiers } from './terminal-keys';

  let {
    ready,
    modifiers,
    onmodifier,
    onkey,
    onkeyboard,
  }: {
    ready: boolean;
    modifiers: TerminalModifiers;
    onmodifier: (modifier: keyof TerminalModifiers) => void;
    onkey: (key: TerminalKey) => void;
    onkeyboard: () => void;
  } = $props();

  const keys: { key: TerminalKey; label: string; text: string }[] = [
    { key: 'Escape', label: 'Escape', text: 'Esc' },
    { key: 'Tab', label: 'Tab', text: 'Tab' },
    { key: 'ArrowLeft', label: 'Left arrow', text: '←' },
    { key: 'ArrowUp', label: 'Up arrow', text: '↑' },
    { key: 'ArrowDown', label: 'Down arrow', text: '↓' },
    { key: 'ArrowRight', label: 'Right arrow', text: '→' },
  ];
</script>

<div class="keys" role="group" aria-label="Terminal keys">
  <button type="button" aria-label="Show keyboard" onclick={onkeyboard} disabled={!ready}>⌨</button>
  <button
    type="button"
    aria-pressed={modifiers.ctrl}
    onclick={() => onmodifier('ctrl')}
    disabled={!ready}
  >
    Ctrl
  </button>
  <button
    type="button"
    aria-pressed={modifiers.alt}
    onclick={() => onmodifier('alt')}
    disabled={!ready}
  >
    Alt
  </button>
  {#each keys as { key, label, text } (key)}
    <button type="button" aria-label={label} onclick={() => onkey(key)} disabled={!ready}>
      {text}
    </button>
  {/each}
</div>

<style>
  .keys {
    display: flex;
    align-items: stretch;
    flex: none;
    overflow-x: auto;
    scrollbar-width: none;
    border-top: 1px solid var(--termru-border);
    background: var(--termru-side);
  }

  button {
    flex: 1 0 44px;
    white-space: nowrap;
    min-height: 46px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--termru-text);
    padding: 0 8px;
  }

  button[aria-pressed='true'] {
    background: var(--termru-accent);
    color: var(--termru-accent-ink);
  }

  button:disabled {
    opacity: 0.45;
  }
</style>
