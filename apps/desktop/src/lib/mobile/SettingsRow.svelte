<script lang="ts">
  import type { Snippet } from 'svelte';
  import MobileIcon, { type MobileIconName } from './MobileIcon.svelte';

  /**
   * One row of a grouped list (`groups.css`): an optional 40 dp tile, a 17 px
   * title with a 13 px line under it, and at the end a value, a chevron or the
   * "opens elsewhere" arrow. With `onclick` the whole row is one button (a 64 dp
   * target); without, it is plain content.
   */
  let {
    title,
    sub,
    icon,
    value,
    chevron = false,
    external = false,
    tone = 'default',
    status,
    compact = false,
    wrap = false,
    disabled = false,
    onclick,
    label,
    trailing,
  }: {
    title: string;
    sub?: string;
    icon?: MobileIconName;
    /** What the row is set to, at the end (an enumeration). */
    value?: string;
    chevron?: boolean;
    /** The row opens something outside the app. */
    external?: boolean;
    tone?: 'default' | 'danger' | 'accent';
    /** The colour of the line under the title: live (jade), warn, err. */
    status?: 'live' | 'warn' | 'err';
    /** 56 dp, no tile. */
    compact?: boolean;
    /** The line under the title may wrap (a sentence, not a state). */
    wrap?: boolean;
    /** The action is not available now (a row that is still a button, dimmed). */
    disabled?: boolean;
    onclick?: () => void;
    /** An accessible name when the visible text is not enough. */
    label?: string;
    /** Content at the end (a pill). */
    trailing?: Snippet;
  } = $props();
</script>

{#snippet inner()}
  {#if icon}
    <span class="tile" aria-hidden="true"><MobileIcon name={icon} /></span>
  {/if}
  <span class="tx">
    <span class="t" class:wrap>{title}</span>
    {#if sub}
      <span
        class="s"
        class:live={status === 'live'}
        class:warn={status === 'warn'}
        class:err={status === 'err'}
        class:wrap
      >
        {#if status === 'live'}<span class="dot" aria-hidden="true"></span>{/if}{sub}
      </span>
    {/if}
  </span>
  {@render trailing?.()}
  {#if value}
    <span class="val">
      <span>{value}</span>
      {#if chevron}<MobileIcon name="chev-r" size={20} />{/if}
    </span>
  {:else if chevron}
    <MobileIcon name="chev-r" />
  {:else if external}
    <MobileIcon name="ext" />
  {/if}
{/snippet}

{#if onclick}
  <button
    type="button"
    class="m-row"
    class:compact
    class:danger={tone === 'danger'}
    class:accent={tone === 'accent'}
    aria-label={label}
    {disabled}
    {onclick}
  >
    {@render inner()}
  </button>
{:else}
  <div
    class="m-row"
    class:compact
    class:danger={tone === 'danger'}
    class:accent={tone === 'accent'}
  >
    {@render inner()}
  </div>
{/if}
