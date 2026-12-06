<script lang="ts">
  import TerminalPreview from '../components/TerminalPreview.svelte';
  import { patchPrefs } from '../prefs-edit';
  import {
    CUSTOM_FONT,
    FONTS,
    FONT_SIZE,
    LINE_HEIGHT,
    fontFamilyError,
    fontLabel,
    parseFontSize,
    parseLineHeight,
  } from '../prefs-rules';
  import { prefs } from '../stores/prefs.svelte';
  import type { ThemePreference } from '../types';
  import ChoiceSheet from './ChoiceSheet.svelte';
  import NumberRow from './NumberRow.svelte';
  import PageFrame from './PageFrame.svelte';
  import SettingsRow from './SettingsRow.svelte';
  import { settingsUi } from './settings-ui.svelte';

  /**
   * Appearance: the live preview of the terminal first, then the theme, the
   * font (a sheet; "Other…" asks for a CSS font list) and the two sizes. Every
   * change applies and is saved at once.
   */
  const THEMES: { value: ThemePreference; label: string; sub: string }[] = [
    { value: 'system', label: 'System', sub: 'Follows the operating system' },
    { value: 'light', label: 'Light', sub: 'Paper and ink' },
    { value: 'dark', label: 'Dark', sub: 'Obsidian' },
  ];

  let sheet = $state<'theme' | 'font' | null>(null);

  const terminal = $derived(prefs.prefs.terminal);
  const family = $derived(terminal.font_family);
  const isPreset = $derived(FONTS.some((font) => font.value === family));
  /** "Other…" was chosen: the text field shows even while it is empty. */
  let customOpen = $state(false);
  const custom = $derived(!isPreset || customOpen);
  let customText = $derived(isPreset ? '' : family);
  let fontError = $state<string | null>(null);

  const themeLabel = $derived(
    THEMES.find((theme) => theme.value === prefs.prefs.theme)?.label ?? '',
  );

  function pickFont(value: string): void {
    sheet = null;
    if (value === CUSTOM_FONT) {
      customOpen = true;
      return;
    }
    customOpen = false;
    fontError = null;
    void patchPrefs((draft) => (draft.terminal.font_family = value));
  }

  function commitCustomFont(): void {
    const text = customText.trim();
    const error = fontFamilyError(text);
    if (error) {
      fontError = error;
      return;
    }
    fontError = null;
    // Empty falls back to the default font.
    const value = text.length > 0 ? text : FONTS[0].value;
    if (text.length === 0) customOpen = false;
    if (value !== family) void patchPrefs((draft) => (draft.terminal.font_family = value));
  }
</script>

<PageFrame title="Appearance" back={() => settingsUi.close()}>
  <div class="m-preview"><TerminalPreview /></div>

  <section class="m-group" aria-labelledby="ap-theme">
    <h2 class="m-lbl" id="ap-theme">Display</h2>
    <div class="m-card">
      <SettingsRow
        compact
        title="Theme"
        value={themeLabel}
        chevron
        onclick={() => (sheet = 'theme')}
      />
    </div>
    <p class="m-note">System follows the operating system.</p>
  </section>

  <section class="m-group" aria-labelledby="ap-font">
    <h2 class="m-lbl" id="ap-font">Terminal text</h2>
    <div class="m-card">
      <SettingsRow
        compact
        title="Font family"
        value={custom ? 'Other…' : fontLabel(family)}
        chevron
        onclick={() => (sheet = 'font')}
      />
      {#if custom}
        <div class="m-fld" class:err={fontError}>
          <label for="ap-font-custom">Custom font family</label>
          <input
            id="ap-font-custom"
            class="mono"
            type="text"
            placeholder="Iosevka, monospace"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            aria-invalid={fontError ? 'true' : undefined}
            aria-describedby={fontError ? 'ap-font-custom-e' : 'ap-font-custom-d'}
            bind:value={customText}
            onchange={commitCustomFont}
            onblur={commitCustomFont}
          />
        </div>
        {#if fontError}
          <p class="m-hint" id="ap-font-custom-e" role="alert">{fontError}</p>
        {:else}
          <p class="m-hint quiet" id="ap-font-custom-d">
            A CSS font list, for example Iosevka, monospace.
          </p>
        {/if}
      {/if}
      <NumberRow
        title="Size"
        value={terminal.font_size}
        parse={parseFontSize}
        step={1}
        min={FONT_SIZE.min}
        max={FONT_SIZE.max}
        unit="px"
        onchange={(value) => void patchPrefs((draft) => (draft.terminal.font_size = value))}
      />
      <NumberRow
        title="Line height"
        value={terminal.line_height}
        parse={parseLineHeight}
        step={LINE_HEIGHT.step}
        min={LINE_HEIGHT.min}
        max={LINE_HEIGHT.max}
        unit="×"
        inputmode="decimal"
        onchange={(value) => void patchPrefs((draft) => (draft.terminal.line_height = value))}
      />
    </div>
    <p class="m-note">
      Geist Mono and IBM Plex Mono ship with Termru. Other fonts must be installed on this device.
    </p>
  </section>
</PageFrame>

<ChoiceSheet
  open={sheet === 'theme'}
  onclose={() => (sheet = null)}
  title="Theme"
  options={THEMES}
  value={prefs.prefs.theme}
  onpick={(value) => {
    sheet = null;
    void patchPrefs((draft) => (draft.theme = value as ThemePreference));
  }}
/>

<ChoiceSheet
  open={sheet === 'font'}
  onclose={() => (sheet = null)}
  title="Font family"
  description="Geist Mono and IBM Plex Mono ship with Termru."
  options={[...FONTS, { value: CUSTOM_FONT, label: 'Other…', sub: 'Type a CSS font list' }]}
  value={custom ? CUSTOM_FONT : family}
  onpick={pickFont}
/>
