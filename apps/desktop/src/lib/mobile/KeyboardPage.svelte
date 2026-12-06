<script lang="ts">
  import { patchPrefs } from '../prefs-edit';
  import { prefs } from '../stores/prefs.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import SwitchRow from './SwitchRow.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /**
   * Keyboard: what copying and pasting do, and what the extra keys above the
   * keyboard are. The extra keys are always on in a session; they have no
   * setting, so this page says what they do.
   */
  const terminal = $derived(prefs.prefs.terminal);
</script>

<PageFrame title="Keyboard" back={() => settingsUi.close()}>
  <section class="m-group" aria-labelledby="kb-copy">
    <h2 class="m-lbl" id="kb-copy">Copy and paste</h2>
    <div class="m-card">
      <SwitchRow
        title="Copy on select"
        sub="Selecting text in the terminal copies it to the clipboard."
        checked={terminal.copy_on_select}
        onchange={(value) => void patchPrefs((draft) => (draft.terminal.copy_on_select = value))}
      />
      <SwitchRow
        title="Confirm multi-line paste"
        sub="Ask before a paste of several lines reaches the shell. The shell runs each line as soon as it reads it."
        checked={terminal.confirm_multiline_paste}
        onchange={(value) =>
          void patchPrefs((draft) => (draft.terminal.confirm_multiline_paste = value))}
      />
    </div>
  </section>

  <section class="m-group" aria-labelledby="kb-keys">
    <h2 class="m-lbl" id="kb-keys">Extra keys</h2>
    <div class="m-card">
      <SettingsRow
        icon="keyboard"
        title="Esc, Tab, Ctrl, Alt and the arrows"
        sub="Ctrl, Alt and Shift stay on for the next key you press."
        wrap
      />
      <SettingsRow
        icon="code"
        title="Symbols, Home, End and page keys"
        sub="| / \ - ~ _ and the keys a phone keyboard hides, in a strip that scrolls sideways."
        wrap
      />
    </div>
    <p class="m-note">
      The extra keys sit above the keyboard in every session. The keyboard button at their end hides
      and shows it.
    </p>
  </section>
</PageFrame>
