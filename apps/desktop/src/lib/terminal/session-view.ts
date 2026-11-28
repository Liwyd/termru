/**
 * What the Sessions page says about a session: status words, the lines of
 * the pane footer and the status bar. Pure functions of the store's data, so
 * the wording is in one place and testable without a DOM.
 */

import type { Host, SessionStatus } from '../types';
import type { Pane, Tab } from '../stores/sessions.svelte';

/**
 * How a status looks: it picks the colour and the glyph. `closed` is a session
 * that dropped (amber, "Disconnected"); `idle` is one that was never connected
 * in this window (restored from a saved layout: grey, "Not connected").
 */
export type StatusTone = 'ready' | 'busy' | 'failed' | 'closed' | 'idle';

/**
 * The pane carries a session: an SSH connection to a host, or a shell on this
 * computer. A pane without one is empty and waits for the user to pick a host.
 */
export function hasSession(pane: Pick<Pane, 'host' | 'local'>): boolean {
  return pane.host !== null || pane.local === true;
}

/** The pane is a shell on this computer: no host, no reconnect, no forwards, no files. */
export function isLocalPane(pane: Pick<Pane, 'local'>): boolean {
  return pane.local === true;
}

export function statusTone(status: SessionStatus): StatusTone {
  switch (status.state) {
    case 'ready':
      return 'ready';
    case 'connecting':
    case 'authenticating':
    case 'reconnecting':
      return 'busy';
    case 'failed':
      return 'failed';
    case 'closed':
      return 'closed';
  }
}

/** The tone of a pane: a restored pane that was never connected is idle, not broken. */
export function paneTone(pane: Pick<Pane, 'status' | 'restored' | 'host' | 'local'>): StatusTone {
  if (!hasSession(pane)) return 'idle';
  const tone = statusTone(pane.status);
  return tone === 'closed' && pane.restored ? 'idle' : tone;
}

/** The one-word status of a pane (colour is never the only signal). */
export function statusLabel(pane: Pick<Pane, 'status' | 'restored' | 'host' | 'local'>): string {
  if (!hasSession(pane)) return 'Empty';
  const status = pane.status;
  // A local shell is running or it has exited: it never connects or drops.
  if (isLocalPane(pane)) {
    switch (status.state) {
      case 'ready':
        return 'Running';
      case 'failed':
        return 'Failed';
      case 'closed':
        return 'Exited';
      default:
        return 'Starting';
    }
  }
  switch (status.state) {
    case 'ready':
      return 'Connected';
    case 'connecting':
      return 'Connecting';
    case 'authenticating':
      return 'Authenticating';
    case 'reconnecting':
      return 'Reconnecting';
    case 'failed':
      return 'Failed';
    case 'closed':
      return pane.restored ? 'Not connected' : 'Disconnected';
  }
}

/**
 * The reason a session is not connected, when the app knows one: what the
 * backend said, or the exit code of the remote process. It is the line the
 * footer of the pane shows after the state, so the last output stays whole.
 */
export function paneReason(
  pane: Pick<Pane, 'status' | 'host' | 'local' | 'restored' | 'errorMessage' | 'exitCode'>,
): string | null {
  if (!hasSession(pane) || pane.restored) return null;
  const status = pane.status;
  const text = (value: string | null | undefined): string | null => value?.trim() || null;
  switch (status.state) {
    case 'failed':
      return text(status.message) ?? text(pane.errorMessage);
    case 'closed':
      if (isLocalPane(pane)) return exitedWords(pane);
      if (pane.exitCode !== null && pane.exitCode !== undefined) {
        return `Process exited with code ${pane.exitCode}`;
      }
      return text(pane.errorMessage) ?? text(status.reason);
    case 'reconnecting':
      return text(status.last_error);
    default:
      return null;
  }
}

/**
 * How a local shell ended: `Exited (code 0)`, `Exited (signal Hangup)`. The
 * backend's reason for a local session is already `code N` or `signal X`;
 * the exit code that arrived first wins.
 */
function exitedWords(pane: Pick<Pane, 'status' | 'exitCode'>): string {
  if (pane.exitCode !== null && pane.exitCode !== undefined) {
    return `Exited (code ${pane.exitCode})`;
  }
  const reason = pane.status.state === 'closed' ? pane.status.reason.trim() : '';
  return reason ? `Exited (${reason})` : 'Exited';
}

/** What a tab says about its sessions: the worst of its panes, as a tone and a word. */
export interface TabHealth {
  tone: StatusTone;
  /** `Connected`, `Connecting`, `Reconnecting`, `Disconnected`, `Failed`, `Not connected`. */
  word: string;
  /** How many panes (with a host) are in this state, of how many there are. */
  count: number;
  of: number;
}

const SEVERITY: Record<StatusTone, number> = { ready: 0, busy: 1, idle: 2, closed: 3, failed: 4 };

/**
 * The state of a tab is the state of its worst pane, not of the one with the
 * focus: a split whose other pane lost its connection is not a green tab. The
 * tab strip and the sidebar's Live list both say it with this.
 */
