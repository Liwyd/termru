import type { EnvRow, ForwardRow } from '../host-form.svelte';
import type { AuthKind, Host } from '../types';
import { unsaved } from './unsaved.svelte';

/**
 * The unsaved state of the host editor, kept while another page is open.
 * The password typed into the form is never parked.
 */
export interface HostEditDraft {
  host: Host;
  authType: Host['auth']['type'];
  identityId: string;
  groupId: string;
  tags: string[];
  /** The port and keepalive as typed (the host holds them as numbers). */
  portText?: string;
  keepaliveText?: string;
  /** Whether the "keep the password on this device" box was ticked. */
  savePassword?: boolean;
  /** The sections of data model v2, as typed (rows keep their text). */
  jumpChain?: string[];
  forwardRows?: ForwardRow[];
  envRows?: EnvRow[];
  /** `null` is "Automatic". */
  authOrder?: AuthKind[] | null;
}

/** How many previous pages `back()` remembers. */
const HISTORY_LIMIT = 20;

/** The pages the shell can show. Dialogs are not routes. */
export const ROUTE_IDS = [
  'hosts',
  'sessions',
  'folders',
  'identities',
  'sync',
  'preferences',
  'host-edit',
] as const;

export type RouteId = (typeof ROUTE_IDS)[number];

/** Human names for the navigation. */
export const ROUTE_TITLES: Record<RouteId, string> = {
  hosts: 'Hosts',
  sessions: 'Sessions',
  folders: 'Folders',
  identities: 'Identities',
  sync: 'Sync',
  preferences: 'Preferences',
  'host-edit': 'Host',
};

export function isRouteId(value: string | null | undefined): value is RouteId {
  return typeof value === 'string' && (ROUTE_IDS as readonly string[]).includes(value);
}

