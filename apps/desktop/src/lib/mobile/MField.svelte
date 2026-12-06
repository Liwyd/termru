<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';

  /**
   * A field of a grouped card (`groups.css`): the label sits over the value, the
   * whole 56 dp block is the target, and the focus is a ring around it. An error
   * replaces the hint under it, is linked to the input and is announced; the
   * state shows in words and a red ring, never in colour alone.
   */
  let {
    label,
    id,
    value = $bindable(''),
    error = null,
    hint = null,
    optional = false,
    mono = false,
    narrow = false,
    invalid = false,
    ...rest
  }: {
    label: string;
    id: string;
    value?: string;
    error?: string | null;
    hint?: string | null;
    optional?: boolean;
    mono?: boolean;
    /** A field beside another in a split row (a port). */
    narrow?: boolean;
    /** The red state without a message of its own (the row shows one). */
    invalid?: boolean;
  } & Omit<HTMLInputAttributes, 'value' | 'id' | 'class'> = $props();

  const messageId = $derived(`${id}-m`);
</script>

<div class="m-fld" class:narrow class:err={error !== null || invalid}>
  <label for={id}>{label}{optional ? ' · optional' : ''}</label>
  <input
    {...rest}
    {id}
    class:mono
    {value}
    aria-invalid={error || invalid ? 'true' : undefined}
    aria-describedby={error || hint ? messageId : undefined}
    oninput={(event) => {
      value = event.currentTarget.value;
      (rest.oninput as ((event: Event) => void) | undefined)?.(event);
    }}
  />
  {#if hint && !error}<span class="hint" id={messageId}>{hint}</span>{/if}
</div>
{#if error}
  <p class="m-hint" id={messageId} role="alert">{error}</p>
{/if}
