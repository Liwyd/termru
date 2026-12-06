import { enterOverlay, type OverlayEntry } from '../overlay-history';

/** The pages one level below the Settings list (sync and the library are routes of their own). */
export type SettingsPage = 'appearance' | 'terminal' | 'keyboard' | 'motion' | 'about';

/**
 * Which page of Settings is open over the list.
 *
 * The list is the `preferences` route. A page opened from it owns one history
 * step (`overlay-history`), like the session screen does, so the system Back
 * gesture closes the page and lands on the list, and a page never needs a
 * route of its own (the routes are the desktop's navigation too).
 */
class SettingsUi {
  page = $state<SettingsPage | null>(null);
  #entry: OverlayEntry | null = null;

  open(page: SettingsPage): void {
    this.page = page;
    if (this.#entry) return;
    this.#entry = enterOverlay(() => {
      // The system Back already removed the step.
      this.#entry = null;
      this.page = null;
    });
  }

  close(): void {
    this.page = null;
    const entry = this.#entry;
    this.#entry = null;
    entry?.release();
  }
}

export const settingsUi = new SettingsUi();