export function tabHealth(tab: Pick<Tab, 'panes'>): TabHealth {
  const panes = tab.panes.filter((pane) => hasSession(pane));
  if (panes.length === 0) return { tone: 'idle', word: 'Empty', count: 0, of: 0 };
  let worst = panes[0];
  for (const pane of panes) {
    if (SEVERITY[paneTone(pane)] > SEVERITY[paneTone(worst)]) worst = pane;
  }
  const tone = paneTone(worst);
  const word = statusLabel(worst);
  const count = panes.filter((pane) => statusLabel(pane) === word).length;
  return { tone, word, count, of: panes.length };
}

/** The pane carries a connected session that takes input. */
export function isInputReady(pane: Pick<Pane, 'status' | 'host' | 'local' | 'dead'>): boolean {
  return hasSession(pane) && pane.status.state === 'ready' && !pane.dead;
}

/** Every pane with a session in the tab is a local shell (and there is one). */
export function isLocalTab(tab: Pick<Tab, 'panes'>): boolean {
  const withSession = tab.panes.filter((pane) => hasSession(pane));
  return withSession.length > 0 && withSession.every((pane) => isLocalPane(pane));
}

export const ENCODING_LABEL = 'UTF-8';

/**
 * The left half of the pane footer: `Ready · UTF-8` while the pane takes
 * input, the reason it does not otherwise. Sentence case: it is a status, not
 * a label.
 */
export function inputLine(
  pane: Pick<
    Pane,
    | 'status'
    | 'host'
    | 'local'
    | 'dead'
    | 'restored'
    | 'awaitingReconnect'
    | 'errorMessage'
    | 'exitCode'
  >,
): string {
  if (!hasSession(pane)) return 'No session';
  if (isLocalPane(pane)) return localInputLine(pane);
  if (isInputReady(pane)) return `Ready · ${ENCODING_LABEL}`;
  const reason = paneReason(pane);
  const status = pane.status;
  switch (status.state) {
    case 'connecting':
      return 'Connecting · input off';
    case 'authenticating':
      return 'Authenticating · input off';
    case 'reconnecting':
      return `Reconnecting · attempt ${status.attempt}`;
    case 'failed':
      return reason ? `Failed · ${reason}` : 'Failed · input off';
    case 'closed':
      if (pane.awaitingReconnect) return 'Connection lost · retrying';
      if (pane.restored) return 'Not connected · input off';
      return reason ? `Disconnected · ${reason}` : 'Disconnected · input off';
    case 'ready':
      return 'Disconnected · input off';
  }
}

/** The footer of a local shell: `Running · UTF-8`, `Exited (code 0) · input off`. */
function localInputLine(
  pane: Pick<Pane, 'status' | 'host' | 'local' | 'dead' | 'exitCode' | 'errorMessage'>,
): string {
  if (isInputReady(pane)) return `Running · ${ENCODING_LABEL}`;
  switch (pane.status.state) {
    case 'failed':
      return `Failed · ${pane.status.message.trim() || 'the shell could not start'}`;
    case 'closed':
      return `${exitedWords(pane)} · input off`;
    default:
      return 'Starting · input off';
  }
}

/**
 * Whether Reconnect applies to a pane, and why not when it does not: it is
 * for a session that is over (closed, failed or dead), not one that is
 * connected or still connecting. A local shell has nothing to reconnect to:
 * for it the same button starts a new shell in the pane (`reconnectLabel`).
 */
export function reconnectState(pane: Pick<Pane, 'status' | 'host' | 'local' | 'dead'> | null): {
  can: boolean;
  reason: string;
} {
  if (!pane || !hasSession(pane)) {
    return { can: false, reason: 'There is no session to reconnect' };
  }
  const state = pane.status.state;
  if (isLocalPane(pane)) {
    return pane.dead || state === 'failed' || state === 'closed'
      ? { can: true, reason: 'Start a new shell in this pane' }
      : { can: false, reason: 'The shell is running' };
  }
  if (pane.dead || state === 'failed' || state === 'closed') {
    return { can: true, reason: 'Connect this session again' };
  }
  return {
    can: false,
    reason: state === 'ready' ? 'The session is connected' : 'The session is still connecting',
  };
}

/** The name of the action that brings a pane back: a new shell, or the connection. */
export function reconnectLabel(pane: Pick<Pane, 'local'> | null): string {
  return pane?.local === true ? 'Restart' : 'Reconnect';
}

/** `132 × 32`, or an empty string until the grid is measured. */
export function sizeLabel(cols: number, rows: number): string {
  return cols > 0 && rows > 0 ? `${cols} × ${rows}` : '';
}

/**
 * The shell segment of the pane header: the shell's own title when it set one,
 * else the program of a local shell (`zsh`).
 */
export function shellLabel(pane: Pick<Pane, 'terminalTitle' | 'shell'>): string {
  return pane.terminalTitle ?? pane.shell ?? 'shell';
}

/** `ops@192.0.2.10:22` (an IPv6 address is bracketed so the port is clear). */
export function sshTarget(host: Pick<Host, 'username' | 'address' | 'port'>): string {
  const address = host.address.includes(':') ? `[${host.address}]` : host.address;
  return `${host.username}@${address}:${host.port}`;
}

/** The command that reaches the host from a shell: for the clipboard. */
export function sshCommand(host: Pick<Host, 'username' | 'address' | 'port'>): string {
  const port = host.port === 22 ? '' : ` -p ${host.port}`;
  return `ssh${port} ${host.username}@${host.address}`;
}

/** `just now`, `12 min ago`, `3 h ago`, `2 d ago`. */
export function relativeAge(since: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}
