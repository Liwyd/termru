<script lang="ts">
  import MobileIcon from './MobileIcon.svelte';

  /**
   * The first screen of a new install (no hosts yet): the mascot, one
   * promise, and the next step in the thumb zone. "Add your first host" is
   * the one primary action; importing a config and signing in to sync are
   * the two other ways to get hosts; the local shell works with none.
   */
  let {
    onadd,
    onimport,
    onsync,
    onshell,
  }: {
    onadd: () => void;
    onimport: () => void;
    onsync: () => void;
    onshell: () => void;
  } = $props();
</script>

<section class="onboarding" aria-labelledby="onboarding-title">
  <div class="top">
    <div class="mascot">
      <img src="/termru-mascot.png" alt="" width="208" height="208" />
    </div>
    <h1 id="onboarding-title">Your servers,<br />one tap away</h1>
    <p>
      Save hosts, keep sessions alive in your pocket and move files over SFTP. Keys stay on this
      phone.
    </p>
  </div>
  <div class="ctas">
    <button type="button" class="add" onclick={onadd}>
      <MobileIcon name="plus" />Add your first host
    </button>
    <div class="group">
      <button type="button" class="link" onclick={onimport}>
        <MobileIcon name="file-down" /><span>Import from SSH config</span>
        <MobileIcon name="chev-r" />
      </button>
      <button type="button" class="link" onclick={onsync}>
        <MobileIcon name="cloud" /><span>Sign in to sync</span>
        <MobileIcon name="chev-r" />
      </button>
    </div>
    <button type="button" class="shell" onclick={onshell}>
      <MobileIcon name="prompt" />Open local shell
    </button>
  </div>
</section>

<style>
  .onboarding {
    display: flex;
    flex-direction: column;
    height: 100%;
    padding-top: var(--inset-t);
    overflow-y: auto;
  }

  .top {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 0 var(--termru-space-32);
    text-align: center;
  }

  /* A warm glow and a soft floor shadow under the crab: depth without a card. */
  .mascot {
    position: relative;
    display: grid;
    place-items: center;
    width: 240px;
    height: 240px;
    margin-bottom: var(--termru-space-8);
  }

  .mascot::before {
    content: '';
    position: absolute;
    inset: -24px;
    border-radius: 50%;
    background: radial-gradient(
      closest-side,
      color-mix(in srgb, var(--termru-accent) 20%, transparent),
      color-mix(in srgb, var(--termru-accent) 6%, transparent) 55%,
      transparent 72%
    );
  }

  .mascot::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: 20px;
    width: 128px;
    height: 16px;
    margin-left: -64px;
    border-radius: 50%;
    background: radial-gradient(closest-side, rgba(0, 0, 0, 0.35), transparent);
  }

  .mascot img {
    position: relative;
    z-index: 1;
    display: block;
    width: 208px;
    height: 208px;
  }

  h1 {
    margin: var(--termru-space-16) 0 0;
    font-size: 28px;
    line-height: 36px;
    font-weight: 600;
    letter-spacing: -0.015em;
  }

  p {
    max-width: 312px;
    margin: var(--termru-space-12) 0 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .ctas {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: var(--termru-space-16);
    padding: 0 var(--termru-space-16) max(var(--termru-space-24), var(--inset-b));
  }

  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-8);
    min-height: 48px;
    padding: 0 var(--termru-space-24);
    border-radius: 20px;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .add {
    min-height: 56px;
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .group {
    padding: var(--termru-space-4);
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
  }

  .link {
    width: 100%;
    min-height: 56px;
    gap: var(--termru-space-16);
    padding: 0 var(--termru-space-16);
    border-radius: 16px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
  }

  .link + .link {
    border-radius: 0 0 16px 16px;
    box-shadow: 0 -1px 0 var(--termru-line);
  }

  .link span {
    flex: 1;
  }

  .link > :global(.mobile-icon) {
    color: var(--termru-text-2);
  }

  .link > :global(.mobile-icon:last-child) {
    color: var(--termru-text-3);
  }

  .shell {
    background: transparent;
    color: var(--termru-accent-text);
  }

  @media (max-height: 640px) {
    .mascot {
      width: 160px;
      height: 160px;
    }

    .mascot img {
      width: 136px;
      height: 136px;
    }

    p {
      display: none;
    }
  }
</style>
