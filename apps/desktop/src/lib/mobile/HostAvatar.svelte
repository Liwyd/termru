<script lang="ts">
  import { hostHue, hostInitials } from '../host-avatar';

  /**
   * The tile that stands for a host: its initials on a soft hue taken from
   * its name (`--av-bg` and `--av-fg` set the lightness for the theme).
   * Decorative: the name always sits next to it.
   */
  let { name, size = 'm' }: { name: string; size?: 's' | 'm' } = $props();
</script>

<span class="avatar" class:s={size === 's'} style:--h={hostHue(name)} aria-hidden="true">
  {hostInitials(name)}
</span>

<style>
  .avatar {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: hsl(var(--h) var(--av-bg));
    color: hsl(var(--h) var(--av-fg));
    box-shadow: inset 0 0 0 1px hsl(var(--h) 40% 60% / 0.12);
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .avatar.s {
    width: 32px;
    height: 32px;
    border-radius: 10px;
    font-size: 13px;
    line-height: 16px;
  }
</style>
