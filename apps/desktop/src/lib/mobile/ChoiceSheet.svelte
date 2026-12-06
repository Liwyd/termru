<script lang="ts">
  import BottomSheet from '../components/BottomSheet.svelte';

  /**
   * An enumeration: a bottom sheet with a radio list. A tap picks the value and
   * the caller closes the sheet (`onpick`), so the choice is one tap.
   */
  let {
    open,
    onclose,
    title,
    description,
    options,
    value,
    onpick,
  }: {
    open: boolean;
    onclose: () => void;
    title: string;
    description?: string;
    options: { value: string; label: string; sub?: string }[];
    value: string;
    onpick: (value: string) => void;
  } = $props();
</script>

<BottomSheet {open} {onclose} {title} {description}>
  <ul class="sheet-rows" role="radiogroup" aria-label={title}>
    {#each options as option (option.value)}
      <li>
        <button
          type="button"
          class="sheet-row"
          role="radio"
          aria-checked={option.value === value}
          data-autofocus={option.value === value ? true : undefined}
          onclick={() => onpick(option.value)}
        >
          <span class="radio" class:on={option.value === value} aria-hidden="true"></span>
          <span class="grow">
            {option.label}
            {#if option.sub}<span class="sub">{option.sub}</span>{/if}
          </span>
        </button>
      </li>
    {/each}
  </ul>
</BottomSheet>

<style>
  .radio {
    position: relative;
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 2px var(--termru-text-3);
    transition: box-shadow var(--motion-nav) var(--ease-out);
  }

  .radio.on {
    box-shadow: inset 0 0 0 2px var(--termru-accent);
  }

  .radio::after {
    content: '';
    position: absolute;
    inset: 6px;
    border-radius: 50%;
    background: var(--termru-accent);
    transform: scale(0);
    transition: transform var(--motion-nav) var(--ease-out);
  }

  .radio.on::after {
    transform: scale(1);
  }
</style>
