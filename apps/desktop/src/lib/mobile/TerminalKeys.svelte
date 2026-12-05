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

  const modifiersList = [
    { key: 'ctrl', text: 'Ctrl' },
    { key: 'alt', text: 'Alt' },
    { key: 'shift', text: 'Shift' },
  ] as const;
  const keys: { key: TerminalKey; label: string; text: string }[] = [
    { key: 'Escape', label: 'Escape', text: 'Esc' },
    { key: 'Tab', label: 'Tab', text: 'Tab' },
    { key: 'Enter', label: 'Enter', text: '↵' },
    { key: 'ArrowLeft', label: 'Left arrow', text: '←' },
    { key: 'ArrowUp', label: 'Up arrow', text: '↑' },
    { key: 'ArrowDown', label: 'Down arrow', text: '↓' },
    { key: 'ArrowRight', label: 'Right arrow', text: '→' },
    { key: 'Home', label: 'Home', text: 'Home' },
    { key: 'End', label: 'End', text: 'End' },
    { key: 'PageUp', label: 'Page up', text: 'Pg↑' },
    { key: 'PageDown', label: 'Page down', text: 'Pg↓' },
  ];

  // Leave xterm's input focused while tapping the toolbar. Click remains
  // available to pointer, keyboard, and assistive technology activation.
  function keepTerminalFocus(event: PointerEvent): void {
    event.preventDefault();
  }
</script>

<div class="keys" role="group" aria-label="Terminal keys">
  <button
    type="button"
    class="keyboard"
    aria-label="Show keyboard"
    onpointerdown={keepTerminalFocus}
    onclick={onkeyboard}
    disabled={!ready}
  >
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M6 9h.5m3 0h.5m3 0h.5m3 0h.5M6 12.5h.5m3 0h.5m3 0h.5m3 0h.5M8 16h8" />
    </svg>
  </button>
  <div class="strip">
    {#each modifiersList as { key, text } (key)}
      <button
        type="button"
        aria-pressed={modifiers[key]}
        onpointerdown={keepTerminalFocus}
        onclick={() => onmodifier(key)}
        disabled={!ready}>{text}</button
      >
    {/each}
    {#each keys as { key, label, text } (key)}
      <button
        type="button"
        aria-label={label}
        onpointerdown={keepTerminalFocus}
        onclick={() => onkey(key)}
        disabled={!ready}
      >
        {text}
      </button>
    {/each}
  </div>
</div>

<style>
  .keys {
    flex: none;
    display: flex;
    height: 44px;
    gap: 2px;
    padding: 0 4px;
    border-top: 1px solid var(--termru-border);
    background: var(--termru-side);
  }

  .strip {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    touch-action: pan-x;
    scrollbar-width: none;
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 10px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 10px), transparent);
    padding-inline-end: 10px;
  }

  .keys :is(.keyboard, button) {
    flex: 0 0 auto;
    min-width: 27px;
    max-height: 42px;
    padding: 0 4px;
    border-radius: 6px;
    background: var(--termru-raised);
    color: var(--termru-text);
    font: 600 12px var(--termru-font-mono);
    white-space: nowrap;
  }

  .keys .keyboard {
    display: grid;
    place-items: center;
    min-width: 31px;
    margin-block: auto;
    color: var(--termru-accent-text);
  }

  @media (any-pointer: coarse) {
    .keys :is(.keyboard, button) {
      min-width: 44px;
    }
  }

  .keys button[aria-pressed='true'] {
    background: var(--termru-accent);
    color: var(--termru-accent-ink);
  }

  .keys button:disabled {
    opacity: 0.45;
  }
</style>
