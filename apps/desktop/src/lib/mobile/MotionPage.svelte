<script lang="ts">
  import { notify } from '../notify.svelte';
  import { patchPrefs } from '../prefs-edit';
  import { prefs } from '../stores/prefs.svelte';
  import type { MotionPreference } from '../types';
  import ChoiceSheet from './ChoiceSheet.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import SwitchRow from './SwitchRow.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /** Motion and accessibility, and the routine notices (they have no page of their own). */
  const MOTION: { value: MotionPreference; label: string; sub: string }[] = [
    { value: 'system', label: 'Follow the system', sub: 'Uses the Android animation setting' },
    { value: 'on', label: 'Reduce', sub: 'Screens change without moving' },
    { value: 'off', label: 'Keep full motion', sub: 'Standard motion' },
  ];

  let motionSheet = $state(false);
  const motionLabel = $derived(
    MOTION.find((option) => option.value === prefs.prefs.reduced_motion)?.label ?? '',
  );
</script>

<PageFrame title="Motion & accessibility" back={() => settingsUi.close()}>
  <section class="m-group" aria-labelledby="mo-motion">
    <h2 class="m-lbl" id="mo-motion">Motion</h2>
    <div class="m-card">
      <SettingsRow
        compact
        title="Reduce motion"
        value={motionLabel}
        chevron
        onclick={() => (motionSheet = true)}
      />
      <SwitchRow
        title="High-visibility focus"
        sub="A thicker focus ring on every control. Focus never relies on color alone."
        checked={prefs.prefs.focus_visibility}
        onchange={(value) => void patchPrefs((draft) => (draft.focus_visibility = value))}
      />
    </div>
  </section>

  <section class="m-group" aria-labelledby="mo-notices">
    <h2 class="m-lbl" id="mo-notices">Notices</h2>
    <div class="m-card">
      <SwitchRow
        title="Routine notices"
        sub="No sound. They never take terminal focus. Failures always show."
        checked={prefs.prefs.routine_notices}
        onchange={(value) => void patchPrefs((draft) => (draft.routine_notices = value))}
      />
      <SettingsRow
        icon="bolt"
        title="Preview notice"
        sub="Shows a sample notice once"
        onclick={() => notify({ key: 'prefs.preview' })}
      />
    </div>
    <p class="m-note">
      Important connection errors stay next to the session so you can act when you are ready.
    </p>
  </section>
</PageFrame>

<ChoiceSheet
  open={motionSheet}
  onclose={() => (motionSheet = false)}
  title="Reduce motion"
  options={MOTION}
  value={prefs.prefs.reduced_motion}
  onpick={(value) => {
    motionSheet = false;
    void patchPrefs((draft) => (draft.reduced_motion = value as MotionPreference));
  }}
/>
