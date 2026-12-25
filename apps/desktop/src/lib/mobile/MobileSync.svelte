<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import DeleteAccountDialog from '../components/DeleteAccountDialog.svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { KINDS, MAX_DIFFERENCES, differences, recordName } from '../conflict-diff';
  import { listen, openUrl } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { hosts } from '../stores/hosts.svelte';
  import { network } from '../stores/network.svelte';
  import { route } from '../stores/route.svelte';
  import { sync } from '../stores/sync.svelte';
  import { copyText } from '../terminal/links';
  import type { DeviceView } from '../types';
  import { accountNameError, serverUrlError, serverUrlWarning } from '../validation';
  import { uiCount } from '../i18n/ui-text';
  import { SYNC_SERVER_GUIDE_URL } from './links';
  import MField from './MField.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import {
    accountInitials,
    agoText,
    deviceKind,
    lastSeenText,
    serverHost,
    syncLine,
  } from './settings-view';

  /**
   * Account & Sync (Android). Signed out: a sign-in form in cards, with the
   * button in the thumb zone. Signed in: the account and its state, this
   * account's devices (rename, sign out), the conflicts to decide, Sign out and
   * Delete account. The status says what is true in words and a shape; being
   * offline never means an SSH session is down, and the page says so.
   */
  let now = $state(Date.now());

  $effect(() => {
    void sync.load();
  });

  // The devices are read when the account is known, again after a sync.
  $effect(() => {
    if (sync.signedIn) untrack(() => void sync.loadDevices());
  });

  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 30_000);
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen('sync-applied', () => {
      void sync.load();
      void sync.loadDevices();
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      clearInterval(tick);
    };
  });

  // ---- the form -----------------------------------------------------------

  let serverUrl = $state('');
  let email = $state('');
  let password = $state('');
  let deviceName = $state('');
  let touched = $state<Record<string, boolean>>({});
  /** The signed-in page shows the form only when asked. */
  let configuring = $state(false);
  /** The user typed in the form: a status reload must not overwrite it. */
  let dirty = false;

  $effect(() => {
    const settings = sync.status?.settings;
    untrack(() => {
      if (dirty) return;
      serverUrl = settings?.server_url ?? '';
      email = settings?.email ?? '';
      deviceName = settings?.device_name ?? '';
    });
  });

  const errors = $derived({
    server: serverUrlError(serverUrl),
    email: accountNameError(email),
    password: password.length === 0 ? 'Password is required.' : null,
  });

  const shown = (field: 'server' | 'email' | 'password'): string | null =>
    touched[field] ? errors[field] : null;
  const touch = (field: string): void => {
    touched = { ...touched, [field]: true };
  };

  async function signIn(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    touched = { server: true, email: true, password: true };
    const first = (['server', 'email', 'password'] as const).find((field) => errors[field]);
    if (first) {
      document.getElementById(`ms-${first}`)?.focus();
      return;
    }
    const ok = await sync.signIn(serverUrl.trim(), email.trim(), password, deviceName.trim());
    if (ok) {
      password = '';
      touched = {};
      dirty = false;
      configuring = false;
    }
  }

  function signOut(): void {
    password = '';
    touched = {};
    dirty = false;
    configuring = false;
    void sync.signOut();
  }

  // ---- the state ------------------------------------------------------------

  const offline = $derived(sync.signedIn && !network.online);
  const line = $derived(
    syncLine(
      sync.status,
      { busy: sync.busy, online: network.online, conflicts: sync.conflictCount },
      now,
    ),
  );
  const lastSync = $derived(
    sync.status?.last_sync_at ? agoText(Date.parse(sync.status.last_sync_at), now) : 'never',
  );

  const plural = uiCount;

  // ---- devices --------------------------------------------------------------

  let device = $state<DeviceView | null>(null);
  let renaming = $state<DeviceView | null>(null);
  let revoking = $state<DeviceView | null>(null);
  let newName = $state('');
  let renameError = $state('');
  let working = $state(false);

  async function copyDeviceId(entry: DeviceView): Promise<void> {
    device = null;
    notify({ key: (await copyText(entry.id)) ? 'sync.device-id-copied' : 'clipboard.copy-failed' });
  }

  function startRename(entry: DeviceView): void {
    device = null;
    renaming = entry;
    newName = entry.name;
    renameError = '';
  }

  async function submitRename(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const entry = renaming;
    const name = newName.trim();
    if (!entry || working) return;
    if (name.length === 0) {
      renameError = 'Enter a name.';
      return;
    }
    if ([...name].length > 64) {
      renameError = 'The name is at most 64 characters.';
      return;
    }
    working = true;
    const ok = await sync.renameDevice(entry.id, name);
    working = false;
    if (ok) renaming = null;
  }

  async function confirmRevoke(): Promise<void> {
    const entry = revoking;
    if (!entry || working) return;
    working = true;
    await sync.revokeDevice(entry.id);
    working = false;
    revoking = null;
  }

  const KIND_ICON = { phone: 'phone', tablet: 'tablet', monitor: 'monitor' } as const;

  /** The "delete the account" question is open. */
  let deleting = $state(false);
