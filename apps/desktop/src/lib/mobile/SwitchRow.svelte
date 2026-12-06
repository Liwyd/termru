<script lang="ts">
  import MobileIcon, { type MobileIconName } from './MobileIcon.svelte';

  /**
   * An on/off preference: the whole row is the switch (a 64 dp target), a
   * Material 3 switch at its end. The state is a shape (the check in the thumb)
   * and the accessible `aria-checked`, never a colour alone.
   */
  let {
    title,
    sub,
    icon,
    checked,
    onchange,
    disabled = false,
  }: {
    title: string;
    sub?: string;
    icon?: MobileIconName;
    checked: boolean;
    onchange: (next: boolean) => void;
    disabled?: boolean;
  } = $props();

  const uid = $props.id();
</script>

<button
  type="button"
  role="switch"
  class="m-row"
  class:compact={!icon}
  aria-checked={checked}
  aria-labelledby="{uid}-t"
  aria-describedby={sub ? `${uid}-s` : undefined}
  {disabled}
  onclick={() => onchange(!checked)}
>
  {#if icon}
    <span class="tile" aria-hidden="true"><MobileIcon name={icon} /></span>
  {/if}
  <span class="tx">
    <span class="t wrap" id="{uid}-t">{title}</span>
    {#if sub}<span class="s wrap" id="{uid}-s">{sub}</span>{/if}
  </span>
  <span class="m-switch" class:on={checked} aria-hidden="true"></span>
</button>
