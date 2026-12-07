<script lang="ts">
  import { untrack } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { invoke } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { overlaysSettled } from '../overlay-history';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { copyText } from '../terminal/links';
  import type { Identity } from '../types';
  import Fab from './Fab.svelte';
  import HostAvatar from './HostAvatar.svelte';
  import { createdText, keyTypeLabel, usedBy, usedText } from './keys-view';
  import MobileIcon from './MobileIcon.svelte';
  import PageFrame from './PageFrame.svelte';

  /**
   * The Keys page: one card per identity (a key tile, the name, the type
   * badge, the SHA256 fingerprint, the hosts that use it and when it was made),
   * a ⋮ per card, and the extended "Generate key" button. A tap opens the
   * public key with a big Copy button; the ⋮ opens what can be done to the
   * identity. The private keys live in the device's Android Keystore-backed
   * credential store (`secrets.rs`, `android.rs`): a key that arrived through
   * sync has an identity here but no key until one is attached on this phone.
   *
   * Adding a key is one sheet with three ways: generate an Ed25519 key, import
   * a file, or paste the key.
   */
  type PublicKey = {
    public_key: string;
    fingerprint: string;
    algorithm: string;
    encrypted: boolean;
  };
  type GeneratedKey = { identity: Identity; key: PublicKey; passphrase_note: string | null };
  type KeyState =
    | { status: 'loading' }
    | { status: 'none' }
    | { status: 'ready'; key: PublicKey }
    | { status: 'error'; message: string };
  type View = 'choose' | 'generate' | 'file' | 'paste';

  /** What each identity's key says (read from the credential store, once). */
  let keys = $state<Record<string, KeyState>>({});

  let adding = $state(false);
  let view = $state<View>('choose');
  /** The identity a file is being attached to (instead of a new import). */
  let attaching = $state.raw<Identity | null>(null);
  let name = $state('');
  let passphrase = $state('');
  let remember = $state(false);
  let pasted = $state('');
  let file = $state<File | null>(null);
  let busy = $state(false);
  let error = $state('');

  let detail = $state.raw<Identity | null>(null);
  let menu = $state.raw<Identity | null>(null);
  let removing = $state.raw<Identity | null>(null);
  let detaching = $state(false);
  let note = $state('');

  // What the sheets show while they leave.
  let lastDetail = $state.raw<Identity | null>(null);
  let lastMenu = $state.raw<Identity | null>(null);
  let lastRemoving = $state.raw<Identity | null>(null);
  $effect(() => {
    if (detail) lastDetail = detail;
    if (menu) lastMenu = menu;
    if (removing) lastRemoving = removing;
  });
  const detailShown = $derived(detail ?? lastDetail);
  const menuShown = $derived(menu ?? lastMenu);
  const removingShown = $derived(removing ?? lastRemoving);

  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const count = $derived(hosts.identities.length);

  // Read the key of every identity once: the badge needs its type, the
  // sheets need its public half.
  $effect(() => {
    const pending = hosts.identities.filter((identity) => keys[identity.id] === undefined);
    if (pending.length === 0) return;
    untrack(() => {
      for (const identity of pending) keys[identity.id] = { status: 'loading' };
      void (async () => {
        for (const identity of pending) await loadKey(identity.id);
      })();
    });
  });

  async function loadKey(id: string): Promise<void> {
    try {
      const key = await invoke<PublicKey | null>('identity_public_key_android', { id });
      keys[id] = key ? { status: 'ready', key } : { status: 'none' };
    } catch (err) {
      keys[id] = { status: 'error', message: errorMessage(err) };
    }
  }

  function keyOf(id: string): PublicKey | null {
    const state = keys[id];
    return state?.status === 'ready' ? state.key : null;
  }

  function resetForm(): void {
    name = '';
    passphrase = '';
    remember = false;
    pasted = '';
    file = null;
    error = '';
  }

  function openAdd(next: View = 'choose', target: Identity | null = null): void {
    resetForm();
    attaching = target;
    view = next;
    adding = true;
  }

  function closeAdd(): void {
    adding = false;
  }

  /** Closes a sheet, then runs what the user chose (another sheet waits for the first to leave). */
  async function then(close: () => void, action: () => unknown): Promise<void> {
    close();
    await overlaysSettled();
    await action();
  }

  async function generate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = '';
    try {
      const made = await invoke<GeneratedKey>('identity_generate_android', {
        name,
        passphrase,
        rememberPassphrase: remember,
      });
      hosts.identities = [...hosts.identities, made.identity];
      keys[made.identity.id] = { status: 'ready', key: made.key };
      note = made.passphrase_note ?? '';
      await then(closeAdd, () => (detail = made.identity));
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  /** The key to import: the chosen file, or what was pasted (a key is never kept anywhere else). */
  async function importKey(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    error = '';
    const key = view === 'paste' ? pasted.trim() : file ? await file.text() : '';
    if (!key) return;
    if (key.length > 128 * 1024) {
      error = 'The private key exceeds 128 KiB.';
      return;
    }
    busy = true;
    try {
      if (attaching) {
        const target = attaching;
        await invoke('identity_attach_android', { id: target.id, key });
        notify({ key: 'key.attached', values: { name: target.name } });
        await loadKey(target.id);
        await then(closeAdd, () => (detail = target));
      } else {
        const identity = await invoke<Identity>('identity_import', { name, key });
        hosts.identities = [...hosts.identities, identity];
        await loadKey(identity.id);
        await then(closeAdd, () => (detail = identity));
      }
      resetForm();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function copy(identity: Identity): Promise<void> {
    const key = keyOf(identity.id);
    if (!key) return;
    if (await copyText(key.public_key)) {
      notify({ key: 'key.copied', values: { name: identity.name } });
    } else {
      notify({ key: 'key.copy-failed', values: { name: identity.name } });
    }
  }

  async function share(identity: Identity): Promise<void> {
    const key = keyOf(identity.id);
    if (!key || !canShare) return;
    try {
      await navigator.share({ title: `${identity.name} (public key)`, text: key.public_key });
    } catch {
      // Cancelled by the user.
    }
  }

  async function detach(): Promise<void> {
    const identity = detail ?? lastDetail;
    if (!identity || busy) return;
    busy = true;
    error = '';
    try {
      await invoke('identity_unlink_android', { id: identity.id });
      keys[identity.id] = { status: 'none' };
      detaching = false;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function remove(): Promise<void> {
    const identity = removing;
    if (!identity || busy) return;
    busy = true;
    error = '';
    try {
      await invoke<void>('identity_forget', { id: identity.id });
      hosts.identities = hosts.identities.filter((entry) => entry.id !== identity.id);
      delete keys[identity.id];
      removing = null;
      if (detail?.id === identity.id) detail = null;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  /** `Used by 2 hosts · Nov 14, 2026`. */
  function metaOf(identity: Identity, used: number): string {
    return [usedText(used), createdText(identity.created_at)].filter(Boolean).join(' · ');
  }

  const usedHosts = $derived(removingShown ? usedBy(removingShown.id, hosts.hosts) : []);
</script>

{#snippet badge(identity: Identity)}
  {@const state = keys[identity.id]}
  {#if state?.status === 'ready'}
    <span class="badge" title={state.key.encrypted ? 'Protected by a passphrase' : undefined}>
      {#if state.key.encrypted}<MobileIcon name="lock" size={20} />{/if}
      {keyTypeLabel(state.key.algorithm, state.key.public_key)}
    </span>
  {:else if state?.status === 'none'}
    <span class="badge warn">No key here</span>
  {/if}
{/snippet}

<PageFrame title="Keys" fab={count > 0}>
  {#snippet subtitle()}
    <MobileIcon name="shield-check" size={20} />
    {count}
    {count === 1 ? 'identity' : 'identities'}<span class="sep" aria-hidden="true">·</span>Protected
    by the Android Keystore
  {/snippet}

  {#if count === 0}
    <section class="empty" aria-label="No keys">
      <span class="glyph" aria-hidden="true"><MobileIcon name="key" size={40} /></span>
      <h2>No keys yet</h2>
      <p>
        Generate a key on this phone, or import one you already use. Private keys stay in the
        Android Keystore.
      </p>
      <div class="ctas">
        <button type="button" class="primary" onclick={() => openAdd('generate')}>
          <MobileIcon name="plus" />Generate key
        </button>
        <button type="button" class="secondary" onclick={() => openAdd('file')}>
          <MobileIcon name="file-down" />Import a key
        </button>
      </div>
    </section>
  {:else}
    <ul class="cards" aria-label="Identities">
      {#each hosts.identities as identity (identity.id)}
        {@const users = usedBy(identity.id, hosts.hosts)}
        <li class="card">
          <button
            type="button"
            class="open mobile-key"
            aria-label={`Open ${identity.name}`}
            onclick={() => (detail = identity)}
          >
            <span class="head">
              <span class="tile" aria-hidden="true"><MobileIcon name="key" /></span>
              <strong class="nm">{identity.name}</strong>
              {@render badge(identity)}
            </span>
            <span class="fp">{identity.fingerprint ?? 'No fingerprint yet'}</span>
            <span class="foot">
              {#if users.length > 0}
                <span class="faces" aria-hidden="true">
                  {#each users.slice(0, 3) as host (host.id)}<HostAvatar
                      name={host.name}
                      size="s"
                    />{/each}
                </span>
              {/if}
              <span class="meta">{metaOf(identity, users.length)}</span>
            </span>
          </button>
          <button
            type="button"
            class="more"
            aria-label={`Actions for ${identity.name}`}
            onclick={() => (menu = identity)}
          >
            <MobileIcon name="more" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</PageFrame>

{#if count > 0}
  <Fab label="Generate key" onclick={() => openAdd('choose')} />
{/if}

<!-- Add a key: three ways, one sheet. -->
<BottomSheet
  open={adding}
  onclose={closeAdd}
  title={attaching
    ? `Attach a key to ${attaching.name}`
    : view === 'choose'
      ? 'Add a key'
      : view === 'generate'
        ? 'Generate a key'
        : view === 'file'
          ? 'Import a key file'
          : 'Paste a key'}
  description={view === 'choose'
    ? 'Private keys are stored in the Android Keystore on this phone.'
    : view === 'generate'
      ? 'An Ed25519 key is made on this phone. You can protect it with a passphrase.'
      : undefined}
  closeButton
  onsubmit={view === 'generate' ? generate : view === 'choose' ? undefined : importKey}
>
  {#snippet lead()}
    {#if view !== 'choose' && !attaching}
      <button
        type="button"
        class="back"
        aria-label="Back"
        onclick={() => {
          view = 'choose';
          error = '';
        }}
      >
        <MobileIcon name="arrow-l" />
      </button>
    {/if}
  {/snippet}

  {#if view === 'choose'}
    <ul class="sheet-rows">
      <li>
        <button type="button" class="sheet-row" data-autofocus onclick={() => (view = 'generate')}>
          <MobileIcon name="plus" />
          <span class="grow">
            Generate a new key<span class="sub">Ed25519, made on this phone</span>
          </span>
          <span class="value"><MobileIcon name="chev-r" size={20} /></span>
        </button>
      </li>
      <li>
        <button type="button" class="sheet-row" onclick={() => (view = 'file')}>
          <MobileIcon name="file-down" />
          <span class="grow">
            Import from a file<span class="sub">An OpenSSH private key</span>
          </span>
          <span class="value"><MobileIcon name="chev-r" size={20} /></span>
        </button>
      </li>
      <li>
        <button type="button" class="sheet-row" onclick={() => (view = 'paste')}>
          <MobileIcon name="copy" />
          <span class="grow">Paste a key<span class="sub">From the clipboard</span></span>
          <span class="value"><MobileIcon name="chev-r" size={20} /></span>
        </button>
      </li>
    </ul>
  {:else if view === 'generate'}
    <div class="mobile-form">
      <label>
        Key name
        <input bind:value={name} data-autofocus required maxlength="128" autocomplete="off" />
      </label>
      <label>
        Passphrase
        <input
          bind:value={passphrase}
          type="password"
          autocomplete="new-password"
          placeholder="Optional"
        />
      </label>
      {#if passphrase}
        <label>
          Remember the passphrase on this phone
          <input type="checkbox" bind:checked={remember} />
        </label>
      {/if}
    </div>
  {:else}
    <div class="mobile-form">
      {#if !attaching}
        <label>
          Key name
          <input bind:value={name} data-autofocus required maxlength="128" autocomplete="off" />
        </label>
      {/if}
      {#if view === 'file'}
        <div class="pick">
          <label class="choose">
            <MobileIcon name="file-down" />
            {file ? file.name : 'Choose the key file'}
            <input
              type="file"
              required
              onchange={(event) => (file = event.currentTarget.files?.[0] ?? null)}
            />
          </label>
        </div>
      {:else}
        <label>
          Private key
          <textarea
            bind:value={pasted}
            rows="5"
            required
            autocapitalize="off"
            spellcheck="false"
            autocomplete="off"
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
        </label>
      {/if}
    </div>
  {/if}
  {#if error}<p class="err" role="alert">{error}</p>{/if}

  {#snippet actions()}
    {#if view === 'generate'}
      <button type="submit" class="primary" disabled={busy || !name.trim()}>
        <MobileIcon name="key" />Generate key
      </button>
    {:else if view === 'file' || view === 'paste'}
      <button
        type="submit"
        class="primary"
        disabled={busy ||
          (view === 'file' ? !file : !pasted.trim()) ||
          (!attaching && !name.trim())}
      >
        <MobileIcon name="check" />{attaching ? 'Attach key' : 'Import key'}
      </button>
    {/if}
  {/snippet}
</BottomSheet>

<!-- One key: the public half, ready to copy. -->
<BottomSheet
  open={detail !== null}
  onclose={() => {
    detail = null;
    note = '';
  }}
  title={detailShown?.name ?? 'Key'}
  description={detailShown?.fingerprint ?? undefined}
  monoDescription
>
  {#snippet lead()}
    <span class="tile" aria-hidden="true"><MobileIcon name="key" /></span>
  {/snippet}
  {#if detailShown}
    {@const state = keys[detailShown.id]}
    {#if state?.status === 'ready'}
      <textarea
        class="pub"
        aria-label="OpenSSH public key"
        readonly
        rows="4"
        value={state.key.public_key}></textarea>
      <p class="hint">
        {keyTypeLabel(state.key.algorithm, state.key.public_key)}{state.key.encrypted
          ? ' · protected by a passphrase'
          : ''}. Add this line to <code>~/.ssh/authorized_keys</code> on the server.
      </p>
    {:else if state?.status === 'none'}
      <p class="hint">
        The private key for this identity is not on this phone. Attach it to connect from Android.
      </p>
    {:else if state?.status === 'error'}
      <p class="err" role="alert">{state.message}</p>
    {:else}
      <p class="hint" role="status">Reading the key…</p>
    {/if}
    {#if note}<p class="err" role="alert">{note}</p>{/if}
    {#if error}<p class="err" role="alert">{error}</p>{/if}
  {/if}
  {#snippet actions()}
    {#if detailShown}
      {@const state = keys[detailShown.id]}
      {@const identity = detailShown}
      {#if state?.status === 'ready'}
        <button type="button" class="primary" data-autofocus onclick={() => void copy(identity)}>
          <MobileIcon name="copy" />Copy public key
        </button>
        {#if canShare}
          <button type="button" class="tonal" onclick={() => void share(identity)}>
            <MobileIcon name="share" />Share
          </button>
        {/if}
        <button type="button" class="quiet" disabled={busy} onclick={() => (detaching = true)}>
          Detach from Android
        </button>
      {:else if state?.status === 'none'}
        <button
          type="button"
          class="primary"
          disabled={busy}
          onclick={() =>
            void then(
              () => (detail = null),
              () => openAdd('file', identity),
            )}
        >
          <MobileIcon name="file-down" />Choose key file
        </button>
      {/if}
    {/if}
  {/snippet}
</BottomSheet>

<!-- The ⋮ of a card. -->
<BottomSheet
  open={menu !== null}
  onclose={() => (menu = null)}
  title={menuShown?.name ?? 'Key'}
  description={menuShown?.fingerprint ?? undefined}
  monoDescription
>
  {#snippet lead()}
    <span class="tile" aria-hidden="true"><MobileIcon name="key" /></span>
  {/snippet}
  {#if menuShown}
    {@const identity = menuShown}
    {@const has = keyOf(identity.id) !== null}
    <ul class="sheet-rows">
      {#if has}
        <li>
          <button
            type="button"
            class="sheet-row accent"
            data-autofocus
            onclick={() =>
              void then(
                () => (menu = null),
                () => copy(identity),
              )}
          >
            <MobileIcon name="copy" /><span>Copy public key</span>
          </button>
        </li>
        {#if canShare}
          <li>
            <button
              type="button"
              class="sheet-row"
              onclick={() =>
                void then(
                  () => (menu = null),
                  () => share(identity),
                )}
            >
              <MobileIcon name="share" /><span>Share</span>
            </button>
          </li>
        {/if}
      {:else}
        <li>
          <button
            type="button"
            class="sheet-row accent"
            data-autofocus
            onclick={() =>
              void then(
                () => (menu = null),
                () => openAdd('file', identity),
              )}
          >
            <MobileIcon name="file-down" /><span>Attach key</span>
          </button>
        </li>
      {/if}
      <li>
        <button
          type="button"
          class="sheet-row"
          onclick={() =>
            void then(
              () => (menu = null),
              () => (detail = identity),
            )}
        >
          <MobileIcon name="eye" /><span>Show details</span>
        </button>
      </li>
      <li>
        <button
          type="button"
          class="sheet-row danger"
          onclick={() =>
            void then(
              () => (menu = null),
              () => {
                error = '';
                removing = identity;
              },
            )}
        >
          <MobileIcon name="trash" /><span>Delete</span>
        </button>
      </li>
    </ul>
  {/if}
</BottomSheet>

<SessionDialog
  open={detaching}
  title="Remove the private key from this device?"
  description="Hosts using this identity will need the private key attached again."
  onclose={() => {
    if (!busy) detaching = false;
  }}
>
  {#snippet actions()}
    <button type="button" class="quiet" disabled={busy} onclick={() => (detaching = false)}>
      Cancel
    </button>
    <button type="button" class="danger-outline" disabled={busy} onclick={() => void detach()}>
      Remove from Android
    </button>
  {/snippet}
</SessionDialog>

<SessionDialog
  open={removing !== null}
  title={`Delete ${removingShown?.name ?? 'key'}?`}
  description={`Remove the identity ${removingShown?.name ?? ''} from your library? Sync applies this removal on other devices.${
    usedHosts.length > 0
      ? ` ${usedHosts.length === 1 ? '1 host uses' : `${usedHosts.length} hosts use`} it and will need another way to sign in.`
      : ''
  }`}
  tone="danger"
  onclose={() => {
    if (!busy) removing = null;
  }}
>
  {#if error}<p class="err" role="alert">{error}</p>{/if}
  {#snippet actions()}
    <button
      type="button"
      class="quiet"
      data-autofocus
      disabled={busy}
      onclick={() => (removing = null)}
    >
      Keep key
    </button>
    <button type="button" class="danger-outline" disabled={busy} onclick={() => void remove()}>
      Remove key
    </button>
  {/snippet}
</SessionDialog>

<style>
  .sep {
    margin: 0 var(--termru-space-4);
    color: var(--termru-text-3);
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    margin: var(--termru-space-16) 0 0;
    padding: 0 var(--termru-space-16);
    list-style: none;
  }

  .card {
    position: relative;
    border-radius: 20px;
    background: var(--termru-side);
    box-shadow: inset 0 0 0 1px var(--termru-line);
  }

  .open {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    width: 100%;
    min-height: 0;
    padding: var(--termru-space-16);
    border-radius: 20px;
    background: transparent;
    color: var(--termru-text);
    text-align: left;
  }

  .head {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    /* The room of the menu button at the right. */
    padding-right: 40px;
  }

  .tile {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--termru-raised-2);
    color: var(--termru-accent-text);
  }

  .nm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: var(--termru-space-4);
    height: 28px;
    padding: 0 var(--termru-space-8);
    border-radius: 8px;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    font-weight: 600;
  }

  .badge.warn {
    background: var(--termru-warn-soft);
    color: var(--termru-warn-text);
    font-family: inherit;
  }

  .fp {
    overflow: hidden;
    color: var(--termru-text-2);
    font-family: var(--termru-font-mono);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .foot {
    display: flex;
    align-items: center;
    gap: var(--termru-space-8);
  }

  .faces {
    display: flex;
    gap: var(--termru-space-4);
  }

  .meta {
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }

  .more {
    position: absolute;
    top: var(--termru-space-12);
    right: var(--termru-space-4);
    display: grid;
    place-items: center;
    width: 48px;
    min-height: 48px;
    height: 48px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text-3);
  }

  /* ---- no keys ---- */
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    margin: var(--termru-space-48) var(--termru-space-32) 0;
    text-align: center;
  }

  .glyph {
    display: grid;
    place-items: center;
    width: 96px;
    height: 96px;
    margin-bottom: var(--termru-space-24);
    border-radius: 50%;
    background: var(--termru-accent-soft);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--termru-accent) 24%, transparent);
    color: var(--termru-accent-text);
  }

  .empty h2 {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .empty p {
    max-width: 280px;
    margin: var(--termru-space-8) 0 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .ctas {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    width: 100%;
    margin-top: var(--termru-space-32);
  }

  .ctas button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    width: 100%;
    min-height: 56px;
    padding: 0 var(--termru-space-24);
    border-radius: 20px;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .primary {
    background: var(--termru-primary-fill);
    box-shadow: var(--termru-primary-edge);
    color: var(--termru-accent-ink);
  }

  .secondary {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text);
  }

  /* ---- the sheets ---- */
  .mobile-form {
    display: grid;
    gap: var(--termru-space-12);
    margin: 0;
  }

  .mobile-form label {
    display: grid;
    gap: var(--termru-space-4);
  }

  .back {
    display: grid;
    place-items: center;
    flex: none;
    width: 48px;
    min-height: 48px;
    height: 48px;
    margin: -8px 0 -8px -8px;
    padding: 0;
    border-radius: 24px;
    background: transparent;
    color: var(--termru-text);
  }

  .choose {
    display: flex !important;
    align-items: center;
    justify-content: center;
    gap: var(--termru-space-12);
    min-height: 56px;
    padding: 0 var(--termru-space-16);
    border-radius: 16px;
    background: var(--termru-raised-2);
    box-shadow: inset 0 0 0 1px var(--termru-border);
    color: var(--termru-text) !important;
    font-size: 15px !important;
    line-height: 20px;
    font-weight: 600 !important;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .choose input {
    position: absolute;
    width: 1px;
    height: 1px;
    min-height: 0;
    opacity: 0;
    pointer-events: none;
  }

  .pub {
    width: 100%;
    resize: none;
    padding: var(--termru-space-12) var(--termru-space-16) !important;
    font-family: var(--termru-font-mono);
    font-size: 13px !important;
    line-height: 16px;
    overflow-wrap: anywhere;
  }

  .hint {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }

  .hint code {
    font-family: var(--termru-font-mono);
  }

  .err {
    margin: 0;
    color: var(--termru-err-text);
    font-size: 13px;
    line-height: 16px;
  }

  .tonal {
    background: var(--termru-raised-2);
    color: var(--termru-text);
  }
</style>