</script>

<PageFrame title="Account & Sync" back={() => route.back('preferences')}>
  {#snippet footer()}
    {#if !sync.signedIn}
      <button type="submit" form="ms-form" class="m-btn primary" disabled={sync.busy}>
        {sync.busy ? 'Signing in…' : 'Sign in'}
      </button>
    {/if}
  {/snippet}

  {#if sync.signedIn}
    <!-- The account and what is true about the sync. -->
    <section class="m-group first" aria-label="Account">
      <div class="m-card hero {line.tone}">
        <div class="who">
          <span class="avatar" aria-hidden="true">
            {accountInitials(sync.status?.settings.email ?? '')}
          </span>
          <span class="tx">
            <span class="mail">{sync.status?.settings.email}</span>
            <span class="srv">
              Signed in · {serverHost(sync.status?.settings.server_url ?? '')}
            </span>
          </span>
        </div>
        <div class="state" role="status" aria-live="polite">
          <span class="mark" aria-hidden="true">
            <MobileIcon
              name={line.tone === 'ok'
                ? 'check'
                : line.tone === 'offline'
                  ? 'link-off'
                  : line.tone === 'failed' || line.tone === 'attention'
                    ? 'alert'
                    : 'refresh'}
              size={20}
            />
          </span>
          <span class="big">{line.label}</span>
        </div>
        <p class="facts">
          Last sync <strong>{lastSync}</strong> · {plural(hosts.hosts.length, 'host')}, {plural(
            hosts.identities.length,
            'key',
          )}
        </p>
        {#if line.tone === 'failed' && sync.status?.last_error}
          <p class="m-error flush" role="alert">{sync.status.last_error}</p>
        {:else if line.tone === 'offline'}
          <p class="note flush">Local work and SSH sessions keep running.</p>
        {/if}
        <button
          type="button"
          class="m-btn primary"
          disabled={sync.busy || offline}
          onclick={() => void sync.syncNow()}
        >
          <MobileIcon name="refresh" />
          {sync.busy ? 'Syncing…' : 'Sync now'}
        </button>
      </div>
    </section>

    {#if sync.conflicts.length > 0}
      <section class="m-group" aria-labelledby="ms-conflicts">
        <h2 class="m-lbl" id="ms-conflicts">
          Conflicts <span class="count">{sync.conflicts.length}</span>
        </h2>
        <ul class="conflicts">
          {#each sync.conflicts as conflict (conflict.record_id)}
            {@const changed = differences(conflict)}
            <li class="m-card conflict">
              <p class="record">
                <span class="name">{recordName(conflict)}</span>
                <span class="kind">{KINDS[conflict.kind] ?? conflict.kind}</span>
              </p>
              {#if conflict.remote === null}
                <p class="note flush">Deleted on the server, changed on this device.</p>
              {:else if conflict.local === null}
                <p class="note flush">Deleted on this device, changed on the server.</p>
              {:else}
                {#each changed.slice(0, MAX_DIFFERENCES) as row (row.field)}
                  <dl class="diff">
                    <dt>{row.field}</dt>
                    <dd><span>This device</span> {row.local}</dd>
                    <dd><span>Server</span> {row.server}</dd>
                  </dl>
                {/each}
                {#if changed.length > MAX_DIFFERENCES}
                  <p class="note flush">
                    and {changed.length - MAX_DIFFERENCES} more field{changed.length -
                      MAX_DIFFERENCES ===
                    1
                      ? ''
                      : 's'}
                  </p>
                {/if}
              {/if}
              <div class="choices">
                <button
                  type="button"
                  class="m-btn outline"
                  disabled={sync.busy}
                  onclick={() => void sync.resolve(conflict.record_id, false)}
                >
                  Take the server’s copy
                </button>
                <button
                  type="button"
                  class="m-btn outline"
                  disabled={sync.busy}
                  onclick={() => void sync.resolve(conflict.record_id, true)}
                >
                  Keep this device’s copy
                </button>
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="m-group" aria-labelledby="ms-devices">
      <h2 class="m-lbl" id="ms-devices">
        Devices {#if sync.devicesLoaded}<span class="count">{sync.devices.length}</span>{/if}
      </h2>
      <div class="m-card">
        {#each sync.devices as entry (entry.id)}
          <SettingsRow
            icon={KIND_ICON[deviceKind(entry.name)]}
            title={entry.name}
            sub={lastSeenText(entry.last_seen_at, now)}
            status={entry.current ? 'live' : undefined}
            label={`${entry.name}, ${entry.current ? 'this device, ' : ''}${lastSeenText(entry.last_seen_at, now)}`}
            onclick={() => (device = entry)}
          >
            {#snippet trailing()}
              {#if entry.current}<span class="pill">This device</span>{/if}
            {/snippet}
          </SettingsRow>
        {:else}
          {#if sync.devicesLoading}
            <p class="empty" role="status">Reading the devices…</p>
          {:else if sync.devicesError}
            <div class="empty">
              <p class="m-error flush" role="alert">{sync.devicesError}</p>
              <button type="button" class="m-textbtn" onclick={() => void sync.loadDevices()}>
                Try again
              </button>
            </div>
          {:else}
            <p class="empty">No devices.</p>
          {/if}
        {/each}
      </div>
    </section>

    <section class="m-group" aria-label="Account actions">
      <div class="m-card">
        <SettingsRow
          icon="cloud"
          title={configuring ? 'Hide the form' : 'Change server or account'}
          onclick={() => (configuring = !configuring)}
        />
        <SettingsRow
          icon="logout"
          title="Sign out"
          sub="Hosts and preferences stay on this device"
          onclick={signOut}
        />
      </div>
      {#if configuring}
        {@render form()}
      {/if}
    </section>

    <section class="m-group" aria-labelledby="ms-delete">
      <div class="m-card danger">
        <div class="del">
          <h2 id="ms-delete"><MobileIcon name="trash" /> Delete account</h2>
          <p>
            Permanently removes your account and the hosts, keys and settings synced to Termru. Data
            stored on your devices stays.
          </p>
          <button
            type="button"
            class="m-btn danger"
            disabled={sync.busy || offline}
            onclick={() => (deleting = true)}
          >
            Delete account…
          </button>
        </div>
      </div>
    </section>
  {:else}
    <section class="m-group first" aria-label="Sync is off">
      <div class="intro">
        <span class="cloud" aria-hidden="true"><MobileIcon name="cloud" size={28} /></span>
        <h2>Sync your library</h2>
        <p>
          Termru has no sync service of its own: you point it at a server you run yourself. The
          first sign-in with a new email or username creates the account on that server.
        </p>
      </div>
    </section>
    <section class="m-group" aria-labelledby="ms-signin">
      <h2 class="m-lbl" id="ms-signin">Sign in</h2>
      {@render form()}
      <div class="m-card plain">
        <SettingsRow
          icon="book"
          title="How to run a sync server"
          sub="Self-hosting guide"
          external
          onclick={() => void openUrl(SYNC_SERVER_GUIDE_URL).catch(() => {})}
        />
      </div>
    </section>
    <section class="m-group" aria-label="What syncs">
      <div class="m-card">
        <SettingsRow
          icon="cloud-check"
          title="Syncs"
          sub="Hosts and folders, identities (names, comments, fingerprints), preferences, and saved SSH passwords when encrypted backup is enabled"
          wrap
        />
        <SettingsRow
          icon="lock"
          title="Stays on this device"
          sub="Key passphrases, private keys, host key decisions"
          wrap
        />
      </div>
      <p class="m-note">
        When password backup is enabled, saved SSH passwords are encrypted on this device before
        sync. Your account password is also used to sign in to the server, so choose a trusted
        server and use HTTPS. An administrator can disable password backup.
      </p>
      <p class="m-note">Local work and SSH sessions never wait for sync.</p>
    </section>
  {/if}
</PageFrame>

{#snippet form()}
  <form id="ms-form" class="m-form" onsubmit={signIn} oninput={() => (dirty = true)} novalidate>
    <div class="m-card">
      <MField
        label="Server address"
        id="ms-server"
        type="url"
        mono
        placeholder="https://sync.example.com"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        inputmode="url"
        bind:value={serverUrl}
        error={shown('server')}
        hint={serverUrlWarning(serverUrl)}
        onblur={() => touch('server')}
      />
      <MField
        label="Email or username"
        id="ms-email"
        type="text"
        autocomplete="username"
        autocapitalize="off"
        spellcheck={false}
        bind:value={email}
        error={shown('email')}
        onblur={() => touch('email')}
      />
      <MField
        label="Password"
        id="ms-password"
        type="password"
        autocomplete="current-password"
        bind:value={password}
        error={shown('password')}
        hint="At least 4 characters. Used once to sign in; this device keeps a token, not the password."
        onblur={() => touch('password')}
      />
      <MField
        label="Device name"
        id="ms-device"
        optional
        placeholder="Pixel 9"
        bind:value={deviceName}
      />
    </div>
    {#if sync.error && !sync.signedIn}
      <p class="m-error" role="alert">{sync.error}</p>
    {/if}
    {#if sync.signedIn}
      <button type="submit" class="m-btn primary submit" disabled={sync.busy}>
        {sync.busy ? 'Signing in…' : 'Sign in'}
      </button>
    {/if}
  </form>
{/snippet}

<!-- One device: what can be done with it. -->
<BottomSheet
  open={device !== null}
  onclose={() => (device = null)}
  title={device?.name ?? 'Device'}
  description={device ? lastSeenText(device.last_seen_at, now) : undefined}
>
  {#if device}
    {@const entry = device}
    <ul class="sheet-rows">
      <li>
        <button type="button" class="sheet-row" onclick={() => startRename(entry)}>
          <MobileIcon name="pencil" /><span class="grow">Rename</span>
        </button>
      </li>
      <li>
        <button type="button" class="sheet-row" onclick={() => void copyDeviceId(entry)}>
          <MobileIcon name="copy" /><span class="grow">Copy the device ID</span>
        </button>
      </li>
      {#if !entry.current}
        <li>
          <button
            type="button"
            class="sheet-row danger"
            onclick={() => {
              revoking = entry;
              device = null;
            }}
          >
            <MobileIcon name="logout" /><span class="grow">Sign out this device</span>
          </button>
        </li>
      {/if}
    </ul>
  {/if}
</BottomSheet>

<SessionDialog
  open={renaming !== null}
  title="Rename device"
  description="The name shows in the device list of your account, on every device."
  onclose={() => {
    if (!working) renaming = null;
  }}
  onsubmit={submitRename}
>
  <div class="m-card">
    <MField
      label="Device name"
      id="ms-rename"
      bind:value={newName}
      error={renameError || null}
      maxlength={64}
      data-autofocus
    />
  </div>
  {#snippet actions()}
    <button type="button" disabled={working} onclick={() => (renaming = null)}>Cancel</button>
    <button type="submit" class="primary" disabled={working}>Save</button>
  {/snippet}
</SessionDialog>

<SessionDialog
  open={revoking !== null}
  title="Sign out this device?"
  description={revoking
    ? `${revoking.name} stops syncing until it signs in again. Its own hosts and keys stay on it.`
    : undefined}
  onclose={() => {
    if (!working) revoking = null;
  }}
>
  {#snippet actions()}
    <button
      type="button"
      class="primary"
      data-autofocus
      disabled={working}
      onclick={() => (revoking = null)}
    >
      Cancel
    </button>
    <button
      type="button"
      class="danger-outline"
      disabled={working}
      onclick={() => void confirmRevoke()}
    >
      Sign out device
    </button>
  {/snippet}
</SessionDialog>

<DeleteAccountDialog open={deleting} onclose={() => (deleting = false)} />

<style>
  .hero {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    padding: var(--termru-space-16);
    overflow: hidden;
    background:
      radial-gradient(
        circle at 100% 0%,
        color-mix(in srgb, var(--termru-live) 14%, transparent),
        transparent 55%
      ),
      var(--termru-raised);
  }

  .hero.attention,
  .hero.failed {
    background:
      radial-gradient(
        circle at 100% 0%,
        color-mix(in srgb, var(--termru-warn) 14%, transparent),
        transparent 55%
      ),
      var(--termru-raised);
  }

  .who {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
  }

  .avatar {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: hsl(44 var(--av-bg, 26% 21%));
    color: hsl(44 var(--av-fg, 52% 74%));
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
  }

  .who .tx {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .mail {
    overflow: hidden;
    font-size: 15px;
    line-height: 20px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .srv {
    overflow: hidden;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .state {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    margin-top: var(--termru-space-8);
  }

  .mark {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--termru-raised-2);
    color: var(--termru-text-2);
  }

  .ok .mark {
    background: color-mix(in srgb, var(--termru-live) 18%, transparent);
    color: var(--termru-live-text);
  }

  .attention .mark,
  .offline .mark {
    color: var(--termru-warn-text);
  }

  .failed .mark {
    color: var(--termru-err-text);
  }

  .big {
    font-size: 28px;
    line-height: 32px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .facts {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }

  .facts strong {
    color: var(--termru-text);
    font-weight: 600;
  }

  .note {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 13px;
    line-height: 16px;
  }

  .flush {
    margin: 0;
  }

  .hero .m-btn {
    margin-top: var(--termru-space-8);
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--termru-space-4);
    margin: 0;
    padding: var(--termru-space-16);
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .conflicts {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .conflict {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    padding: var(--termru-space-16);
  }

  .record {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--termru-space-8);
    margin: 0;
    font-size: 17px;
    line-height: 24px;
  }

  .record .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .kind {
    flex: none;
    padding: 0 var(--termru-space-8);
    border-radius: 8px;
    background: var(--termru-accent-soft);
    color: var(--termru-accent-text);
    font-size: 13px;
    line-height: 24px;
    font-weight: 600;
  }

  .diff {
    margin: 0;
    font-size: 13px;
    line-height: 16px;
  }

  .diff dt {
    color: var(--termru-text-3);
    font-family: var(--termru-font-mono);
  }

  .diff dd {
    display: flex;
    gap: var(--termru-space-8);
    margin: 0;
    overflow-wrap: anywhere;
    font-family: var(--termru-font-mono);
    font-size: 13px;
  }

  .diff dd span {
    flex: none;
    min-width: 72px;
    color: var(--termru-text-2);
    font-family: var(--termru-font-sans, inherit);
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    margin-top: var(--termru-space-8);
  }

  .choices :global(.m-btn) {
    min-height: 48px;
  }

  .del {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
    padding: var(--termru-space-12);
  }

  .del h2 {
    display: flex;
    align-items: center;
    gap: var(--termru-space-12);
    margin: 0;
    color: var(--termru-err-text);
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .del p {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .del .m-btn {
    margin-top: var(--termru-space-4);
  }

  .intro {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--termru-space-8);
    padding: var(--termru-space-8) var(--termru-space-4) 0;
  }

  .cloud {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 20px;
    background: var(--termru-accent-soft);
    color: var(--termru-accent-text);
  }

  .intro h2 {
    margin: var(--termru-space-8) 0 0;
    font-size: 28px;
    line-height: 32px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .intro p {
    margin: 0;
    color: var(--termru-text-2);
    font-size: 15px;
    line-height: 20px;
  }

  .m-form {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-8);
  }

  .m-form .submit {
    margin-top: var(--termru-space-8);
  }

  .plain {
    margin-top: var(--termru-space-12);
  }

  .m-card.hero .m-btn {
    width: 100%;
  }

  :global(.sheet-rows .sheet-row.danger),
  :global(.sheet-rows .sheet-row.danger .mobile-icon) {
    color: var(--termru-err-text);
  }
</style>
