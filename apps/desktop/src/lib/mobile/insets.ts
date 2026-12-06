/**
 * The system bars, as the page sees them.
 *
 * `MainActivity` draws the app edge to edge and reports what the status bar,
 * the navigation bar and the cutout cover (CSS pixels). They land on the root
 * element as `--sat`, `--sab`, `--sal` and `--sar`; the stylesheet reads them
 * as `max(env(safe-area-inset-*), var(--sa*))` (`mobile.css`), so a WebView
 * that reports the insets itself and one that does not look the same.
 *
 * The keyboard is not part of the bottom inset: the activity resizes the
 * WebView for it, so the terminal and the sticky buttons already sit above
 * the keyboard. `--ime` carries its height for the few places that need it,
 * and `data-keyboard="open"` hides what should not ride up with it (the
 * bottom navigation).
 */

export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** The height of the keyboard (0 when closed). */
  ime: number;
}

/** What the activity exposes to the page (`addJavascriptInterface`). */
interface AndroidBridge {
  read(): string;
  setLightBars(light: boolean): void;
}

declare global {
  interface Window {
    TermruInsets?: AndroidBridge;
    __termruSetInsets?: (json: string) => void;
  }
}

function px(value: unknown): string {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  return `${Math.round(number * 100) / 100}px`;
}

/** Writes the insets to the root element. */
export function applyInsets(insets: Partial<Insets>, root: HTMLElement = document.documentElement) {
  root.style.setProperty('--sat', px(insets.top));
  root.style.setProperty('--sab', px(insets.bottom));
  root.style.setProperty('--sal', px(insets.left));
  root.style.setProperty('--sar', px(insets.right));
  root.style.setProperty('--ime', px(insets.ime));
  if ((insets.ime ?? 0) > 0) root.dataset.keyboard = 'open';
  else delete root.dataset.keyboard;
}

function parse(json: string): Partial<Insets> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' ? (value as Partial<Insets>) : {};
  } catch {
    return {};
  }
}

/**
 * Follows the insets the activity reports. Returns the function that stops
 * following. Outside the Android app (the dev mock) `?insets` pretends to be
 * a phone with a status bar and a gesture bar, for screenshots.
 */
export function watchInsets(): () => void {
  window.__termruSetInsets = (json) => applyInsets(parse(json));
  const bridge = window.TermruInsets;
  if (bridge) {
    applyInsets(parse(bridge.read()));
  } else if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('insets')) {
    applyInsets({ top: 24, bottom: 24, left: 0, right: 0, ime: 0 });
  }
  return () => {
    delete window.__termruSetInsets;
  };
}

/** Tells the activity whether the page behind the system bars is light (dark icons). */
export function setLightSystemBars(light: boolean): void {
  window.TermruInsets?.setLightBars(light);
}
