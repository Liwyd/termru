<script lang="ts">
  import type { Parsed } from '../prefs-rules';
  import MobileIcon from './MobileIcon.svelte';

  /**
   * A typed number: an inline field that is checked when it is left (a reason
   * under the row, nothing saved while it is wrong), with `−` and `+` buttons
   * (48 dp) for the values that move in small steps.
   */
  let {
    title,
    sub,
    value,
    parse,
    format = String,
    unit,
    step,
    min,
    max,
    inputmode = 'numeric',
    onchange,
  }: {
    title: string;
    sub?: string;
    value: number;
    parse: (text: string) => Parsed;
    format?: (value: number) => string;
    unit?: string;
    /** With a step, the row has `−` and `+`. */
    step?: number;
    min?: number;
    max?: number;
    inputmode?: 'numeric' | 'decimal';
    onchange: (value: number) => void;
  } = $props();

  const uid = $props.id();
  let text = $derived(format(value));
  let error = $state<string | null>(null);

  function commit(): void {
    const result = parse(text);
    if (!result.ok) {
      error = result.error;
      return;
    }
    error = null;
    text = format(result.value);
    if (result.value !== value) onchange(result.value);
  }

  /** A step from what is typed (or from the saved value when that is not a number). */
  function bump(direction: -1 | 1): void {
    if (step === undefined) return;
    const typed = parse(text);
    const from = typed.ok ? typed.value : value;
    const raw = Math.round((from + direction * step) * 100) / 100;
    const next = Math.min(max ?? raw, Math.max(min ?? raw, raw));
    error = null;
    text = format(next);
    if (next !== value) onchange(next);
  }
</script>

<div class="m-row compact">
  <span class="tx">
    <span class="t" id="{uid}-t">{title}</span>
    {#if sub}<span class="s wrap" id="{uid}-s">{sub}</span>{/if}
  </span>
  <span class="ctl">
    {#if step !== undefined}
      <button
        type="button"
        class="step"
        aria-label="Decrease {title.toLowerCase()}"
        disabled={min !== undefined && value <= min}
        onclick={() => bump(-1)}
      >
        <MobileIcon name="minus" />
      </button>
    {/if}
    <input
      type="text"
      {inputmode}
      class="n"
      class:wide={step === undefined}
      autocomplete="off"
      spellcheck="false"
      aria-labelledby="{uid}-t"
      aria-describedby={error ? `${uid}-e` : sub ? `${uid}-s` : undefined}
      aria-invalid={error ? 'true' : undefined}
      bind:value={text}
      onchange={commit}
      onblur={commit}
      onkeydown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
    {#if unit}<span class="unit" aria-hidden="true">{unit}</span>{/if}
    {#if step !== undefined}
      <button
        type="button"
        class="step"
        aria-label="Increase {title.toLowerCase()}"
        disabled={max !== undefined && value >= max}
        onclick={() => bump(1)}
      >
        <MobileIcon name="plus" />
      </button>
    {/if}
  </span>
</div>
{#if error}<p class="m-hint" id="{uid}-e" role="alert">{error}</p>{/if}

<style>
  .ctl {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-4);
  }

  .step {
    display: grid;
    place-items: center;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: var(--termru-raised-2);
    color: var(--termru-text);
  }

  .step:disabled {
    opacity: 0.4;
  }

  .n {
    width: 64px;
    text-align: center;
    font-family: var(--termru-font-mono);
    font-size: 15px;
    line-height: 20px;
  }

  .n.wide {
    width: 96px;
  }

  .unit {
    min-width: 40px;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }
</style>
