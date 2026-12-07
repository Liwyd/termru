<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import BottomSheet from '../components/BottomSheet.svelte';
  import SessionDialog from '../components/SessionDialog.svelte';
  import { hasExecFields } from '../forwards';
  import { HostForm, newHost } from '../host-form.svelte';
  import { execApproval } from '../stores/exec-approval.svelte';
  import { api } from '../ipc';
  import { connectFlow } from '../stores/connect.svelte';
  import { errorMessage, hosts } from '../stores/hosts.svelte';
  import { route } from '../stores/route.svelte';
  import { unsaved } from '../stores/unsaved.svelte';
  import type { HostField } from '../validation';
  import type { AuthKind, ForwardKind, Host } from '../types';
  import ChoiceSheet from './ChoiceSheet.svelte';
  import MField from './MField.svelte';
  import MobileIcon from './MobileIcon.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import SwitchRow from './SwitchRow.svelte';

  /** The fields that live in Advanced: a refusal for one of them opens it. */
  const ADVANCED_FIELDS = new Set<HostField>([
    'term',
    'keepalive',
    'jump',
    'forwards',
    'env',
    'startup',
    'authOrder',
  ]);
  /** The control that takes the focus when its field is refused. */
  const FIELD_IDS: Partial<Record<HostField, string>> = {
    name: 'he-name',
    address: 'he-address',
    port: 'he-port',
    username: 'he-user',
    term: 'he-term',
    keepalive: 'he-keepalive',
    startup: 'he-startup',
    description: 'he-notes',
  };

  let { host }: { host: Host | null } = $props();
  const base = untrack(() => host ?? newHost());
  const form = untrack(
    () => new HostForm(host, { lookup: (id) => hosts.hosts.find((entry) => entry.id === id) }),
  );
  const authLabels: Record<AuthKind, string> = {
    password: 'Password',
    private_key: 'Private key',
    keyboard_interactive: 'Server prompts',
    agent: 'SSH agent',
  };
  let busy = $state(false);
  let stored = $state(false);
  let removing = $state(false);
  let error = $state('');
  let advanced = $state(false);
  let approve = $state(false);
  /** The sheets of the editor: the key, the folder and the tags are picked from a list. */
  let sheet = $state<'identity' | 'folder' | 'tags' | null>(null);
  const identity = $derived(hosts.identities.find((entry) => entry.id === form.identityId));
  const folder = $derived(hosts.folderOptions.find((entry) => entry.id === form.groupId));
  const tagsOf = $derived(hosts.tags.filter((tag) => form.tags.includes(tag.id)));
  const otherHosts = $derived(
    hosts.hosts.filter((entry) => entry.id !== form.hostId && !form.jumpChain.includes(entry.id)),
  );
  const orderChoices = $derived(
    (['password', 'private_key', 'keyboard_interactive'] as const).filter(
      (method) =>
        (method !== 'private_key' || form.authType === 'private_key') &&
        !form.authOrder?.includes(method),
    ),
  );

  function chooseAuth(type: 'password' | 'private_key'): void {
    form.authType = type;
    if (type === 'private_key' && !form.identityId) form.identityId = hosts.identities[0]?.id ?? '';
  }
  const authoredExec = $derived(
    form.startupCommand.trim() !== (base.startup_command ?? '') ||
      JSON.stringify(form.toHost().forwards ?? []) !== JSON.stringify(base.forwards ?? []) ||
      JSON.stringify(form.toHost().env ?? []) !== JSON.stringify(base.env ?? []),
  );
  onMount(() => unsaved.hold(() => form.dirty));

  $effect(() => {
    if (host?.auth.type !== 'password') return;
    let cancelled = false;
    void api
      .secretHas(host.id, 'password')
      .then((value) => {
        if (!cancelled) stored = value;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    error = '';
    form.submit();
    if (form.firstInvalid) {
      // The reason is next to the field; Advanced opens when the field is inside it.
      const first = form.firstInvalid;
      if (ADVANCED_FIELDS.has(first)) advanced = true;
      await tick();
      const id = FIELD_IDS[first];
      if (id) document.getElementById(id)?.focus();
      return;
    }
    if (form.authType === 'agent' || form.authOrder?.includes('agent')) {
      error = 'Choose password, private key, or server prompts for Android.';
      advanced = true;
      return;
    }
    busy = true;
    try {
      const draft = form.toHost();
      const saved = await hosts.save(draft, {
        approveExec: authoredExec && approve && hasExecFields(draft),
      });
      if (!saved) {
        error = hosts.saveError ?? 'Could not save the host.';
        return;
      }
      route.back('hosts', { force: true });
      if (event.submitter?.getAttribute('value') === 'connect') {
        // The step back through the history must finish before the session
        // page is pushed on top of Hosts.
        await route.whenIdle();
        await connectFlow.request(saved);
      }
    } finally {
      busy = false;
    }
  }

  async function forget(kind: 'password' | 'passphrase'): Promise<void> {
    if (!host || busy) return;
    busy = true;
    error = '';
    try {
      await api.secretDelete(host.id, kind);
      if (kind === 'password') stored = false;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }

  async function remove(): Promise<void> {
    if (!host || busy) return;
    busy = true;
    error = '';
    try {
      await api.secretDelete(host.id, 'password');
      if (await hosts.remove(host.id)) route.back('hosts', { force: true });
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = false;
    }
  }
</script>

<PageFrame
  title={host ? 'Edit host' : 'New host'}
  back={() => route.back('hosts')}
  backIcon="x"
  backLabel="Cancel"
>
  {#snippet actions()}
    <button type="submit" form="he-form" class="m-textbtn" value="save" disabled={busy}>
      Save
    </button>
  {/snippet}
  {#snippet footer()}
    <div class="foot-buttons">
      <button type="submit" form="he-form" class="m-btn outline" value="connect" disabled={busy}>
        Save and connect
      </button>
      <button type="submit" form="he-form" class="m-btn primary" value="save" disabled={busy}>
        Save host
      </button>
    </div>
  {/snippet}

  <form id="he-form" class="mobile-form host-form" onsubmit={save} novalidate>
    <section class="m-group first" aria-labelledby="he-basics">
      <h2 class="m-lbl" id="he-basics">Basics</h2>
      <div class="m-card">
        <MField
          label="Name"
          id="he-name"
          bind:value={form.name}
          maxlength={128}
          error={form.errorFor('name')}
          onblur={() => form.touch('name')}
          oninput={() => form.edited('name')}
        />
        <div class="m-split">
          <MField
            label="Hostname or IP address"
            id="he-address"
            mono
            bind:value={form.address}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            invalid={form.errorFor('address') !== null}
            onblur={() => form.touch('address')}
            oninput={() => form.edited('address')}
          />
          <MField
            label="Port"
            id="he-port"
            mono
            narrow
            bind:value={form.portText}
            inputmode="numeric"
            maxlength={5}
            invalid={form.errorFor('port') !== null}
            onblur={() => form.touch('port')}
            oninput={() => form.edited('port')}
          />
        </div>
        {#each [form.errorFor('address'), form.errorFor('port')] as message, index (index)}
          {#if message}<p class="m-hint" role="alert">{message}</p>{/if}
        {/each}
        <MField
          label="Username"
          id="he-user"
          mono
          bind:value={form.username}
          autocomplete="username"
          autocapitalize="off"
          spellcheck={false}
          error={form.errorFor('username')}
          onblur={() => form.touch('username')}
          oninput={() => form.edited('username')}
        />
      </div>
    </section>

    <section class="m-group" aria-labelledby="he-auth">
      <h2 class="m-lbl" id="he-auth">Authentication</h2>
      <div class="m-card">
        <div class="m-seg" role="radiogroup" aria-label="Authentication">
          <button
            type="button"
            role="radio"
            aria-checked={form.authType === 'password'}
            onclick={() => chooseAuth('password')}
          >
            {#if form.authType === 'password'}<MobileIcon name="check" size={20} />{/if}<span>
              Password
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={form.authType === 'private_key'}
            onclick={() => chooseAuth('private_key')}
          >
            {#if form.authType === 'private_key'}<MobileIcon name="check" size={20} />{/if}<span>
              Private key
            </span>
          </button>
          {#if form.authType === 'agent'}
            <button type="button" role="radio" aria-checked="true" disabled>
              SSH agent (desktop)
            </button>
          {/if}
        </div>
        {#if form.authType === 'private_key'}
          {#if hosts.identities.length}
            <SettingsRow
              compact
              title="Private key"
              value={identity?.name ?? 'Choose a key'}
              chevron
              onclick={() => (sheet = 'identity')}
            />
          {:else}
            <p class="m-hint quiet">Import or generate a key from Keys first.</p>
          {/if}
          {#if form.errorFor('identity')}
            <p class="m-hint" role="alert">{form.errorFor('identity')}</p>
          {/if}
        {/if}
        {#if stored}
          <SettingsRow
            compact
            title="Forget saved password"
            tone="danger"
            onclick={() => void forget('password')}
          />
        {:else if host?.auth.type === 'private_key'}
          <SettingsRow
            compact
            title="Forget saved passphrase"
            tone="danger"
            onclick={() => void forget('passphrase')}
          />
        {/if}
      </div>
    </section>

    <section class="m-group" aria-labelledby="he-org">
      <h2 class="m-lbl" id="he-org">Organize</h2>
      <div class="m-card">
        <SettingsRow
          compact
          title="Folder"
          value={folder?.label ?? 'No folder'}
          chevron
          onclick={() => (sheet = 'folder')}
        />
        {#if hosts.tags.length}
          <div class="m-fld tags">
            <span class="lb" id="he-tags-lb">Tags</span>
            <div class="m-chips" role="group" aria-labelledby="he-tags-lb">
              {#each tagsOf as tag (tag.id)}
                <button
                  type="button"
                  class="m-chip"
                  aria-label={`Remove tag ${tag.name}`}
                  onclick={() => form.toggleTag(tag.id)}
                >
                  #{tag.name}<MobileIcon name="x" size={20} />
                </button>
              {/each}
              <button type="button" class="m-chip add" onclick={() => (sheet = 'tags')}>
                <MobileIcon name="plus" size={20} />Add tag
              </button>
            </div>
          </div>
        {/if}
        <SwitchRow
          icon="star"
          title="Favorite"
          checked={form.favorite}
          onchange={(value) => (form.favorite = value)}
        />
        <div class="m-fld">
          <label for="he-notes">Notes</label>
          <textarea
            id="he-notes"
            rows="2"
            bind:value={form.description}
            aria-invalid={form.errorFor('description') ? 'true' : undefined}
            onblur={() => form.touch('description')}></textarea>
        </div>
        {#if form.errorFor('description')}
          <p class="m-hint" role="alert">{form.errorFor('description')}</p>
        {/if}
      </div>
    </section>

    <section class="m-group" aria-labelledby="he-adv">
      <div class="m-card">
        <button
          type="button"
          class="m-row"
          id="he-adv"
          aria-expanded={advanced}
          aria-controls="he-adv-body"
          onclick={() => (advanced = !advanced)}
        >
          <span class="tile" aria-hidden="true"><MobileIcon name="sliders" /></span>
          <span class="tx">
            <span class="t">Advanced</span>
            <span class="s">Jump hosts, forwards, environment</span>
          </span>
          <span class="chev" class:open={advanced}><MobileIcon name="chev-d" /></span>
        </button>
        {#if advanced}
          <div id="he-adv-body" class="adv">
            <div class="m-split">
              <MField
                label="Terminal type"
                id="he-term"
                mono
                bind:value={form.term}
                invalid={form.errorFor('term') !== null}
                onblur={() => form.touch('term')}
              />
              <MField
                label="Keepalive (s)"
                id="he-keepalive"
                mono
                narrow
                bind:value={form.keepaliveText}
                inputmode="numeric"
                placeholder="Auto"
                invalid={form.errorFor('keepalive') !== null}
                onblur={() => form.touch('keepalive')}
              />
            </div>
            {#each [form.errorFor('term'), form.errorFor('keepalive')] as message, index (index)}
              {#if message}<p class="m-hint" role="alert">{message}</p>{/if}
            {/each}

            <fieldset class="grp">
              <legend class="m-sub">Jump hosts</legend>
              {#each form.jumpChain as hop, index (hop)}
                <div class="m-row compact">
                  <span class="tx">
                    <span class="t">
                      {hosts.hosts.find((entry) => entry.id === hop)?.name ?? 'Missing host'}
                    </span>
                  </span>
                  <button
                    type="button"
                    class="m-act"
                    aria-label="Move jump host up"
                    disabled={index === 0}
                    onclick={() => form.moveHop(hop, -1)}
                  >
                    <MobileIcon name="arrow-u" />
                  </button>
                  <button
                    type="button"
                    class="m-act"
                    aria-label="Move jump host down"
                    disabled={index === form.jumpChain.length - 1}
                    onclick={() => form.moveHop(hop, 1)}
                  >
                    <MobileIcon name="arrow-d" />
                  </button>
                  <button
                    type="button"
                    class="m-act"
                    aria-label="Remove jump host"
                    onclick={() => form.removeHop(hop)}
                  >
                    <MobileIcon name="x" />
                  </button>
                </div>
              {/each}
              {#if form.canAddHop}
                <div class="m-fld">
                  <label for="he-hop">Add a jump host</label>
                  <select
                    id="he-hop"
                    aria-label="Add jump host"
                    value=""
                    onchange={(event) => {
                      if (event.currentTarget.value) form.addHop(event.currentTarget.value);
                      event.currentTarget.value = '';
                    }}
                  >
                    <option value="">Choose a host…</option>
                    {#each otherHosts as entry (entry.id)}
                      <option value={entry.id}>{entry.name}</option>
                    {/each}
                  </select>
                </div>
              {/if}
              {#if form.errorFor('jump')}<p class="m-hint" role="alert">
                  {form.errorFor('jump')}
                </p>{/if}
            </fieldset>

            <fieldset class="grp">
              <legend class="m-sub">Authentication order</legend>
              <SwitchRow
                title="Customize order"
                checked={form.authOrder !== null}
                onchange={(value) => form.setCustomAuthOrder(value)}
              />
              {#if form.authOrder}
                {#each form.authOrder as method, index (method)}
                  <div class="m-row compact">
                    <span class="tx"><span class="t">{authLabels[method]}</span></span>
                    <button
                      type="button"
                      class="m-act"
                      aria-label="Move method up"
                      disabled={index === 0}
                      onclick={() => form.moveAuth(method, -1)}
                    >
                      <MobileIcon name="arrow-u" />
                    </button>
                    <button
                      type="button"
                      class="m-act"
                      aria-label="Move method down"
                      disabled={index === form.authOrder.length - 1}
                      onclick={() => form.moveAuth(method, 1)}
                    >
                      <MobileIcon name="arrow-d" />
                    </button>
                    <button
                      type="button"
                      class="m-act"
                      aria-label="Remove method"
                      onclick={() => form.removeAuth(method)}
                    >
                      <MobileIcon name="x" />
                    </button>
                  </div>
                {/each}
                <div class="m-fld">
                  <label for="he-method">Add a method</label>
                  <select
                    id="he-method"
                    aria-label="Add authentication method"
                    value=""
                    onchange={(event) => {
                      if (event.currentTarget.value)
                        form.addAuth(event.currentTarget.value as AuthKind);
                      event.currentTarget.value = '';
                    }}
                  >
                    <option value="">Choose a method…</option>
                    {#each orderChoices as method (method)}
                      <option value={method}>{authLabels[method]}</option>
                    {/each}
                  </select>
                </div>
              {/if}
              {#if form.errorFor('authOrder')}
                <p class="m-hint" role="alert">{form.errorFor('authOrder')}</p>
              {/if}
            </fieldset>

            <fieldset class="grp">
              <legend class="m-sub">Port forwards</legend>
              {#each form.forwardRows as row, index (row.key)}
                <div class="fwd">
                  <div class="m-row compact">
                    <span class="tx"><span class="t">Forward {index + 1}</span></span>
                    <button
                      type="button"
                      class="m-act"
                      aria-label="Remove forward"
                      onclick={() => form.removeForward(row.key)}
                    >
                      <MobileIcon name="trash" />
                    </button>
                  </div>
                  <SwitchRow
                    title="Enabled"
                    checked={row.enabled}
                    onchange={(value) => (row.enabled = value)}
                  />
                  <div class="m-fld">
                    <label for="he-kind-{row.key}">Kind</label>
                    <select
                      id="he-kind-{row.key}"
                      value={row.kind}
                      onchange={(event) =>
                        form.setForwardKind(row, event.currentTarget.value as ForwardKind)}
                    >
                      <option value="local">Local</option>
                      <option value="remote">Remote</option>
                      <option value="dynamic">SOCKS5</option>
                    </select>
                  </div>
                  <div class="m-split">
                    <MField
                      label="Bind address"
                      id="he-bind-{row.key}"
                      mono
                      bind:value={row.bindAddress}
                      placeholder="Loopback"
                    />
                    <MField
                      label="Bind port"
                      id="he-bport-{row.key}"
                      mono
                      narrow
                      bind:value={row.bindPortText}
                      inputmode="numeric"
                    />
                  </div>
                  {#if row.kind !== 'dynamic'}
                    <div class="m-split">
                      <MField
                        label="Target host"
                        id="he-thost-{row.key}"
                        mono
                        bind:value={row.targetHost}
                      />
                      <MField
                        label="Target port"
                        id="he-tport-{row.key}"
                        mono
                        narrow
                        bind:value={row.targetPortText}
                        inputmode="numeric"
                      />
                    </div>
                  {/if}
                  {#if form.submitted && form.forwardCheck.rows[index]}
                    {#each Object.values(form.forwardCheck.rows[index]).filter(Boolean) as issue (issue)}
                      <p class="m-hint" role="alert">{issue}</p>
                    {/each}
                  {/if}
                </div>
              {/each}
              <SettingsRow
                compact
                title="Add port forward"
                tone="accent"
                disabled={!form.canAddForward}
                onclick={() => form.addForward()}
              />
              {#if !form.canAddForward}
                <p class="m-hint quiet">The host cannot have more port forwards.</p>
              {/if}
            </fieldset>

            <fieldset class="grp">
              <legend class="m-sub">Remote startup</legend>
              <MField
                label="Startup command"
                id="he-startup"
                mono
                bind:value={form.startupCommand}
                spellcheck={false}
                autocapitalize="off"
                error={form.errorFor('startup')}
              />
              {#each form.envRows as row (row.key)}
                <div class="m-split env">
                  <MField
                    label="Name"
                    id="he-envn-{row.key}"
                    mono
                    bind:value={row.name}
                    spellcheck={false}
                    autocapitalize="off"
                  />
                  <MField label="Value" id="he-envv-{row.key}" mono bind:value={row.value} />
                  <button
                    type="button"
                    class="m-act"
                    aria-label="Remove environment variable"
                    onclick={() => form.removeEnv(row.key)}
                  >
                    <MobileIcon name="x" />
                  </button>
                </div>
              {/each}
              <SettingsRow
                compact
                title="Add environment variable"
                tone="accent"
                disabled={!form.canAddEnv}
                onclick={() => form.addEnv()}
              />
              {#if form.errorFor('env')}<p class="m-hint" role="alert">
                  {form.errorFor('env')}
                </p>{/if}
              {#if authoredExec && hasExecFields(form.toHost())}
                <SwitchRow
                  title="Apply these startup and exposed forwarding settings when connecting"
                  checked={approve}
                  onchange={(value) => (approve = value)}
                />
              {/if}
              {#if host && hasExecFields(host)}
                <SettingsRow
                  compact
                  title="Review saved settings"
                  chevron
                  onclick={() => void execApproval.show(host.id)}
                />
              {/if}
            </fieldset>
          </div>
        {/if}
      </div>
    </section>

    {#if error}<p class="m-error" role="alert">{error}</p>{/if}

    {#if host}
      <section class="m-group" aria-label="Remove host">
        {#if removing}
          <div class="m-card danger remove">
            <p>Remove {host.name} from saved hosts?</p>
            <div class="foot-buttons">
              <button
                type="button"
                class="m-btn outline"
                disabled={busy}
                onclick={() => (removing = false)}
              >
                Keep host
              </button>
              <button
                type="button"
                class="m-btn danger"
                disabled={busy}
                onclick={() => void remove()}
              >
                Remove host
              </button>
            </div>
          </div>
        {:else}
          <div class="m-card">
            <SettingsRow
              icon="trash"
              title="Remove host…"
              tone="danger"
              disabled={busy}
              onclick={() => (removing = true)}
            />
          </div>
        {/if}
      </section>
    {/if}
  </form>
</PageFrame>

<ChoiceSheet
  open={sheet === 'identity'}
  onclose={() => (sheet = null)}
  title="Private key"
  description="Private keys stay in the Android Keystore on this phone."
  options={hosts.identities.map((entry) => ({
    value: entry.id,
    label: entry.name,
    sub: entry.fingerprint ?? undefined,
  }))}
  value={form.identityId}
  onpick={(value) => {
    form.identityId = value;
    form.touch('identity');
    sheet = null;
  }}
/>

<ChoiceSheet
  open={sheet === 'folder'}
  onclose={() => (sheet = null)}
  title="Folder"
  options={[
    { value: '', label: 'No folder' },
    ...hosts.folderOptions.map((entry) => ({ value: entry.id, label: entry.label })),
  ]}
  value={form.groupId}
  onpick={(value) => {
    form.groupId = value;
    sheet = null;
  }}
/>

<BottomSheet
  open={sheet === 'tags'}
  onclose={() => (sheet = null)}
  title="Tags"
  description="Pick the tags this host carries."
>
  <ul class="sheet-rows">
    {#each hosts.tags as tag (tag.id)}
      <li>
        <button
          type="button"
          class="sheet-row"
          role="checkbox"
          aria-checked={form.tags.includes(tag.id)}
          onclick={() => form.toggleTag(tag.id)}
        >
          <span class="box" class:on={form.tags.includes(tag.id)} aria-hidden="true">
            {#if form.tags.includes(tag.id)}<MobileIcon name="check" size={20} />{/if}
          </span>
          <span class="grow">#{tag.name}</span>
        </button>
      </li>
    {/each}
  </ul>
</BottomSheet>

<SessionDialog
  open={unsaved.question !== null}
  title="Discard changes?"
  description="Changes to this host have not been saved."
  onclose={() => unsaved.keep()}
>
  {#snippet actions()}
    <button type="button" data-autofocus onclick={() => unsaved.keep()}>Keep editing</button>
    <button type="button" class="danger-outline" onclick={() => unsaved.discard()}>Discard</button>
  {/snippet}
</SessionDialog>

<style>
  .host-form {
    display: block;
    margin: 0;
  }

  .foot-buttons {
    display: flex;
    gap: var(--termru-space-8);
  }

  .foot-buttons :global(.m-btn) {
    flex: 1;
    min-width: 0;
    padding: 0 var(--termru-space-12);
  }

  .chev {
    display: flex;
    color: var(--termru-text-3);
    transition: transform var(--motion-nav) var(--ease-out);
  }

  .chev.open {
    transform: rotate(180deg);
  }

  .tags {
    padding-bottom: var(--termru-space-12);
  }

  .tags .m-chips {
    margin-top: var(--termru-space-8);
  }

  .adv {
    padding-top: var(--termru-space-4);
  }

  .grp {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  .grp > :global(.m-row) {
    border-radius: 0;
  }

  .fwd {
    margin: var(--termru-space-4) 0;
    padding-bottom: var(--termru-space-8);
    border-radius: 16px;
    box-shadow: inset 0 0 0 1px var(--termru-line);
  }

  .env {
    align-items: center;
  }

  .remove {
    display: flex;
    flex-direction: column;
    gap: var(--termru-space-12);
    padding: var(--termru-space-16);
  }

  .remove p {
    margin: 0;
    font-size: 17px;
    line-height: 24px;
  }

  .box {
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 8px;
    box-shadow: inset 0 0 0 2px var(--termru-text-3);
    transition:
      background-color var(--motion-nav) var(--ease-out),
      box-shadow var(--motion-nav) var(--ease-out);
  }

  .box.on {
    background: var(--termru-accent);
    box-shadow: none;
    color: var(--termru-accent-ink);
  }
</style>
