<script lang="ts">
  import MobileIcon, { type MobileIconName } from './MobileIcon.svelte';
  import type { TerminalKey, TerminalModifiers } from './terminal-keys';

  /**
   * The extra keys of the Android terminal: two rows of 40 dp pills in the
   * bar that sits right above the keyboard.
   *
   * Row 1: Esc, Tab, Ctrl, Alt and the four arrows. Row 2: the symbols a
   * phone keyboard hides behind two taps (| / \ - ~ _), Shift, Home, End, the
   * page keys and Enter in a strip that scrolls sideways, and the keyboard
   * button, which stays put at the end.
   *
   * Ctrl, Alt and Shift latch for the next key and show it with the accent;
   * the symbols go through the same modifiers the keyboard's letters do. The
   * activity shortens the WebView to what the keyboard leaves (`--ime` carries
   * its height for the places that need the number), so the bar is simply the
   * last thing in the terminal's column: it rides on the keyboard, and rests on
   * the gesture bar (`--inset-b`) when there is none.
   */
  let {
    ready,
    modifiers,
    onmodifier,
    onkey,
    onchar,
    onkeyboard,
  }: {
    ready: boolean;
    modifiers: TerminalModifiers;
    onmodifier: (modifier: keyof TerminalModifiers) => void;
    onkey: (key: TerminalKey) => void;
    /** A printable key: the character goes through the latched modifiers. */
    onchar: (char: string) => void;
    onkeyboard: () => void;
  } = $props();

  type Pill =
    | { kind: 'key'; key: TerminalKey; label: string; text?: string; icon?: MobileIconName }
    | { kind: 'mod'; key: keyof TerminalModifiers; text: string }
    | { kind: 'char'; text: string; label: string };

  const top: Pill[] = [
    { kind: 'key', key: 'Escape', label: 'Escape', text: 'Esc' },
    { kind: 'key', key: 'Tab', label: 'Tab', text: 'Tab' },
    { kind: 'mod', key: 'ctrl', text: 'Ctrl' },
    { kind: 'mod', key: 'alt', text: 'Alt' },
    { kind: 'key', key: 'ArrowLeft', label: 'Left arrow', icon: 'arrow-l' },
    { kind: 'key', key: 'ArrowUp', label: 'Up arrow', icon: 'arrow-u' },
    { kind: 'key', key: 'ArrowDown', label: 'Down arrow', icon: 'arrow-d' },
    { kind: 'key', key: 'ArrowRight', label: 'Right arrow', icon: 'arrow-r' },
  ];
  const strip: Pill[] = [
    { kind: 'char', text: '|', label: 'Pipe' },
    { kind: 'char', text: '/', label: 'Slash' },
    { kind: 'char', text: '\\', label: 'Backslash' },
    { kind: 'char', text: '-', label: 'Dash' },
    { kind: 'char', text: '~', label: 'Tilde' },
    { kind: 'char', text: '_', label: 'Underscore' },
    { kind: 'mod', key: 'shift', text: 'Shift' },
    { kind: 'key', key: 'Home', label: 'Home', text: 'Home' },
    { kind: 'key', key: 'End', label: 'End', text: 'End' },
    { kind: 'key', key: 'PageUp', label: 'Page up', text: 'Pg↑' },
    { kind: 'key', key: 'PageDown', label: 'Page down', text: 'Pg↓' },
    { kind: 'key', key: 'Enter', label: 'Enter', icon: 'enter' },
  ];

  // Leave xterm's input focused while tapping the bar. Click remains
  // available to pointer, keyboard, and assistive technology activation.
  function keepTerminalFocus(event: PointerEvent): void {
    event.preventDefault();
  }
</script>

{#snippet pill(item: Pill)}
  {#if item.kind === 'mod'}
    <button
      type="button"
      class="key"
      aria-pressed={modifiers[item.key]}
      onpointerdown={keepTerminalFocus}
      onclick={() => onmodifier(item.key)}
      disabled={!ready}
    >
      {item.text}
    </button>
  {:else if item.kind === 'char'}
    <button
      type="button"
      class="key sym"
      aria-label={item.label}
      onpointerdown={keepTerminalFocus}
      onclick={() => onchar(item.text)}
      disabled={!ready}
    >
      {item.text}
    </button>
  {:else}
    <button
      type="button"
      class="key"
      aria-label={item.label}
      onpointerdown={keepTerminalFocus}
      onclick={() => onkey(item.key)}
      disabled={!ready}
    >
      {#if item.icon}<MobileIcon name={item.icon} size={20} />{:else}{item.text}{/if}
    </button>
  {/if}
{/snippet}

<div class="keys" role="group" aria-label="Terminal keys">
  <div class="row">
    {#each top as item (item.kind === 'mod' ? item.key : item.kind === 'key' ? item.key : item.text)}
      {@render pill(item)}
    {/each}
  </div>
  <div class="row">
    <div class="strip">
      {#each strip as item (item.kind === 'mod' ? item.key : item.kind === 'key' ? item.key : item.text)}
        {@render pill(item)}
      {/each}
    </div>
    <button
      type="button"
      class="key keyboard"
      aria-label="Show keyboard"
      onpointerdown={keepTerminalFocus}
      onclick={onkeyboard}
      disabled={!ready}
    >
      <MobileIcon name="keyboard" size={20} /><MobileIcon name="chev-d" size={20} />
    </button>
  </div>
</div>

<style>
  .keys {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: var(--termru-space-8);
    padding: var(--termru-space-8) var(--termru-space-8)
      calc(var(--termru-space-8) + var(--inset-b, 0px));
    background: var(--termru-side);
    box-shadow: 0 -1px 0 var(--termru-line);
  }

  .row {
    display: flex;
    gap: var(--termru-space-4);
    height: 40px;
  }

  .strip {
    display: flex;
    flex: 1;
    gap: var(--termru-space-4);
    min-width: 0;
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    touch-action: pan-x;
    scrollbar-width: none;
    /* The strip goes on to the right: its end fades instead of being cut. */
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 16px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 16px), transparent);
  }

  .strip::-webkit-scrollbar {
    display: none;
  }

  .key {
    position: relative;
    display: flex;
    flex: 1 0 0;
    align-items: center;
    justify-content: center;
    min-width: 40px;
    height: 40px;
    min-height: 40px;
    padding: 0;
    border-radius: 999px;
    background: var(--termru-raised-2);
    color: var(--termru-text);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
    white-space: nowrap;
    transition:
      transform 160ms var(--ease-out),
      background-color 160ms var(--ease-out);
  }

  /* A key is 40 dp tall, its touch target 48: the rows are 8 dp apart. */
  .key::after {
    content: '';
    position: absolute;
    inset: -4px -2px;
  }

  .key:active:not(:disabled) {
    transform: scale(0.94);
  }

  .strip .key {
    flex: 0 0 calc((100% - 6 * var(--termru-space-4)) / 6.5);
  }

  .key.sym {
    font-family: var(--termru-font-mono);
    font-size: 15px;
    line-height: 20px;
  }

  /* A latched modifier: the accent, like the primary buttons. */
  .key[aria-pressed='true'] {
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .key.keyboard {
    flex: none;
    gap: 0;
    width: 88px;
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text-2);
  }

  .key:disabled {
    opacity: 0.45;
  }

  @media (prefers-reduced-motion: reduce) {
    .key {
      transition: none;
    }
  }
</style>
