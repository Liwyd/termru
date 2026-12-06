<script lang="ts">
  import { patchPrefs } from '../prefs-edit';
  import { SCROLLBACK, grouped, parseScrollback } from '../prefs-rules';
  import { prefs } from '../stores/prefs.svelte';
  import type { CursorStyle } from '../types';
  import ChoiceSheet from './ChoiceSheet.svelte';
  import NumberRow from './NumberRow.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import SwitchRow from './SwitchRow.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /** Terminal: the cursor and how much output stays in memory. */
  const CURSORS: { value: CursorStyle; label: string }[] = [
    { value: 'block', label: 'Block' },
    { value: 'bar', label: 'Bar' },
    { value: 'underline', label: 'Underline' },
  ];

  let cursorSheet = $state(false);
  const terminal = $derived(prefs.prefs.terminal);
  const cursorLabel = $derived(CURSORS.find((c) => c.value === terminal.cursor_style)?.label ?? '');
</script>

<PageFrame title="Terminal" back={() => settingsUi.close()}>
  <section class="m-group" aria-labelledby="tm-cursor">
    <h2 class="m-lbl" id="tm-cursor">Cursor</h2>
    <div class="m-card">
      <SettingsRow
        compact
        title="Cursor shape"
        value={cursorLabel}
        chevron
        onclick={() => (cursorSheet = true)}
      />
      <SwitchRow
        title="Cursor blink"
        sub="The cursor blinks while the terminal has focus."
        checked={terminal.cursor_blink}
        onchange={(value) => void patchPrefs((draft) => (draft.terminal.cursor_blink = value))}
      />
    </div>
  </section>

  <section class="m-group" aria-labelledby="tm-scroll">
    <h2 class="m-lbl" id="tm-scroll">History</h2>
    <div class="m-card">
      <NumberRow
        title="Scrollback"
        value={terminal.scrollback}
        parse={parseScrollback}
        format={grouped}
        unit="lines"
        onchange={(value) => void patchPrefs((draft) => (draft.terminal.scrollback = value))}
      />
    </div>
    <p class="m-note">
      Recent output kept in memory, from {grouped(SCROLLBACK.min)} to {grouped(SCROLLBACK.max)} lines.
    </p>
  </section>
</PageFrame>

<ChoiceSheet
  open={cursorSheet}
  onclose={() => (cursorSheet = false)}
  title="Cursor shape"
  description="The shape of the cursor in the terminal."
  options={CURSORS}
  value={terminal.cursor_style}
  onpick={(value) => {
    cursorSheet = false;
    void patchPrefs((draft) => (draft.terminal.cursor_style = value as CursorStyle));
  }}
/>
