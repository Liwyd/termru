/** The Android activity accepts only these Myket actions. */
export type MyketAction = 'details' | 'comment' | 'check-update';

declare global {
  interface Window {
    TermruMarket?: { open(action: MyketAction): void };
  }
}

/** Request a launch. Android reports unavailable handlers through the failure event. */
export function openMyket(action: MyketAction): boolean {
  try {
    if (!window.TermruMarket) return false;
    window.TermruMarket.open(action);
    return true;
  } catch {
    return false;
  }
}