function parseHash(hash: string): RouteId | null {
  const id = hash.replace(/^#/, '');
  return isRouteId(id) ? id : null;
}

/**
 * The current page, kept in the URL hash so a dev reload lands on the same
 * page and links can address a page directly. The last route is also
 * persisted in the workspace document (see the sessions store).
 */
export class RouteStore {
  route = $state<RouteId>('hosts');
  /**
   * The host being edited when the route is `host-edit`; null means a new
   * host. This is the only state of the editor route: opening the editor is
   * `edit()`, nothing else has to be switched on.
   */
  editHost = $state<Host | null>(null);
  /** Counts `edit()` calls: the editor starts a fresh form each time it changes. */
  editToken = $state(0);
  /** Unsaved editor state parked while the user visits another page. */
  draft = $state.raw<HostEditDraft | null>(null);
  /** The pages visited before this one (most recent last). */
  #history: RouteId[] = [];
  /**
   * The Android shell walks the WebView's history: its system Back button is
   * `history.back()`. With this on, `back()` steps back through that history
   * instead of pushing a new entry, so the entries mirror `#history` and Back
   * goes page by page, ends on Hosts, and then leaves the app. Off (the
   * desktop), a page change never touches the history beyond setting the hash.
   */
  browserHistory = false;
  /** The next hashchange is a `back()` or `switchRoot()` of ours: its question was already asked. */
  #expected = false;
  #idle: (() => void)[] = [];

  constructor() {
    if (typeof window !== 'undefined') {
      const fromHash = parseHash(window.location.hash);
      if (fromHash) this.route = fromHash;
      window.addEventListener('hashchange', () => {
        const next = parseHash(window.location.hash);
        const asked = this.#expected;
        this.#expected = false;
        // Whoever waited for a step through the history can go on.
        queueMicrotask(() => this.#release());
        if (!next || next === this.route) return;
        // The address bar changed under a page with unsaved work: put the
        // address back and ask, instead of leaving silently.
        if (
          !asked &&
          unsaved.ask(() =>
            this.browserHistory ? this.back(next, { force: true }) : this.go(next, { force: true }),
          )
        ) {
          this.#push(this.route);
          return;
        }
        // Back reached a page we came from: the pages above it are gone.
        const at = this.browserHistory ? this.#history.lastIndexOf(next) : -1;
        if (at >= 0) {
          this.#history.length = at;
          this.route = next;
          return;
        }
        this.#enter(next);
      });
    }
  }

  #release(): void {
    const waiting = this.#idle;
    this.#idle = [];
    for (const resolve of waiting) resolve();
  }

  /**
   * Resolves once a `back()` that is on its way has changed the page (at
   * once when none is). A caller that navigates right after going back waits
   * for this, so the step through the history cannot undo the navigation.
   */
  whenIdle(): Promise<void> {
    if (!this.#expected) return Promise.resolve();
    return new Promise((resolve) => {
      this.#idle.push(resolve);
      // A step that never reports back must not hold the caller forever.
      setTimeout(() => {
        this.#expected = false;
        this.#release();
      }, 400);
    });
  }

  /** Switches page and remembers the one we leave. */
  #enter(next: RouteId): void {
    if (next === this.route) return;
    this.#history.push(this.route);
    if (this.#history.length > HISTORY_LIMIT) this.#history.shift();
    this.route = next;
  }

  /**
   * Navigates to a page and syncs the hash. A page with unsaved work is not
   * left silently: the unsaved-changes question opens instead, and the
   * navigation happens when the user agrees to discard (`force` skips the
   * question, for the caller that has already asked or saved).
   */
  go(route: RouteId, options: { force?: boolean; replace?: boolean } = {}): void {
    if (
      !options.force &&
      route !== this.route &&
      unsaved.ask(() => this.go(route, { ...options, force: true }))
    ) {
      return;
    }
    const target = `#${route}`;
    if (options.replace) {
      // A page that takes the place of this one (a tab of the same level):
      // the history keeps one step for it, not two.
      this.route = route;
      if (typeof window !== 'undefined' && window.location.hash !== target) {
        window.history.replaceState(window.history.state, '', target);
      }
      return;
    }
    this.#enter(route);
    if (typeof window !== 'undefined' && window.location.hash !== target) this.#push(route);
  }

  /**
   * Adds a history entry for a page. The Android shell uses `pushState`: it
   * adds the step without a `popstate`, which the overlays (`overlay-history`)
   * read as "the user went back". Setting the hash fires one in some engines.
   */
  #push(route: RouteId): void {
    if (typeof window === 'undefined') return;
    if (this.browserHistory) window.history.pushState(null, '', `#${route}`);
    else window.location.hash = `#${route}`;
  }

  /**
   * The bottom navigation: Hosts is the bottom of the stack, every other root
   * page sits one step above it, and moving between those replaces the step.
   * Back from any root page therefore lands on Hosts, and from Hosts leaves.
   */
  switchRoot(route: RouteId, options: { force?: boolean } = {}): void {
    if (route === this.route) return;
    if (!this.browserHistory) {
      this.go(route, options);
      return;
    }
    if (route === 'hosts') {
      const base = this.#history.lastIndexOf('hosts');
      if (base < 0) {
        this.go('hosts', { ...options, replace: true });
        return;
      }
      if (!options.force && unsaved.ask(() => this.switchRoot(route, { force: true }))) return;
      this.#expected = true;
      window.history.go(base - this.#history.length);
      return;
    }
    this.go(route, this.route === 'hosts' ? options : { ...options, replace: true });
  }

  /**
   * Makes sure Back from the first page lands on Hosts: an app that starts
   * on another page (a restored session) gets Hosts as the step below it.
   */
  anchorHome(): void {
    if (!this.browserHistory || typeof window === 'undefined') return;
    if (this.route === 'hosts' || this.#history.length > 0) return;
    window.history.replaceState(window.history.state, '', '#hosts');
    window.history.pushState(null, '', `#${this.route}`);
    this.#history = ['hosts'];
  }

  /**
   * Returns to the page the user came from (`fallback` when there is none).
   * A page that is open as a full page uses this for its Close and Cancel
   * buttons instead of always going to the hosts page.
   */
  back(fallback: RouteId = 'hosts', options: { force?: boolean } = {}): void {
    if (!options.force && unsaved.ask(() => this.back(fallback, { force: true }))) return;
    if (this.browserHistory && typeof window !== 'undefined') {
      const last = this.#history[this.#history.length - 1];
      if (last !== undefined && last !== this.route) {
        // One step back in the history; the hashchange it causes moves the page.
        this.#expected = true;
        window.history.back();
        return;
      }
      // Nothing to step back to: the fallback takes this page's place.
      this.go(fallback, { force: true, replace: true });
      return;
    }
    let previous = this.#history.pop();
    // A page that was left through itself (a reload on the same hash) is not
    // a place to return to.
    while (previous === this.route) previous = this.#history.pop();
    const target = previous ?? fallback;
    const targetHash = `#${target}`;
    this.route = target;
    if (typeof window !== 'undefined' && window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }

  /** Opens the host editor for a host, or for a new host when null. */
  edit(host: Host | null, options: { force?: boolean } = {}): void {
    // Opening the editor on another host would replace the form in front of
    // the user: that is a way to lose changes too.
    if (!options.force && unsaved.ask(() => this.edit(host, { force: true }))) return;
    this.editHost = host;
    this.editToken += 1;
    this.draft = null;
    this.go('host-edit', { force: true });
  }

  /**
   * Parks the editor's unsaved state and opens another page. `back()` from
   * that page returns to the editor, which restores the draft.
   */
  leaveEditor(draft: HostEditDraft, to: RouteId): void {
    this.draft = draft;
    // The form is parked, not lost: no question.
    this.go(to, { force: true });
  }

  /** Restores the persisted route (workspace document). Old documents
   * without a route leave the current page untouched. The URL hash (a dev
   * reload or an explicit link) wins over the persisted value. */
  restore(last: string | null | undefined): void {
    if (typeof window !== 'undefined' && window.location.hash) return;
    if (isRouteId(last) && last !== 'host-edit') {
      this.route = last;
    }
  }
}

export const route = new RouteStore();
