import { api } from '../ipc';
import {
  attachDock,
  cancelDock,
  claimDock,
  commitDock,
  discardDockChannel,
  routeDock,
  stageDockChannel,
  supportsWindowDocking,
  waitForDock,
  type DockBranch,
  type DockDestination,
} from '../window-docking';
import {
  canInsertAdjacent,
  collectPanes,
  fromLayoutNode,
  hasPane,
  insertAdjacent,
  layoutLeaves,
  leafTree,
  pruneTree,
  removeNode,
  setRatio,
  splitNode,
  toLayoutNode,
  type DockEdge,
  type TreeNode,
} from '../pane-tree';
import { disposeTerminal } from '../terminal/registry';
import { hasSession } from '../terminal/session-view';
import { disposeFiles } from './files.svelte';
import { clearWriteQueue } from '../terminal/write-queue';
import { errorMessage, hosts } from './hosts.svelte';
import { route } from './route.svelte';
import { notify } from '../notify.svelte';
import type {
  ForwardUpdate,
  HopSecrets,
  Host,
  SessionSecrets,
  SessionStatus,
  SessionUpdate,
  WorkspaceDoc,
} from '../types';

export interface Pane {
  /** Pane id (stable, also used in the persisted layout). */
  id: string;
  /** Backend session id, once the connection was started. */
  sessionId: string | null;
  /** The host of the pane; null while the pane is empty, and for a local shell. */
  host: Host | null;
  /**
   * The pane is a shell on this computer: no host, nothing to reconnect to,
   * no forwards and no files. Its Restart starts a new shell.
   */
  local?: boolean;
  /** The program of a local shell (`zsh`), once the backend started it. */
  shell?: string | null;
  title: string;
  status: SessionStatus;
  /** In-memory only; needed to re-open the connection after a failure. */
  secrets: SessionSecrets;
  /**
   * Secrets typed for the jump hosts of the route, by host id (in memory
   * only, like `secrets`). A hop without an entry uses the credential store.
   */
  hopSecrets?: HopSecrets;
  /** The jump hosts whose typed password is to be kept in the credential store. */
  hopRemember?: string[];
  /** Bumped to force a (re)connect from the terminal view. */
  generation: number;
  exitCode: number | null;
  /** Terminal state reached: the pane shows a reconnect affordance. */
  dead: boolean;
  errorMessage: string | null;
  /** Set while the backend is expected to auto-reconnect. */
  awaitingReconnect: boolean;
  hadReady: boolean;
  lastFailure: { category: string; message: string } | null;
  /**
   * When set, the terminal view opens this session id instead of starting a
   * new connection — the backend re-uses the stored credentials.
   */
  duplicateFrom: string | null;
  /** Restored from a saved layout (not connected yet). */
  restored: boolean;
  /** Set when the view renders a session owned by another window. */
  attachTo: string | null;
  /** Store the secret in the OS credential store once connected. */
  rememberSecret: boolean;
  /**
   * Set when the user supplied new secrets for a reconnect: the old session
   * (which holds the old credentials) is replaced instead of retried.
   */
  freshConnect?: boolean;
  /*
   * The next four are set by the store for every pane it creates; they are
   * optional so a hand-built pane (a test fixture) stays valid.
   */
  /** When the session last became ready (ms since the epoch), or null. */
  connectedAt?: number | null;
  /** The window title the remote shell set (OSC 0/2), cleaned up; or null. */
  terminalTitle?: string | null;
  /** The terminal grid, as the fit settled it (0 until measured). */
  cols?: number;
  rows?: number;
  /**
   * What became of the host's port forwards in the running session, by
   * forward id. Every status other than `ready` clears it (the forwards live
   * and die with the connection).
   */
  forwards?: ForwardUpdate[];
  /**
   * The session connected without the host's startup command, agent
   * forwarding, environment and exposed forwards: this device has not
   * approved the synced values (ADR 0010).
   */
  execPending?: boolean;
  /**
   * What the pane shows of its session: the terminal (the default), or the
   * files of the server (SFTP, on the same connection). The terminal keeps
   * running behind the files. Never persisted: a restored pane starts on
   * its terminal.
   */
  view?: 'terminal' | 'files';
}

/** What the connect dialog collected for the jump hosts of a route. */
export interface HopAnswers {
  /** By host id of the hop. */
  secrets: HopSecrets;
  /** The ids whose password is to be kept in the credential store. */
  remember: string[];
}

export interface Tab {
  /** Local tab id (stable across reconnects). */
  id: string;
  title: string;
  /** The panes of the tab. */
  panes: Pane[];
  /** The pane that has the focus. */
  activePaneId: string | null;
  /** The split tree: the layout of the panes. */
  root: TreeNode;
  /** The pane shown alone (expanded), or null. Never persisted. */
  zoomedPaneId?: string | null;
}

/** Stable ids from the start of a drag or the opening of the Dock dialog. */
export interface DockSource {
  tabId: string;
  paneId?: string;
}

/** A tab or pane close that is waiting for the user to confirm it. */
export interface CloseRequest {
  kind: 'tab' | 'pane';
  tabId: string;
  /** The pane, for `kind: 'pane'`. */
  paneId: string | null;
  /** How many live sessions the close ends. */
  live: number;
}

/** The name of a tab and a pane that run a shell on this computer. */
export const LOCAL_TITLE = 'Local';

/** The single window whose tab layout is saved. Backend WindowId is a UUID. */
const MAIN_WINDOW_LAYOUT_ID = '00000000-0000-4000-8000-000000000001';

/** The longest window title kept (a shell can set anything). */
const MAX_TITLE_LENGTH = 120;

/** A remote window title made safe to show: no control characters, capped. */
export function cleanTitle(title: string): string | null {
  const cleaned = title.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, MAX_TITLE_LENGTH) : null;
}

/** How long we wait for an expected auto-reconnect before showing "dead". */
const RECONNECT_WATCHDOG_MS = 30_000;
/** Debounce for layout persistence. */
const LAYOUT_SAVE_DEBOUNCE_MS = 750;
/** The largest number of panes a tab may have. */
const MAX_PANES_PER_TAB = 16;
const MAX_TABS_PER_WINDOW = 64;

function newTabId(): string {
  return crypto.randomUUID();
}

function newPaneId(): string {
  return crypto.randomUUID();
}

/** Open terminal tabs, their panes and their session state. */
export class SessionStore {
  tabs = $state<Tab[]>([]);
  activeId = $state<string | null>(null);
  /**
   * The label of the window this store lives in. A session window (opened
   * by "Move to a new window") is labelled `session-<id>`.
   */
  windowLabel = $state<string | null>(null);
  /** True once the saved layout was read (or there was none). */
  layoutLoaded = $state(false);
  /** A close that waits for the user's answer (a live session is involved). */
  closeRequest = $state.raw<CloseRequest | null>(null);
  #layoutChanges = $state<string[]>([]);
  #layoutTimer: ReturnType<typeof setTimeout> | undefined;
  #outgoingDockTab: string | null = null;
  #movingPanes = new Set<string>();
  #receivingDock = false;
  /** The pending reconnect watchdog of every pane (one at a time). */
  #watchdogs = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Passphrases the user asked to remember, by session id. They are stored
   * only once that session is `ready`: the passphrase was typed into a
   * question, and a wrong one must never reach the credential store.
   */
  #pendingPassphrases = new Map<string, { hostId: string; value: string }>();
  /** The connection (session id and when it became ready) whose forwards were asked for, by pane. */
  #infoAsked = new Map<string, string>();

