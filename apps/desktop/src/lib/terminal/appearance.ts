import { prefs } from '../stores/prefs.svelte';
import type { TerminalAppearance } from './create';
import { resolveTerminalTheme } from './theme';

/**
 * The look of the terminals, from the current preferences.
 *
 * The palette is resolved per shell: the desktop uses the selected theme,
 * Android keeps the shipped dark/light palettes (see `resolveTerminalTheme`).
 */
export function appearanceFromPrefs(): TerminalAppearance {
  const terminal = prefs.prefs.terminal;
  return {
    fontFamily: terminal.font_family,
    fontSize: terminal.font_size,
    lineHeight: terminal.line_height,
    scrollback: terminal.scrollback,
    cursorBlink: terminal.cursor_blink,
    cursorStyle: terminal.cursor_style,
    copyOnSelect: terminal.copy_on_select,
    theme: resolveTerminalTheme(terminal.theme, prefs.isDark),
  };
}
