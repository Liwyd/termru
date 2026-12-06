import type { Pane, Tab } from '../stores/sessions.svelte';
import { hasSession, paneReason, type StatusTone } from '../terminal/session-view';
import type { Host } from '../types';

/**
 * What the Sessions list and the session screen say about a session: the dot
 * that stands for its state, the line under its name, the words of the
 * "connection lost" card. Pure functions of the store's data (and of the time
 * the caller passes in), so the wording is in one place and testable without
 * a DOM.
 */

/** The dot of a session: jade live, amber while it connects, red when it is down, grey otherwise. */
export type Dot = 'live' | 'busy' | 'down' | 'idle';

export interface StatusLine {
  dot: Dot;
  text: string;
}

/** The part of a pane the status words need. */
export type PaneFacts = Pick<
  Pane,
  | 'status'
  | 'host'
  | 'local'
  | 'dead'
  | 'restored'
  | 'awaitingReconnect'
  | 'hadReady'
  | 'connectedAt'
  | 'errorMessage'
  | 'exitCode'
>;

/** `just now`, `12 min`, `2 h`, `3 d`: how long a session has been connected. */
export function durationText(since: number | null | undefined, now = Date.now()): string {
  if (!since || since <= 0) return '';
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

/** `09:38`: the time of day a session went down. */
export function clockText(at: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
}

function dotOfTone(tone: StatusTone): Dot {
  switch (tone) {
    case 'ready':
      return 'live';
    case 'busy':
      return 'busy';
    case 'failed':
    case 'closed':
      return 'down';
    default:
      return 'idle';
  }
}

/** The dot of one pane. A session the backend is reconnecting is amber, not red. */
export function paneDot(pane: PaneFacts): Dot {
  if (!hasSession(pane)) return 'idle';
  const state = pane.status.state;
  if (state === 'ready') return 'live';
  if (state === 'connecting' || state === 'authenticating' || state === 'reconnecting')
    return 'busy';
  if (state === 'closed' && pane.awaitingReconnect) return 'busy';
  if (state === 'closed' && pane.restored) return 'idle';
  return dotOfTone(state === 'failed' ? 'failed' : 'closed');
}

const SEVERITY: Record<Dot, number> = { live: 0, busy: 1, idle: 2, down: 3 };

/** The pane that says the most about a tab: its worst one (the focused one wins a tie). */
export function worstPane(tab: Pick<Tab, 'panes' | 'activePaneId'>): Pane | null {
  const panes = tab.panes.filter((pane) => hasSession(pane));
  if (panes.length === 0) return tab.panes[0] ?? null;
  let worst = panes.find((pane) => pane.id === tab.activePaneId) ?? panes[0];
  for (const pane of panes) {
    if (SEVERITY[paneDot(pane)] > SEVERITY[paneDot(worst)]) worst = pane;
  }
  return worst;
}

/** The dot of a tab: that of its worst pane. */
export function tabDot(tab: Pick<Tab, 'panes' | 'activePaneId'>): Dot {
  const worst = worstPane(tab);
  return worst ? paneDot(worst) : 'idle';
}

/**
 * The line under a session's name: `Connected · 12 min`, `Reconnecting ·
 * attempt 2`, `Disconnected · 09:38`. `endedAt` is when the session went down
 * (the caller keeps it; the store does not).
 */
export function statusLine(pane: PaneFacts, now = Date.now(), endedAt?: number | null): StatusLine {
  const dot = paneDot(pane);
  if (!hasSession(pane)) return { dot, text: 'Choose a host' };
  const local = pane.local === true;
  const at = endedAt ? clockText(endedAt) : '';
  const status = pane.status;
  switch (status.state) {
    case 'ready': {
      const word = local ? 'Running' : 'Connected';
      const since = durationText(pane.connectedAt, now);
      return { dot, text: since ? `${word} · ${since}` : word };
    }
    case 'connecting':
      return { dot, text: local ? 'Starting…' : 'Connecting…' };
    case 'authenticating':
      return { dot, text: 'Signing in…' };
    case 'reconnecting':
      return { dot, text: `Reconnecting · attempt ${status.attempt}` };
    case 'failed':
      return { dot, text: at ? `Failed · ${at}` : 'Failed' };
    case 'closed':
      if (pane.awaitingReconnect) return { dot, text: 'Reconnecting…' };
      if (pane.restored) return { dot, text: 'Not connected' };
      if (local) return { dot, text: 'Exited' };
      return { dot, text: at ? `Disconnected · ${at}` : 'Disconnected' };
  }
}

/** How many sessions are in each state, for the line under the page title. */
export interface Summary {
  live: number;
  connecting: number;
  reconnecting: number;
  offline: number;
}

export function summarize(tabs: Pick<Tab, 'panes' | 'activePaneId'>[]): Summary {
  const out: Summary = { live: 0, connecting: 0, reconnecting: 0, offline: 0 };
  for (const tab of tabs) {
    const worst = worstPane(tab);
    if (!worst) continue;
    const dot = paneDot(worst);
    if (dot === 'live') out.live += 1;
    else if (dot === 'busy') {
      const again =
        worst.status.state === 'reconnecting' || worst.awaitingReconnect || worst.hadReady;
      if (again) out.reconnecting += 1;
      else out.connecting += 1;
    } else out.offline += 1;
  }
  return out;
}

/** `2 live · 1 reconnecting · 1 offline`: what is zero is left out. */
export function summaryText(summary: Summary): string {
  const parts: string[] = [];
  if (summary.live > 0) parts.push(`${summary.live} live`);
  if (summary.connecting > 0) parts.push(`${summary.connecting} connecting`);
  if (summary.reconnecting > 0) parts.push(`${summary.reconnecting} reconnecting`);
  if (summary.offline > 0) parts.push(`${summary.offline} offline`);
  return parts.join(' · ');
}

/** `user@host`, the line under the host name of the session screen (the port only when it is not 22). */
export function userAtHost(host: Pick<Host, 'username' | 'address' | 'port'>): string {
  return `${host.username}@${host.address}${host.port === 22 ? '' : `:${host.port}`}`;
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The words of the card over a session that is not running. */
export interface LostCopy {
  title: string;
  body: string;
  /** The primary button: bring the session back. */
  retry: string;
}

export function lostCopy(pane: PaneFacts, endedAt?: number | null): LostCopy {
  const name = pane.host?.name ?? 'The shell';
  if (pane.local) {
    const reason = paneReason(pane);
    return {
      title: 'Shell exited',
      body: reason ? `${reason}. Restart to open a new shell.` : 'Restart to open a new shell.',
      retry: 'Restart',
    };
  }
  if (pane.restored) {
    return {
      title: 'Not connected',
      body: `Connect to ${name} to pick up where you left off.`,
      retry: 'Connect',
    };
  }
  const at = endedAt ? ` at ${clockText(endedAt)}` : '';
  // The backend's own words are for a cause worth saying (`Process exited with
  // code 1`); the generic ones say less than the plain sentence does.
  const said = paneReason(pane);
  const reason = said && !/^(connection lost|not connected|closed)$/iu.test(said) ? said : null;
  const kept = pane.hadReady ? ' Your scrollback is kept.' : '';
  if (!pane.hadReady && pane.status.state === 'failed') {
    return {
      title: 'Could not connect',
      body: reason ? `${upperFirst(reason)}${at}.` : `${name} did not accept the connection${at}.`,
      retry: 'Try again',
    };
  }
  return {
    title: 'Connection lost',
    body: `${reason ? upperFirst(reason) : `${name} stopped responding`}${at}.${kept}`,
    retry: 'Reconnect',
  };
}
