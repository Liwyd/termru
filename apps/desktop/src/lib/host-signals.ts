/**
 * The signals a row of the Hosts list carries, so a problem is seen without
 * selecting the row (no badge, no icon, no new column):
 *
 * - the route, in the mono address line: `ops@db:22 · via bastion`;
 * - what became of the host's sessions, in the Last session column: `Live · 2`
 *   in green, or a word in amber or red when a session is reconnecting, has
 *   dropped or failed (a green "Live" never covers a lost connection);
 * - under it, one quiet line for what else needs a look: a forward that failed
 *   in the live session, or synced settings this device has not approved.
 *
 * Pure functions of the stores' data: the wording is in one place, and testable
 * without a DOM.
 */

import { forwardRows } from './forwards';
import { tabHealth, type TabHealth } from './terminal/session-view';
import type { Approval } from './stores/exec-approval.svelte';
import type { Pane } from './stores/sessions.svelte';
import type { Host } from './types';

/** What the sessions of one host amount to, for its row. */
export interface HostSessionSignal {
  /** The worst pane of the host, as a tab would say it. */
  health: TabHealth;
  /** Panes of the host that are connected. */
  live: number;
  /** Forwards that failed in a connected session of the host. */
  failedForwards: number;
  /** A connected session of the host runs without the settings this device has not approved. */
  execPending: boolean;
}

/**
 * `via bastion` for a host reached through jump hosts (`via gateway +1` for
 * more than one hop), or null for a direct route. The first hop is the one named:
 * it is the machine this one connects to.
 */
export function viaLabel(host: Host, nameOf: (id: string) => string | undefined): string | null {
  const chain = host.jump_chain ?? [];
  if (chain.length === 0) return null;
  const first = nameOf(chain[0]) ?? 'missing host';
  return chain.length > 1 ? `via ${first} +${chain.length - 1}` : `via ${first}`;
}

/**
 * The sessions of every host that has an open pane, by host id. A host with no
 * pane, or whose panes were only restored from a saved layout (never connected
 * in this window), has no entry: its row says when it last connected.
 */
export function sessionSignals(panes: readonly Pane[]): Map<string, HostSessionSignal> {
  const byHost = new Map<string, Pane[]>();
  for (const pane of panes) {
    const id = pane.host?.id;
    if (!id) continue;
    byHost.set(id, [...(byHost.get(id) ?? []), pane]);
  }
  const out = new Map<string, HostSessionSignal>();
  for (const [id, group] of byHost) {
    const health = tabHealth({ panes: group });
    if (health.tone === 'idle') continue;
    const connected = group.filter((pane) => pane.status.state === 'ready' && !pane.dead);
    const failed = connected.reduce(
      (total, pane) =>
        total +
        forwardRows(pane.host, pane.forwards, pane.execPending === true).filter(
          (row) => row.status.state === 'failed',
        ).length,
      0,
    );
    out.set(id, {
      health,
      live: connected.length,
      failedForwards: failed,
      execPending: connected.some((pane) => pane.execPending === true),
    });
  }
  return out;
}

export type RowTone = 'live' | 'warn' | 'err';

export interface RowSession {
  tone: RowTone;
  /** `Live · 2`, `Disconnected`, `Reconnecting`, `Failed`. */
  text: string;
}

/**
 * The first line of the Last session column when a session of the host is open;
 * null when the row should say when the host last connected.
 */
export function rowSession(signal: HostSessionSignal | undefined): RowSession | null {
  if (!signal) return null;
  const { health, live } = signal;
  switch (health.tone) {
    case 'ready':
      return { tone: 'live', text: live > 1 ? `Live · ${live}` : 'Live' };
    case 'failed':
      return { tone: 'err', text: health.word };
    case 'closed':
    case 'busy':
      return { tone: 'warn', text: health.word };
    default:
      return null;
  }
}

export interface RowNote {
  tone: 'warn' | 'err';
  text: string;
}

/**
 * The quiet second line under the session: a failed forward (red) before synced
 * settings waiting for approval (amber). Nothing when there is nothing to say.
 */
export function rowNote(signal: HostSessionSignal | undefined, approval: Approval): RowNote | null {
  if (signal && signal.failedForwards > 0) {
    return {
      tone: 'err',
      text: `${signal.failedForwards} forward${signal.failedForwards === 1 ? '' : 's'} failed`,
    };
  }
  if (approval === 'pending' || signal?.execPending === true)
    return { tone: 'warn', text: 'Needs approval' };
  return null;
}
