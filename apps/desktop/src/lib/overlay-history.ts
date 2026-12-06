import { tick } from 'svelte';

/**
 * Makes the Android back gesture close the topmost sheet or dialog first.
 *
 * The WebView's history is what the system Back button walks (see
 * `MainActivity.handleBackNavigation`). An overlay therefore owns one history
 * entry while it is open: opening pushes an entry (same address, a state that
 * names the overlay), and a Back press pops it, which the `popstate` listener
 * turns into "close the overlay". Closing an overlay any other way (a button,
 * the scrim, Escape) removes its entry again with `history.back()`, so a
 * closed sheet never leaves a dead step behind.
 *
 * An entry that cannot be removed straight away (the page navigated at the
 * same moment: a sheet whose action opens another page) is left in place and
 * skipped when Back reaches it: it shows the page it was pushed from, so the
 * user would otherwise press Back once for nothing.
 *
 * A caller that navigates right after closing an overlay waits for
 * `overlaysSettled()` first, so the pending `history.back()` cannot undo the
 * navigation it was meant to precede.
 */

export interface OverlayEntry {
  /** Removes the entry of this overlay (it was closed by something else). */
  release(): void;
}

interface Open {
  token: number;
  /** The history step went back past this overlay: close it. */
  onback: () => void;
}

const STATE_KEY = 'termruOverlay';

// Ascending across page loads, so an entry left by an earlier load can never
// be mistaken for an overlay of this one.
let counter = Date.now();
const stack: Open[] = [];
/** `history.back()` calls of ours whose `popstate` has not arrived yet. */
let pending = 0;
let waiters: (() => void)[] = [];
let installed = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function tokenOf(state: unknown): number {
  if (state && typeof state === 'object' && STATE_KEY in state) {
    const value = (state as Record<string, unknown>)[STATE_KEY];
    if (typeof value === 'number') return value;
  }
  return 0;
}

function settle(): void {
  pending = 0;
  clearTimeout(timer);
  const done = waiters;
  waiters = [];
  for (const resolve of done) resolve();
}

function onPopState(event: PopStateEvent): void {
  if (pending > 0) {
    pending -= 1;
    if (pending === 0) settle();
    return;
  }
  const landed = tokenOf(event.state);
  // The step went back past every overlay opened after the entry it landed on.
  while (stack.length > 0 && stack[stack.length - 1].token > landed) {
    stack.pop()?.onback();
  }
  // A leftover entry of a closed overlay: step over it.
  if (landed !== 0 && !stack.some((open) => open.token === landed)) window.history.back();
}

function install(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('popstate', onPopState);
}

/**
 * An overlay opened: gives it a history entry. `onback` runs when the user
 * presses Back (it must close the overlay); `release` is called when the
 * overlay closes by itself.
 */
export function enterOverlay(onback: () => void): OverlayEntry {
  install();
  counter += 1;
  const token = counter;
  stack.push({ token, onback });
  const push = () => {
    // Closed again while it waited: nothing to add.
    if (stack.some((open) => open.token === token)) {
      window.history.pushState({ [STATE_KEY]: token }, '');
    }
  };
  // An overlay that closed a moment ago is still stepping out of the history:
  // a step added now would be the one that traversal removes.
  if (pending > 0) waiters.push(push);
  else push();
  return {
    release() {
      const index = stack.findIndex((open) => open.token === token);
      if (index < 0) return;
      stack.splice(index, 1);
      // The entry can only be removed from the top of the history.
      if (tokenOf(window.history.state) !== token) return;
      pending += 1;
      // A traversal that never reports back must not hold the callers forever.
      clearTimeout(timer);
      timer = setTimeout(settle, 400);
      window.history.back();
    },
  };
}

/**
 * Resolves once every `history.back()` of a closed overlay has taken effect.
 *
 * A sheet that the caller closed a moment ago gives its entry back from an
 * effect of the same flush, which has not run yet. The caller would see no
 * traversal on its way, navigate, and then have the late `history.back()` undo
 * the navigation (the Edit tile of a host in a real WebView). So pending state
 * is applied first.
 */
export async function overlaysSettled(): Promise<void> {
  await tick();
  if (pending === 0) return;
  await new Promise<void>((resolve) => waiters.push(resolve));
}

/** How many overlays are open (tests, and the shell's "is Back taken" checks). */
export function openOverlays(): number {
  return stack.length;
}
