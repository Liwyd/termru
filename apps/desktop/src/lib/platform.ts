/** The platforms the window chrome differs on. */
export type UiPlatform = 'macos' | 'windows' | 'linux';

/**
 * The platform the app is running on, from the webview's user agent.
 *
 * The window decorations are applied in Rust per `cfg(target_os)`; this
 * selector only decides which in-app affordances the titlebar shows.
 */
export function uiPlatform(): UiPlatform {
  if (typeof navigator === 'undefined') return 'linux';
  const hint = `${navigator.platform ?? ''} ${navigator.userAgent}`;
  if (/Mac|iPhone|iPad|iPod/.test(hint)) return 'macos';
  if (/Win/.test(hint)) return 'windows';
  return 'linux';
}

/**
 * The Android touch shell, which the same bundle builds for `target_os =
 * android` (`main.ts` mounts `MobileApp` instead of the desktop shell).
 *
 * The redesign of the desktop is deliberately desktop-only: Android keeps the
 * shipped "Obsidian Mobile" tokens, geometry and terminal palettes. The shell
 * is marked on `<html data-shell>` before mount so CSS and the terminal can
 * resolve the right set.
 */
export function isAndroidShell(): boolean {
  return import.meta.env.TAURI_ENV_PLATFORM === 'android';
}