  /** True in a window opened for a moved session. */
  get isSessionWindow(): boolean {
    return this.windowLabel?.startsWith('session-') === true;
  }

  get active(): Tab | null {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? null;
  }

  /** The pane with the given id, as the store holds it. */
  paneById(paneId: string): Pane | null {
    return this.#storedPane({ id: paneId } as Pane);
  }

  /** The pane with the focus, if any. */
  get activePane(): Pane | null {
    const tab = this.active;
    if (!tab) return null;
    return tab.panes.find((pane) => pane.id === tab.activePaneId) ?? null;
  }

  /** Creates a pane for a host. */
  #newPane(
    host: Host | null,
    secrets: SessionSecrets,
    rememberSecret: boolean,
    hops?: HopAnswers,
  ): Pane {
    return {
      id: newPaneId(),
      sessionId: null,
      host,
      title: host?.name ?? 'New pane',
      status: host ? { state: 'connecting' } : { state: 'closed', reason: 'empty pane' },
      secrets,
      generation: 0,
      exitCode: null,
      dead: host === null,
      errorMessage: null,
      awaitingReconnect: false,
      hadReady: false,
      lastFailure: null,
      duplicateFrom: null,
      restored: false,
      attachTo: null,
      rememberSecret,
      ...(hops ? { hopSecrets: hops.secrets, hopRemember: [...hops.remember] } : {}),
      connectedAt: null,
      terminalTitle: null,
      cols: 0,
      rows: 0,
      forwards: [],
      execPending: false,
    };
  }

  /** Creates a pane for a shell on this computer. */
  #newLocalPane(): Pane {
    return {
      ...this.#newPane(null, {}, false),
      local: true,
      shell: null,
      title: LOCAL_TITLE,
      status: { state: 'connecting' },
      dead: false,
    };
  }

  /** Opens a shell on this computer in a tab of its own. */
  openLocal(): Tab {
    const pane = this.#newLocalPane();
    const tab: Tab = {
      id: newTabId(),
      title: LOCAL_TITLE,
      panes: [pane],
      activePaneId: pane.id,
      root: leafTree(pane.id),
      zoomedPaneId: null,
    };
    this.tabs = [...this.tabs, tab];
    this.scheduleLayoutSave();
    this.activeId = tab.id;
    return tab;
  }

  /** Starts a shell on this computer in an empty pane (the pane picker). */
  connectLocalPane(pane: Pane): void {
    const found = this.#resolve(this.tabOfPane(pane.id)?.id ?? '', pane.id);
    if (!found) return;
    const { tab, pane: target } = found;
    if (this.#layoutChanges.includes(tab.id)) return;
    target.host = null;
    target.local = true;
    target.shell = null;
    target.title = LOCAL_TITLE;
    target.status = { state: 'connecting' };
    target.dead = false;
    target.errorMessage = null;
    target.exitCode = null;
    target.secrets = {};
    target.hopSecrets = undefined;
    target.hopRemember = [];
    target.generation += 1;
    if (tab.title === 'New pane' || tab.panes.length === 1) tab.title = LOCAL_TITLE;
    this.scheduleLayoutSave();
  }

  open(host: Host, secrets: SessionSecrets, rememberSecret = false, hops?: HopAnswers): Tab {
    const pane = this.#newPane(host, secrets, rememberSecret, hops);
    const tab: Tab = {
      id: newTabId(),
      title: host.name,
      panes: [pane],
      activePaneId: pane.id,
      root: leafTree(pane.id),
      zoomedPaneId: null,
    };
    this.tabs = [...this.tabs, tab];
    this.scheduleLayoutSave();
    this.activeId = tab.id;
    return tab;
  }

  /**
   * Opens a second session to the same host. The new session re-uses the
   * credentials the backend already holds, so it works even when the
   * frontend no longer has the secret.
   */
  duplicate(tab: Tab): Tab | null {
    const source = this.activePaneOf(tab);
    if (!source?.sessionId) return null;
    const clone: Pane = {
      ...source,
      id: newPaneId(),
      sessionId: null,
      status: { state: 'connecting' },
      dead: false,
      errorMessage: null,
      exitCode: null,
      awaitingReconnect: false,
      hadReady: false,
      lastFailure: null,
      duplicateFrom: source.sessionId,
      restored: false,
      attachTo: null,
      rememberSecret: false,
      hopRemember: [],
      connectedAt: null,
      terminalTitle: null,
      cols: 0,
      rows: 0,
      // The copy reports its own forwards (and its own missing approval).
      forwards: [],
      execPending: false,
      view: 'terminal',
    };
    // The duplicate gets its own tab: the original keeps its panes (and
    // their sessions).
    const next: Tab = {
      id: newTabId(),
      title: tab.title,
      panes: [clone],
      activePaneId: clone.id,
      root: leafTree(clone.id),
      zoomedPaneId: null,
    };
    this.tabs = [...this.tabs, next];
    this.scheduleLayoutSave();
    this.activeId = next.id;
    return next;
  }

  /**
   * The tab and the pane as the store holds them.
   *
   * The caller may hold a raw object (a test) or the reactive proxy (the
   * UI). The store always mutates its own instance, so the change is seen
   * by the UI.
   */
  #resolve(tabId: string, paneId: string): { tab: Tab; pane: Pane } | null {
    const tab = this.tabs.find((entry) => entry.id === tabId);
    if (!tab) return null;
    const pane = tab.panes.find((entry) => entry.id === paneId);
    if (!pane) return null;
    return { tab, pane };
  }

  /** The pane of a tab that has the focus. */
  activePaneOf(tab: Tab): Pane | null {
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    return stored.panes.find((pane) => pane.id === stored.activePaneId) ?? null;
  }

  /** The tab that holds a pane. */
  tabOfPane(paneId: string): Tab | null {
    return this.tabs.find((tab) => tab.panes.some((pane) => pane.id === paneId)) ?? null;
  }

  /**
   * Splits the pane with the focus. The new pane is empty: the user picks
   * a host for it. Splitting a local shell opens another local shell: there
   * is nothing to pick.
   */
  splitActive(direction: 'columns' | 'rows'): Pane | null {
    const tab = this.active;
    if (!tab || this.#layoutChanges.includes(tab.id)) return null;
    const pane = this.activePaneOf(tab);
    if (!pane) return null;
    if (tab.panes.length >= MAX_PANES_PER_TAB) {
      notify({ key: 'session.pane-limit', values: { count: MAX_PANES_PER_TAB } });
      return null;
    }
    if (!canInsertAdjacent(tab.root, pane.id, leafTree(pane.id))) {
      notify({ key: 'session.split-depth' });
      return null;
    }
    const created = pane.local ? this.#newLocalPane() : this.#newPane(null, {}, false);
    const root = splitNode(tab.root, pane.id, direction, created.id);
    if (!root) return null;
    tab.root = root;
    tab.panes = [...tab.panes, created];
    tab.activePaneId = created.id;
    // A new pane is for looking at next to the others.
    tab.zoomedPaneId = null;
    this.scheduleLayoutSave();
    return created;
  }

  /** Fills an empty pane with a host and connects it. */
  async connectPane(
    pane: Pane,
    host: Host,
    secrets: SessionSecrets = {},
    remember = false,
    hops?: HopAnswers,
  ): Promise<void> {
    const found = this.#resolve(this.tabOfPane(pane.id)?.id ?? '', pane.id);
    if (!found) return;
    const { tab, pane: target } = found;
    if (this.#layoutChanges.includes(tab.id)) return;
    target.host = host;
    target.title = host.name;
    target.status = { state: 'connecting' };
    target.dead = false;
    target.errorMessage = null;
    target.secrets = secrets;
    target.rememberSecret = remember;
    target.hopSecrets = hops?.secrets;
    target.hopRemember = hops ? [...hops.remember] : [];
    target.generation += 1;
    if (tab.title === 'New pane' || tab.panes.length === 1) tab.title = host.name;
    this.scheduleLayoutSave();
  }

  /** Moves the focus to a pane. */
  focusPane(pane: Pane): void {
    const tab = this.tabOfPane(pane.id);
    if (!tab) return;
    tab.activePaneId = pane.id;
    if (tab.zoomedPaneId) tab.zoomedPaneId = pane.id;
    this.activeId = tab.id;
  }

  /**
   * Shows a pane alone in its tab (expand), or brings the other panes back
   * (restore). A tab with a single pane has nothing to expand.
   */
  toggleZoom(pane: Pane): void {
    const tab = this.#storedTab(pane.id);
    if (!tab || tab.panes.length < 2 || this.#layoutChanges.includes(tab.id)) return;
    tab.zoomedPaneId = tab.zoomedPaneId === pane.id ? null : pane.id;
    tab.activePaneId = pane.id;
    this.activeId = tab.id;
  }

  /** True when the pane has a connected session whose files can be opened. */
  canOpenFiles(pane: Pane): boolean {
    const stored = this.paneById(pane.id) ?? pane;
    return stored.host !== null && stored.status.state === 'ready' && stored.sessionId !== null;
  }

  /** Shows the files of the pane's session, or its terminal again. */
  setView(pane: Pane, view: 'terminal' | 'files'): void {
    const stored = this.paneById(pane.id);
    if (!stored) return;
    if (view === 'files' && !this.canOpenFiles(stored)) return;
    stored.view = view;
    this.focusPane(stored);
  }

  /** Switches between the terminal and the files of a pane. */
  toggleFiles(pane: Pane): void {
    const stored = this.paneById(pane.id) ?? pane;
    this.setView(stored, stored.view === 'files' ? 'terminal' : 'files');
  }

  /** Records the grid a terminal settled on (the pane header shows it). */
  setPaneSize(paneId: string, cols: number, rows: number): void {
    const pane = this.paneById(paneId);
    if (!pane || (pane.cols === cols && pane.rows === rows)) return;
    pane.cols = cols;
    pane.rows = rows;
  }

  /** Records the title the remote shell set; an empty one clears it. */
  setPaneTitle(paneId: string, title: string): void {
    const pane = this.paneById(paneId);
    if (!pane) return;
    pane.terminalTitle = cleanTitle(title);
  }

  /** The tab that holds a pane, as the store holds it. */
  #storedTab(paneId: string): Tab | null {
    return this.tabs.find((tab) => tab.panes.some((pane) => pane.id === paneId)) ?? null;
  }

  /** Moves the focus to the next (or previous) pane of the tab. */
  cyclePane(direction: 1 | -1): void {
    const tab = this.active;
    if (!tab || tab.panes.length < 2) return;
    const order = collectPanes(tab.root);
    const index = order.findIndex((id) => id === tab.activePaneId);
    const next = (index + direction + order.length) % order.length;
    tab.activePaneId = order[next];
    if (tab.zoomedPaneId) tab.zoomedPaneId = tab.activePaneId;
  }

  #dockLayout(source: DockSource, targetPaneId: string, preview = false) {
    const from = this.tabs.find((tab) => tab.id === source.tabId);
    const to = this.tabOfPane(targetPaneId);
    if (!from || !to || from.zoomedPaneId || to.zoomedPaneId || this.closeRequest) return null;
    const allowedDuringPreview = preview ? this.#outgoingDockTab : null;
    if (
      [from.id, to.id].some((id) => id !== allowedDuringPreview && this.#layoutChanges.includes(id))
    )
      return null;
    if (source.paneId ? !hasPane(from.root, source.paneId) : from === to) return null;
    if (source.paneId === targetPaneId) return null;

    const branch = source.paneId ? leafTree(source.paneId) : from.root;
    const movedIds = new Set(collectPanes(branch));
    if (from !== to && to.panes.length + movedIds.size > MAX_PANES_PER_TAB) return null;
    const remainder = source.paneId ? removeNode(from.root, source.paneId) : null;
    const destination = from === to ? remainder : to.root;
    if (!destination || !canInsertAdjacent(destination, targetPaneId, branch)) return null;
    return { from, to, branch, destination, remainder, movedIds };
  }

  canDock(source: DockSource, targetPaneId: string, preview = false): boolean {
    return this.#dockLayout(source, targetPaneId, preview) !== null;
  }

  /** Moves views within this window. Existing handles and backend sessions keep their pane ids. */
  dock(source: DockSource, targetPaneId: string, edge: DockEdge): boolean {
    const layout = this.#dockLayout(source, targetPaneId);
    if (!layout) return false;
    const { from, to, branch, destination, remainder, movedIds } = layout;
    const root = insertAdjacent(destination, targetPaneId, branch, edge);
    if (!root) return false;

    const activePaneId =
      from.activePaneId && movedIds.has(from.activePaneId)
        ? from.activePaneId
        : collectPanes(branch)[0];
    if (from !== to) {
      const moved = from.panes.filter((pane) => movedIds.has(pane.id));
      to.panes = [...to.panes, ...moved];
      if (remainder) {
        from.root = remainder;
        from.panes = from.panes.filter((pane) => !movedIds.has(pane.id));
        if (from.activePaneId && movedIds.has(from.activePaneId)) {
          from.activePaneId = collectPanes(remainder)[0];
        }
      } else {
        this.tabs = this.tabs.filter((tab) => tab.id !== from.id);
      }
    }
    to.root = root;
    to.activePaneId = activePaneId;
    this.activeId = to.id;
    this.scheduleLayoutSave();
    return true;
  }

  canExtractPane(source: DockSource, preview = false): boolean {
    const tab = this.tabs.find((entry) => entry.id === source.tabId);
    return (
      !!tab &&
      !!source.paneId &&
      !tab.zoomedPaneId &&
      !this.closeRequest &&
      tab.panes.length > 1 &&
      this.tabs.length < MAX_TABS_PER_WINDOW &&
      hasPane(tab.root, source.paneId) &&
      (!this.#layoutChanges.includes(tab.id) || (preview && this.#outgoingDockTab === tab.id))
    );
  }

  /** Gives an existing pane its own tab, keeping its terminal handle and channel. */
  extractPane(source: DockSource, beforeTabId?: string): boolean {
    if (!this.canExtractPane(source)) return false;
    const pane = this.paneById(source.paneId ?? '');
    const tab = this.tabOfPane(source.paneId ?? '');
    if (!pane || !tab) return false;
    const remainder = removeNode(tab.root, pane.id);
    if (!remainder) return false;
    const standalone: Tab = {
      id: newTabId(),
      title: pane.title,
      panes: [pane],
      activePaneId: pane.id,
      root: leafTree(pane.id),
      zoomedPaneId: null,
    };
    this.#retainPanes(tab, remainder, new Set([pane.id]));
    const tabs = [...this.tabs];
    const before = tabs.findIndex((entry) => entry.id === beforeTabId);
    const origin = tabs.findIndex((entry) => entry.id === tab.id);
    const insert = before >= 0 ? before : beforeTabId === '' ? tabs.length : origin + 1;
    tabs.splice(insert, 0, standalone);
    this.tabs = tabs;
    this.activeId = standalone.id;
    this.scheduleLayoutSave();
    return true;
  }

  #retainPanes(tab: Tab, root: TreeNode, removed: ReadonlySet<string>): void {
    tab.root = root;
    tab.panes = tab.panes.filter((pane) => !removed.has(pane.id));
    if (tab.activePaneId && removed.has(tab.activePaneId)) {
      tab.activePaneId = collectPanes(root)[0] ?? null;
    }
    if ((tab.zoomedPaneId && removed.has(tab.zoomedPaneId)) || tab.panes.length < 2) {
      tab.zoomedPaneId = null;
    }
  }

  #windowDockSource(source: DockSource, allowZoom = false) {
    const tab = this.tabs.find((entry) => entry.id === source.tabId);
    if (
      !tab ||
      (!allowZoom && tab.zoomedPaneId) ||
      this.closeRequest ||
      this.#layoutChanges.includes(tab.id)
    ) {
      return null;
    }
    const panes = source.paneId ? tab.panes.filter((pane) => pane.id === source.paneId) : tab.panes;
    if (!panes.length || panes.some((pane) => !pane.sessionId || pane.status.state !== 'ready')) {
      return null;
    }
    return { tab, panes };
  }

  canMoveAcrossWindows(source: DockSource): boolean {
    return !this.#outgoingDockTab && this.#windowDockSource(source) !== null;
  }

  isDockMovingPane(paneId: string): boolean {
    return this.#movingPanes.has(paneId);
  }

  /** Locks the source branch until the destination commits or the offer is cancelled. */
  holdWindowDock(
    source: DockSource,
    allowZoom = false,
  ): { branch: DockBranch; finish: (committed: boolean) => void } | null {
    const resolved = this.#windowDockSource(source, allowZoom);
    if (!resolved || this.#outgoingDockTab) return null;
    const { tab, panes } = resolved;
    const ids = new Set(panes.map((pane) => pane.id));
    const root = source.paneId ? leafTree(source.paneId) : tab.root;
    const title = source.paneId ? panes[0].title : tab.title;
    const branch: DockBranch = {
      tab: {
        id: source.paneId ? newTabId() : tab.id,
        title: cleanTitle(title) ?? 'Terminal',
        root: toLayoutNode(
          root,
          new Map(panes.map((pane) => [pane.id, pane.host?.id ?? null])),
          new Set(panes.filter((pane) => pane.local).map((pane) => pane.id)),
        ),
        active_pane: source.paneId ?? tab.activePaneId ?? undefined,
      },
      panes: panes.flatMap((pane) =>
        pane.sessionId
          ? [
              {
                pane_id: pane.id,
                session_id: pane.sessionId,
                title: cleanTitle(pane.title) ?? 'Terminal',
              },
            ]
          : [],
      ),
    };
    this.#layoutChanges.push(tab.id);
    this.#outgoingDockTab = tab.id;
    this.#movingPanes = ids;
    let finished = false;
    return {
      branch,
      finish: (committed) => {
        if (finished) return;
        finished = true;
        this.#outgoingDockTab = null;
        this.#movingPanes = new Set();
        this.#layoutChanges = this.#layoutChanges.filter((id) => id !== tab.id);
        if (!committed) return;
        for (const pane of panes) {
          if (pane.sessionId) clearWriteQueue(pane.sessionId);
          this.#clearWatchdog(pane.id);
          disposeTerminal(pane.id);
          disposeFiles(pane.id);
        }
        const remainder = source.paneId ? removeNode(tab.root, source.paneId) : null;
        if (remainder) {
          this.#retainPanes(tab, remainder, ids);
          this.scheduleLayoutSave();
        } else {
          this.#removeTab(tab.id);
        }
      },
    };
  }

  canReceiveWindowDock(destination: DockDestination): boolean {
    if (this.#receivingDock || this.closeRequest) return false;
    if (supportsWindowDocking() && !this.isSessionWindow && !this.layoutLoaded) return false;
    if (destination.kind === 'strip') return this.tabs.length < MAX_TABS_PER_WINDOW;
    const { id } = destination;
    const tab = this.tabOfPane(id);
    return (
      !!tab &&
      !tab.zoomedPaneId &&
      !this.#layoutChanges.includes(tab.id) &&
      tab.panes.length < MAX_PANES_PER_TAB &&
      canInsertAdjacent(tab.root, id, leafTree(id))
    );
  }

  /** Attaches into a temporary channel first, then publishes an acknowledged layout. */
  async receiveWindowDock(token: string, destination: DockDestination): Promise<string[] | null> {
    if (!this.canReceiveWindowDock(destination)) {
      await cancelDock(token).catch(() => {});
      return null;
    }
    const target = destination.kind === 'pane' ? this.tabOfPane(destination.id) : null;
    this.#receivingDock = true;
    if (target) this.#layoutChanges.push(target.id);
    const prepared: ReturnType<typeof stageDockChannel>[] = [];
    let claimed = false;
    let committed = false;
    try {
      const branch = await claimDock(token);
      claimed = true;
      const tree = fromLayoutNode(branch.tab.root);
      const leaves = layoutLeaves(branch.tab.root);
      if (
        leaves.some((leaf) => this.paneById(leaf.pane)) ||
        (destination.kind === 'strip' && this.tabs.some((tab) => tab.id === branch.tab.id))
      )
        throw new Error('the destination already contains a pane or tab in this move');
      let root: TreeNode | null = tree;
      if (destination.kind === 'pane') {
        if (
          !target ||
          target.panes.length + leaves.length > MAX_PANES_PER_TAB ||
          !canInsertAdjacent(target.root, destination.id, tree)
        )
          throw new Error('this split cannot fit the moved panes');
        root = insertAdjacent(target.root, destination.id, tree, destination.edge);
        if (!root) throw new Error('the destination pane is no longer available');
      }
      const moved: Pane[] = [];
      if (
        leaves.some((leaf) => !leaf.local && !hosts.hosts.some((host) => host.id === leaf.host_id))
      ) {
        await hosts.load();
      }
      const live = await api.sessionList();
      for (const leaf of leaves) {
        const entry = branch.panes.find((pane) => pane.pane_id === leaf.pane);
        if (!entry) throw new Error('a moved pane is missing');
        const host = hosts.hosts.find((item) => item.id === leaf.host_id);
        if (!leaf.local && !host) throw new Error('a moved pane’s host is unavailable');
        const pane = leaf.local ? this.#newLocalPane() : this.#newPane(host ?? null, {}, false);
        pane.id = leaf.pane;
        pane.title = entry.title;
        pane.attachTo = entry.session_id;
        pane.shell = live.find((item) => item.id === entry.session_id)?.shell ?? null;
        moved.push(pane);
      }
      const attachments = moved.map((pane) => {
        const channel = stageDockChannel(pane.id);
        prepared.push(channel);
        return attachDock(token, pane.attachTo ?? '', channel.channel);
      });
      await Promise.all(attachments);
      if (destination.kind === 'strip' && this.tabs.length >= MAX_TABS_PER_WINDOW) {
        throw new Error('the destination tab strip is full');
      }
      if (prepared.some((channel) => !channel.seal())) {
        throw new Error('the terminal produced too much output while attaching');
      }
      try {
        await commitDock(token);
        committed = true;
      } catch (error) {
        // If the commit reached Rust but its response was interrupted,
        // cancellation returns the committed result and we still publish.
        committed = (await cancelDock(token).catch(() => 'cancelled')) === 'committed';
        if (!committed) throw error;
      }
      for (const pane of moved) pane.sessionId = pane.attachTo;
      const activePaneId = branch.tab.active_pane ?? moved[0]?.id ?? null;
      if (target) {
        target.root = root;
        target.panes = [...target.panes, ...moved];
        target.activePaneId = activePaneId;
        this.activeId = target.id;
      } else {
        this.tabs = [
          ...this.tabs,
          {
            id: branch.tab.id,
            title: branch.tab.title ?? 'Terminal',
            panes: moved,
            activePaneId,
            root,
          },
        ];
        this.activeId = branch.tab.id;
      }
      this.scheduleLayoutSave();
      return moved.map((pane) => pane.id);
    } catch (error) {
      if (claimed) {
        await cancelDock(token).catch(() => {});
        notify({ key: 'session.attach-failed', values: { detail: errorMessage(error) } });
      }
      return null;
    } finally {
      if (!committed) for (const channel of prepared) channel.discard();
      if (target) this.#layoutChanges = this.#layoutChanges.filter((id) => id !== target.id);
      this.#receivingDock = false;
    }
  }

  /** Adjusts the size of a split. */
  resizeSplit(tab: Tab, splitId: string, ratio: number): void {
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    if (this.#layoutChanges.includes(stored.id)) return;
    stored.root = setRatio(stored.root, splitId, ratio);
    this.scheduleLayoutSave();
  }

  /**
   * Closes a pane: the session is closed, the pane is removed and the tree
   * collapses. The tab is closed when its last pane is gone.
   */
  async closePane(pane: Pane): Promise<void> {
    const tab = this.#storedTab(pane.id);
    if (!tab) return;
    await this.#whileLayoutChanges(tab.id, () => this.#closePane(tab, pane));
  }

  async #closePane(tab: Tab, pane: Pane): Promise<void> {
    const stored = tab.panes.find((entry) => entry.id === pane.id);
    if (stored?.sessionId) {
      // Input that waits for the session must not outlive the pane.
      clearWriteQueue(stored.sessionId);
      try {
        await api.sessionClose(stored.sessionId);
      } catch (err) {
        // The session may already be gone; the pane is closing either way.
        if (!/no session/i.test(errorMessage(err))) {
          notify({ key: 'session.close-failed', values: { detail: errorMessage(err) } });
        }
      }
      // The session is gone: closing the tab must not close it again.
      stored.sessionId = null;
    }
    // The pane is really removed: only now does its terminal go away.
    this.#clearWatchdog(pane.id);
    discardDockChannel(pane.id);
    disposeTerminal(pane.id);
    disposeFiles(pane.id);
    const root = removeNode(tab.root, pane.id);
    const panes = tab.panes.filter((entry) => entry.id !== pane.id);
    if (!root || panes.length === 0) {
      await this.#close(tab);
      return;
    }
    const activePaneId =
      tab.activePaneId === pane.id ? (collectPanes(root)[0] ?? null) : tab.activePaneId;
    tab.root = root;
    tab.panes = panes;
    tab.activePaneId = activePaneId;
    if (tab.zoomedPaneId === pane.id || panes.length < 2) tab.zoomedPaneId = null;
    this.scheduleLayoutSave();
  }

  /** True while a pane has (or is starting) a session of its own. */
  isLive(pane: Pane): boolean {
    if (!hasSession(pane)) return false;
    const state = pane.status.state;
    return (
      state === 'ready' ||
      state === 'connecting' ||
      state === 'authenticating' ||
      state === 'reconnecting'
    );
  }

  /**
   * Closes a tab, after asking when it holds a live session: the close
   * button, Close session and the shortcut all come through here. A tab
   * without a live session (empty, failed, restored) closes at once.
   */
  requestClose(tab: Tab): void {
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    if (this.#layoutChanges.includes(stored.id)) return;
    const live = stored.panes.filter((pane) => this.isLive(pane)).length;
    if (live === 0) {
      void this.close(stored);
      return;
    }
    this.closeRequest = { kind: 'tab', tabId: stored.id, paneId: null, live };
  }

  /** Closes one pane, after asking when its session is live. */
  requestClosePane(pane: Pane): void {
    const tab = this.#storedTab(pane.id);
    const stored = tab?.panes.find((entry) => entry.id === pane.id);
    if (!tab || !stored || this.#layoutChanges.includes(tab.id)) return;
    if (!this.isLive(stored)) {
      void this.closePane(stored);
      return;
    }
    this.closeRequest = { kind: 'pane', tabId: tab.id, paneId: stored.id, live: 1 };
  }

  /** The user confirmed the pending close. */
  async confirmClose(): Promise<void> {
    const request = this.closeRequest;
    this.closeRequest = null;
    if (!request) return;
    const tab = this.tabs.find((entry) => entry.id === request.tabId);
    if (!tab) return;
    if (request.kind === 'tab') {
      await this.close(tab);
      return;
    }
    const pane = tab.panes.find((entry) => entry.id === request.paneId);
    if (pane) await this.closePane(pane);
  }

  /** The user backed out of the pending close. */
  cancelClose(): void {
    this.closeRequest = null;
  }

  async close(tab: Tab): Promise<void> {
    await this.#whileLayoutChanges(tab.id, () => this.#close(tab));
  }

  async #whileLayoutChanges(tabId: string, operation: () => Promise<void>): Promise<void> {
    if (this.#layoutChanges.includes(tabId) || this.#receivingDock) return;
    this.#layoutChanges.push(tabId);
    try {
      await operation();
    } finally {
      this.#layoutChanges.splice(this.#layoutChanges.indexOf(tabId), 1);
    }
  }

  async #close(tab: Tab): Promise<void> {
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    for (const pane of stored.panes) {
      if (!pane.sessionId) continue;
      clearWriteQueue(pane.sessionId);
      try {
        await api.sessionClose(pane.sessionId);
      } catch (err) {
        if (!/no session/i.test(errorMessage(err))) {
          notify({ key: 'session.close-failed', values: { detail: errorMessage(err) } });
        }
      }
    }
    for (const pane of stored.panes) {
      this.#clearWatchdog(pane.id);
      discardDockChannel(pane.id);
      disposeTerminal(pane.id);
      disposeFiles(pane.id);
    }
    this.#removeTab(tab.id);
  }

  /** Drops a tab from the list (its sessions are already closed or moved). */
  #removeTab(tabId: string): void {
    this.tabs = this.tabs.filter((entry) => entry.id !== tabId);
    this.scheduleLayoutSave();
    if (this.activeId === tabId) {
      const next = this.tabs[this.tabs.length - 1];
      this.activeId = next ? next.id : null;
    }
    // A session window with nothing left to show closes itself.
    if (this.isSessionWindow && this.tabs.length === 0 && this.windowLabel) {
      void api.windowClose(this.windowLabel).catch(() => {
        // The window is already closing.
      });
    }
  }

  rename(tab: Tab, title: string): void {
    const trimmed = title.trim();
    if (trimmed.length === 0) return;
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    stored.title = trimmed;
    this.scheduleLayoutSave();
  }

  setActive(id: string): void {
    if (this.tabs.some((tab) => tab.id === id)) this.activeId = id;
  }

  cycleActive(direction: 1 | -1): void {
    if (this.tabs.length === 0) return;
    const index = this.tabs.findIndex((tab) => tab.id === this.activeId);
    const nextIndex = (index + direction + this.tabs.length) % this.tabs.length;
    this.activeId = this.tabs[nextIndex].id;
  }

  /** Moves a tab to a new index (drag & drop reordering). */
  reorder(from: number, to: number): void {
    // Invalid indices (stale drag state) are ignored, never clamped.
    if (from === to || from < 0 || from >= this.tabs.length) return;
    if (to < 0 || to >= this.tabs.length) return;
    const next = [...this.tabs];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    this.tabs = next;
    this.scheduleLayoutSave();
  }

  /**
   * Persists the tab layout (hosts + order + pane tree) so it survives a
   * restart. Restored tabs are placeholders: the user reconnects them
   * explicitly (secrets are never stored).
   */
  scheduleLayoutSave(): void {
    if (this.#layoutTimer) clearTimeout(this.#layoutTimer);
    this.#layoutTimer = setTimeout(() => {
      void this.saveLayout();
    }, LAYOUT_SAVE_DEBOUNCE_MS);
  }

  async saveLayout(): Promise<void> {
    // A session window shows moved sessions and does not own the saved layout.
    if (this.isSessionWindow) return;
    // Before the saved layout is read, an empty store must not replace it.
    if (!this.layoutLoaded && this.tabs.length === 0) return;
    const doc = this.toLayoutDoc();
    try {
      await api.layoutSave(doc);
    } catch (error) {
      notify({
        key: 'layout.save-failed',
        entityId: MAIN_WINDOW_LAYOUT_ID,
        values: { detail: errorMessage(error) },
      });
    }
  }

  /** Builds the layout document for the current tabs. */
  toLayoutDoc(): WorkspaceDoc {
    return {
      version: 1,
      windows: [
        {
          id: MAIN_WINDOW_LAYOUT_ID,
          tabs: this.tabs.map((tab) => ({
            id: tab.id,
            title: tab.title,
            root: toLayoutNode(
              tab.root,
              new Map(tab.panes.map((pane) => [pane.id, pane.host?.id ?? null])),
              new Set(tab.panes.filter((pane) => pane.local === true).map((pane) => pane.id)),
            ),
            active_pane: tab.activePaneId ?? undefined,
          })),
          active_tab: this.activeId ?? undefined,
        },
      ],
      active_window: MAIN_WINDOW_LAYOUT_ID,
      // Additive field: the page the user was on (documents from before
      // routing simply lack it).
      last_route: route.route,
    };
  }

  /**
   * Restores the tab layout. Restored tabs are **not** connected: they show
   * a reconnect affordance, because the credentials are not stored.
   */
  async restoreLayout(): Promise<void> {
    try {
      await this.#restoreLayout();
    } finally {
      this.layoutLoaded = true;
    }
  }

  async #restoreLayout(): Promise<void> {
    let doc: WorkspaceDoc | null = null;
    try {
      doc = await api.layoutLoad();
    } catch {
      return;
    }
    // Restore the page the user was on (the URL hash wins on a dev reload).
    route.restore(doc?.last_route);
    const windowLayout =
      doc?.windows.find((window) => window.id === doc.active_window) ?? doc?.windows[0];
    if (!windowLayout || windowLayout.tabs.length === 0) return;

    const byId = new Map(hosts.hosts.map((host) => [host.id, host]));
    const restored: Tab[] = [];
    for (const tabLayout of windowLayout.tabs) {
      const leaves = layoutLeaves(tabLayout.root);
      const panes: Pane[] = [];
      for (const leaf of leaves) {
        if (leaf.local) {
          // A shell on this computer needs nothing from the user: it starts again.
          const local = this.#newLocalPane();
          local.id = leaf.pane;
          panes.push(local);
          continue;
        }
        const host = leaf.host_id ? byId.get(leaf.host_id) : undefined;
        if (leaf.host_id && !host) continue; // the host was deleted meanwhile
        const pane = this.#newPane(host ?? null, {}, false);
        pane.id = leaf.pane;
        pane.title = host?.name ?? 'New pane';
        pane.status = { state: 'closed', reason: 'not connected' };
        pane.dead = true;
        pane.restored = true;
        panes.push(pane);
      }
      if (panes.length === 0) continue;
      const root = pruneTree(fromLayoutNode(tabLayout.root), new Set(panes.map((pane) => pane.id)));
      if (!root) continue;
      const activePaneId =
        tabLayout.active_pane && panes.some((pane) => pane.id === tabLayout.active_pane)
          ? tabLayout.active_pane
          : (panes[0].id ?? null);
      restored.push({
        id: tabLayout.id || newTabId(),
        title: tabLayout.title ?? panes[0].title,
        panes,
        activePaneId,
        root,
        zoomedPaneId: null,
      });
    }
    if (restored.length > 0) {
      this.tabs = restored;
      this.activeId =
        restored.find((tab) => tab.id === windowLayout.active_tab)?.id ?? restored[0].id;
    }
  }

  /**
   * Creates a view for a session owned by another window (the tab was
   * moved). The session itself is not restarted.
   */
  attachTab(sessionId: string, host: Host): Tab {
    // The session id is NOT set yet: the terminal view attaches to
    // `attachTo` (it never closes it) and records the id once attached.
    const pane: Pane = {
      ...this.#newPane(host, {}, false),
      id: newPaneId(),
      status: { state: 'connecting' },
      attachTo: sessionId,
    };
    const tab: Tab = {
      id: newTabId(),
      title: host.name,
      panes: [pane],
      activePaneId: pane.id,
      root: leafTree(pane.id),
      zoomedPaneId: null,
    };
    this.tabs = [...this.tabs, tab];
    this.activeId = tab.id;
    return tab;
  }

  /** Creates a view for a local shell owned by another window (see `attachTab`). */
  attachLocalTab(sessionId: string, shell: string | null): Tab {
    const pane: Pane = {
      ...this.#newLocalPane(),
      shell,
      attachTo: sessionId,
    };
    const tab: Tab = {
      id: newTabId(),
      title: LOCAL_TITLE,
      panes: [pane],
      activePaneId: pane.id,
      root: leafTree(pane.id),
      zoomedPaneId: null,
    };
    this.tabs = [...this.tabs, tab];
    this.activeId = tab.id;
    return tab;
  }

  /** Moves the connected branch to a new window, leaving disconnected panes in place. */
  async moveToNewWindow(tab: Tab): Promise<void> {
    if (!supportsWindowDocking()) {
      await this.#whileLayoutChanges(tab.id, () => this.#moveToNewWindow(tab));
      return;
    }
    const source = { tabId: tab.id };
    if (this.#windowDockSource(source, true)) {
      await this.#openDockWindow(source);
      return;
    }
    const stored = this.tabs.find((entry) => entry.id === tab.id);
    if (!stored) return;
    for (const pane of stored.panes) {
      if (pane.sessionId && pane.status.state === 'ready') {
        await this.#openDockWindow({ tabId: tab.id, paneId: pane.id });
      }
    }
  }

  async #openDockWindow(source: DockSource): Promise<void> {
    const move = this.holdWindowDock(source, true);
    if (!move) return;
    const token = crypto.randomUUID();
    let committed = false;
    try {
      await routeDock('desktop', token, move.branch);
      committed = await waitForDock(token);
      if (!committed) throw new Error('the new window did not accept the terminal');
    } catch (error) {
      committed = (await cancelDock(token).catch(() => 'cancelled')) === 'committed';
      if (!committed)
        notify({ key: 'session.move-failed', values: { detail: errorMessage(error) } });
    } finally {
      move.finish(committed);
    }
  }

  async #moveToNewWindow(tab: Tab): Promise<void> {
    const stored = this.tabs.find((entry) => entry.id === tab.id) ?? tab;
    const movable = stored.panes.filter(
      (pane) => pane.sessionId !== null && pane.status.state === 'ready',
    );
    if (movable.length === 0) return;

    const moved: Pane[] = [];
    for (const pane of movable) {
      if (!pane.sessionId) continue;
      const title = stored.panes.length > 1 ? pane.title : stored.title;
      try {
        await api.windowOpenSession(pane.sessionId, title);
        moved.push(pane);
      } catch (err) {
        notify({ key: 'session.move-failed', values: { detail: errorMessage(err) } });
      }
    }
    if (moved.length === 0) return;

    // The views move: drop them here without closing the sessions. The
    // main window must stop receiving their output.
    for (const pane of moved) {
      // The window that takes the tab over types into it from now on.
      if (pane.sessionId) {
        clearWriteQueue(pane.sessionId);
        await this.#detachView(pane.sessionId);
      }
      this.#clearWatchdog(pane.id);
      disposeTerminal(pane.id);
      disposeFiles(pane.id);
    }

    const movedIds = new Set(moved.map((pane) => pane.id));
    let root: TreeNode | null = stored.root;
    for (const id of movedIds) root = root ? removeNode(root, id) : null;
    const remaining = stored.panes.filter((pane) => !movedIds.has(pane.id));
    if (!root || remaining.length === 0) {
      this.#removeTab(stored.id);
      return;
    }
    stored.root = root;
    stored.panes = remaining;
    if (stored.activePaneId && movedIds.has(stored.activePaneId)) {
      stored.activePaneId = collectPanes(root)[0] ?? null;
    }
    if ((stored.zoomedPaneId && movedIds.has(stored.zoomedPaneId)) || remaining.length < 2) {
      stored.zoomedPaneId = null;
    }
    this.scheduleLayoutSave();
  }

  /**
   * Tells the backend this window no longer shows a session. Best effort:
   * an older backend has no such command, and the session is never closed.
   */
  async #detachView(sessionId: string): Promise<void> {
    try {
      await api.sessionDetach(sessionId);
    } catch {
      // Unsupported or already gone: the view is dropped here regardless.
    }
  }

  /**
   * Keeps a passphrase the user typed (and wants remembered) until the
   * session it unlocked a key for has authenticated. A later answer for the
   * same session replaces it (the first one was wrong).
   */
  stashPassphrase(sessionId: string, hostId: string, value: string): void {
    this.#pendingPassphrases.set(sessionId, { hostId, value });
  }

  /** Forgets a stashed passphrase (the answer never reached the backend). */
  discardPassphrase(sessionId: string): void {
    this.#pendingPassphrases.delete(sessionId);
  }

  /** Stores the stashed passphrase of a session (it authenticated). */
  async #rememberPassphrase(sessionId: string | null): Promise<void> {
    if (!sessionId) return;
    const pending = this.#pendingPassphrases.get(sessionId);
    if (!pending) return;
    this.#pendingPassphrases.delete(sessionId);
    try {
      await api.secretSet(pending.hostId, 'passphrase', pending.value);
      notify({ key: 'credential.stored' });
    } catch (err) {
      notify({ key: 'credential.store-failed', values: { detail: errorMessage(err) } });
    }
  }

  /** Applies a backend status event to a pane. */
  applyStatus(pane: Pane, status: SessionStatus): void {
    // A pane that was removed meanwhile must not be updated by a late event.
    const target = this.#storedPane(pane);
    if (!target) return;
    target.status = status;
    target.errorMessage = null;
    // The forwards live and die with the connection (the backend forgets
    // them on every status but `ready`).
    if (status.state !== 'ready') target.forwards = [];

    // Only `closed` arms the watchdog; any other state settles the wait.
    if (status.state !== 'closed') this.#clearWatchdog(target.id);

    switch (status.state) {
      case 'ready':
        target.hadReady = true;
        target.connectedAt = Date.now();
        target.dead = false;
        target.awaitingReconnect = false;
        target.lastFailure = null;
        void this.rememberSecret(target);
        void this.#rememberPassphrase(target.sessionId);
        break;
      case 'connecting':
      case 'authenticating':
      case 'reconnecting':
        target.dead = false;
        target.awaitingReconnect = false;
        target.lastFailure = null;
        break;
      case 'failed':
        target.lastFailure = { category: status.category, message: status.message };
        target.errorMessage = status.message;
        // Nothing the user typed for this attempt is worth keeping.
        if (target.sessionId) this.#pendingPassphrases.delete(target.sessionId);
        break;
      case 'closed':
        // A network death after `ready` is retried by the backend; a give-up
        // ("gave up after N attempts") or a non-network failure is final.
        if (this.isRetriable(target) && !/gave up/i.test(status.reason)) {
          target.dead = false;
          target.awaitingReconnect = true;
          this.armWatchdog(target);
        } else {
          target.dead = true;
          target.awaitingReconnect = false;
        }
        break;
    }
  }

  /** The pane as the store holds it (the reactive instance). */
  #storedPane(pane: Pane): Pane | null {
    for (const tab of this.tabs) {
      const found = tab.panes.find((entry) => entry.id === pane.id);
      if (found) return found;
    }
    return null;
  }

  private isRetriable(pane: Pane): boolean {
    if (!pane.hadReady) return false;
    const category = pane.lastFailure?.category;
    return category === 'network' || category === 'timeout';
  }

  /** Arms the watchdog of a pane; a previous one is replaced, never stacked. */
  private armWatchdog(pane: Pane): void {
    this.#clearWatchdog(pane.id);
    this.#watchdogs.set(
      pane.id,
      setTimeout(() => {
        this.#watchdogs.delete(pane.id);
        if (pane.awaitingReconnect) {
          pane.dead = true;
          pane.awaitingReconnect = false;
          pane.errorMessage = pane.errorMessage ?? 'connection lost';
        }
      }, RECONNECT_WATCHDOG_MS),
    );
  }

  #clearWatchdog(paneId: string): void {
    const timer = this.#watchdogs.get(paneId);
    if (timer !== undefined) clearTimeout(timer);
    this.#watchdogs.delete(paneId);
  }

  /** Records what became of one port forward (a newer report replaces the older one). */
  applyForward(pane: Pane, forward: ForwardUpdate): void {
    const target = this.#storedPane(pane);
    if (!target) return;
    target.forwards = [
      ...(target.forwards ?? []).filter((entry) => entry.id !== forward.id),
      forward,
    ].sort((a, b) => a.id - b.id);
  }

  /**
   * Reads what the backend says about the forwards (and the missing approval)
   * of the session of a pane that is connected but whose view never attached to
   * it, so no `forward` update reached the store: the Hosts page shows a session
   * before the Sessions page is opened. The same `SessionInfo` a view attaching
   * to the session reads, applied through the same two methods, so the inspector
   * and the toolbar tell one story. Asked once per connection.
   */
  async refreshInfo(pane: Pane): Promise<void> {
    const target = this.#storedPane(pane);
    if (!target?.sessionId || target.status.state !== 'ready') return;
    const key = `${target.sessionId}:${target.connectedAt ?? 0}`;
    if (this.#infoAsked.get(target.id) === key) return;
    this.#infoAsked.set(target.id, key);
    try {
      const info = (await api.sessionList()).find((entry) => entry.id === target.sessionId);
      if (!info) return;
      for (const forward of info.forwards ?? []) this.applyForward(target, forward);
      if (info.exec_pending) this.markExecPending(target);
    } catch {
      // Not readable now: the view that attaches later reads it again.
    }
  }

  /**
   * The session runs without the synced startup command, agent forwarding,
   * environment and exposed forwards (this device has not approved them).
   * The pane remembers it and the user is told once; the notice has a button
   * that opens the review.
   */
  markExecPending(pane: Pane): void {
    const target = this.#storedPane(pane);
    if (!target || target.execPending === true) return;
    target.execPending = true;
    if (target.host) {
      notify({
        key: 'host.exec-pending',
        entityId: target.host.id,
        values: { name: target.host.name },
        action: 'review-host-exec',
      });
    }
  }

  /** Applies a channel update to a pane. */
  applyUpdate(pane: Pane, update: SessionUpdate): void {
    switch (update.kind) {
      case 'status':
        this.applyStatus(pane, update.status);
        break;
      case 'exit':
        pane.exitCode = update.code;
        break;
      case 'forward':
        this.applyForward(pane, update.forward);
        break;
      case 'exec_pending':
        this.markExecPending(pane);
        break;
      case 'data':
        // Terminal bytes are handled by the terminal view itself.
        break;
    }
  }

  /**
   * Forces a new connection attempt for a pane (retry after failure).
   *
   * New secrets (collected by the connect dialog) mean the old session, which
   * holds the old credentials, is replaced by a fresh one.
   */
  retry(pane: Pane, secrets?: SessionSecrets, remember?: boolean, hops?: HopAnswers): void {
    const target = this.#storedPane(pane) ?? pane;
    const tab = this.tabOfPane(target.id);
    if (tab && this.#layoutChanges.includes(tab.id)) return;
    this.#clearWatchdog(target.id);
    target.dead = false;
    target.awaitingReconnect = false;
    target.errorMessage = null;
    target.exitCode = null;
    // A restored pane connects only when the user asks: this is the ask.
    target.restored = false;
    target.status = { state: 'connecting' };
    if (secrets) {
      target.secrets = secrets;
      target.freshConnect = true;
      if (remember !== undefined) target.rememberSecret = remember;
    }
    if (hops) {
      target.hopSecrets = hops.secrets;
      target.hopRemember = [...hops.remember];
      target.freshConnect = true;
    }
    target.generation += 1;
  }

  /**
   * Stores the secret in the OS credential store and drops the in-memory
   * copy. Called once the connection is established.
   */
  async rememberSecret(pane: Pane): Promise<void> {
    const target = this.#storedPane(pane) ?? pane;
    await this.#rememberHopSecrets(target);
    if (!target.rememberSecret || !target.host) return;
    const password = target.secrets.password;
    const passphrase = target.secrets.passphrase;
    if (!password && !passphrase) return;
    const kind = password ? 'password' : 'passphrase';
    const value = password ?? passphrase;
    if (!value) return;
    try {
      await api.secretSet(target.host.id, kind, value);
      // The credential store holds it now: do not keep it in the frontend.
      if (password) target.secrets.password = undefined;
      if (passphrase) target.secrets.passphrase = undefined;
      // The hosts table shows the same fact in its Authentication column.
      if (password) hosts.markPasswordStored(target.host.id, true);
      notify({ key: 'credential.stored' });
    } catch (err) {
      notify({ key: 'credential.store-failed', values: { detail: errorMessage(err) } });
    }
  }

  /**
   * Stores the passwords typed for jump hosts that the user asked to keep, once
   * the connection through them is established, and drops every typed hop
   * secret from memory.
   */
  async #rememberHopSecrets(target: Pane): Promise<void> {
    const typed = target.hopSecrets;
    if (!typed) return;
    const keep = new Set(target.hopRemember ?? []);
    for (const [hopId, secrets] of Object.entries(typed)) {
      const password = secrets.password;
      if (!password || !keep.has(hopId)) continue;
      try {
        await api.secretSet(hopId, 'password', password);
        hosts.markPasswordStored(hopId, true);
        secrets.password = undefined;
        notify({ key: 'credential.stored' });
      } catch (err) {
        notify({ key: 'credential.store-failed', values: { detail: errorMessage(err) } });
      }
    }
  }

  /** Local failure (e.g. the backend refused to start the connection). */
  fail(pane: Pane, message: string): void {
    const target = this.#storedPane(pane) ?? pane;
    target.errorMessage = message;
    target.dead = true;
    target.awaitingReconnect = false;
    target.status = { state: 'failed', category: 'local', message };
  }
}

export const sessions = new SessionStore();
