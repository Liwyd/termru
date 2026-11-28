/** How a port forward is written, and which of a host's fields need approval. */

import { isLoopbackBind } from './validation';
import type { ExecFields, Forward, ForwardKind, ForwardUpdate, Host } from './types';

/** `L`, `R`, `D`: the letters of `ssh -L`, `-R`, `-D`. */
export const KIND_LETTER: Record<ForwardKind, string> = {
  local: 'L',
  remote: 'R',
  dynamic: 'D',
};

export const KIND_LABEL: Record<ForwardKind, string> = {
  local: 'Local (-L)',
  remote: 'Remote (-R)',
  dynamic: 'Dynamic (-D)',
};

/** What a forward without a bind address listens on. */
export function defaultBind(kind: ForwardKind): string {
  return kind === 'remote' ? 'localhost' : '127.0.0.1';
}

/** `host:port`, with an IPv6 address in brackets. */
export function hostPort(host: string, port: number | string): string {
  const bare = host.startsWith('[') ? host : host.includes(':') ? `[${host}]` : host;
  return `${bare}:${port}`;
}

/** Where a forward listens, as `address:port`. */
export function bindText(forward: Pick<Forward, 'kind' | 'bind_address' | 'bind_port'>): string {
  const address = forward.bind_address?.trim() || defaultBind(forward.kind);
  return hostPort(address, forward.bind_port);
}

/**
 * One line for a forward: `L 127.0.0.1:8080 → db:5432`, or
 * `D 127.0.0.1:1080 · SOCKS` for a dynamic one (it has no target).
 */
export function forwardLine(forward: Forward): string {
  const head = `${KIND_LETTER[forward.kind]} ${bindText(forward)}`;
  if (forward.kind === 'dynamic') return `${head} · SOCKS`;
  const target = hostPort(forward.target_host ?? '?', forward.target_port ?? '?');
  return `${head} → ${target}`;
}

/**
 * The `ssh` option a forward stands for: `-L 127.0.0.1:8080:db:5432`,
 * `-R 9000:localhost:3000`, `-D 1080`. Null while the row is not complete.
 */
export function sshForwardFlag(row: {
  kind: ForwardKind;
  bindAddress: string;
  bindPortText: string;
  targetHost: string;
  targetPortText: string;
}): string | null {
  const port = row.bindPortText.trim();
  if (!/^\d+$/.test(port)) return null;
  const bind = row.bindAddress.trim();
  const listen = bind ? `${hostPort(bind, port)}` : port;
  if (row.kind === 'dynamic') return `-D ${listen}`;
  const host = row.targetHost.trim();
  const targetPort = row.targetPortText.trim();
  if (!host || !/^\d+$/.test(targetPort)) return null;
  return `-${row.kind === 'local' ? 'L' : 'R'} ${listen}:${hostPort(host, targetPort)}`;
}

/** The enabled forwards of a host whose listener is not loopback only. */
export function exposedForwards(forwards: readonly Forward[] | undefined): Forward[] {
  return (forwards ?? []).filter(
    (forward) => forward.enabled !== false && !isLoopbackBind(forward.bind_address),
  );
}

/** The fields of a host that need this device's approval (`Host::exec_fields`). */
export function execFieldsOf(host: Host): ExecFields {
  return {
    startup_command: host.startup_command ?? null,
    agent_forward: host.agent_forward === true,
    env: host.env ?? [],
    forwards: exposedForwards(host.forwards),
  };
}

/** The host asks for something that needs approval. */
export function hasExecFields(host: Host): boolean {
  const fields = execFieldsOf(host);
  return (
    fields.startup_command !== null ||
    fields.agent_forward ||
    fields.env.length > 0 ||
    fields.forwards.length > 0
  );
}

/** The state of one forward for the toolbar. */
export type ForwardState =
  | { state: 'listening'; address: string; port: number }
  | { state: 'failed'; reason: string }
  /** The session is not up yet, or the forward has not reported. */
  | { state: 'pending' }
  /** Not started: it is exposed and this device has not approved it. */
  | { state: 'blocked' };

export interface ForwardRow {
  /** Index in the host's list (the id the backend reports under). */
  id: number;
  forward: Forward;
  line: string;
  status: ForwardState;
}

/**
 * The enabled forwards of a host with what became of each. `updates` are what
 * the session reported, `execPending` says the session runs without the
 * approval-gated fields.
 */
export function forwardRows(
  host: Host | null,
  updates: readonly ForwardUpdate[] | undefined,
  execPending: boolean,
): ForwardRow[] {
  if (!host) return [];
  const byId = new Map((updates ?? []).map((update) => [update.id, update]));
  const rows: ForwardRow[] = [];
  (host.forwards ?? []).forEach((forward, id) => {
    if (forward.enabled === false) return;
    const update = byId.get(id);
    let status: ForwardState = { state: 'pending' };
    if (execPending && !isLoopbackBind(forward.bind_address)) status = { state: 'blocked' };
    else if (update?.state === 'listening') {
      status = { state: 'listening', address: update.address, port: update.port };
    } else if (update?.state === 'failed') status = { state: 'failed', reason: update.reason };
    rows.push({ id, forward, line: forwardLine(forward), status });
  });
  return rows;
}

/** What the forwards of a session amount to: the glyph, the colour and the words. */
export type ForwardsTone = 'bad' | 'warn' | 'ok' | 'wait';

export interface ForwardsSummary {
  tone: ForwardsTone;
  /** `4 forwards`, `1 of 4 forwards failed`, `1 forward needs approval`: the noun is always there. */
  label: string;
}

/** `1 forward`, `4 forwards`. */
export function forwardCount(count: number): string {
  return `${count} ${count === 1 ? 'forward' : 'forwards'}`;
}

/** The state of the whole set of forwards of a session (the toolbar chip, the inspector). */
export function forwardsSummary(rows: readonly ForwardRow[]): ForwardsSummary {
  const failed = rows.filter((row) => row.status.state === 'failed').length;
  const blocked = rows.filter((row) => row.status.state === 'blocked').length;
  const up = rows.filter((row) => row.status.state === 'listening').length;
  if (failed > 0) {
    return {
      tone: 'bad',
      label:
        failed === rows.length
          ? `${forwardCount(failed)} failed`
          : `${failed} of ${forwardCount(rows.length)} failed`,
    };
  }
  if (blocked > 0) {
    return {
      tone: 'warn',
      label: `${forwardCount(blocked)} ${blocked === 1 ? 'needs' : 'need'} approval`,
    };
  }
  return {
    tone: up === rows.length ? 'ok' : 'wait',
    label: forwardCount(rows.length),
  };
}

/**
 * What one forward says in a list (the inspector of the Hosts page): the same
 * words as the session's toolbar menu, from the same rows. `running` is whether
 * a session of the host is up or coming up; without one nothing is listening and
 * nothing is starting, and the word says so.
 */
export interface ForwardWord {
  text: string;
  tone: 'live' | 'err' | 'warn' | 'idle';
  /** Why, for a failure or a forward that was left out; empty otherwise. */
  why: string;
}

export function forwardWord(row: ForwardRow, running: boolean): ForwardWord {
  if (!running) return { text: 'Not running', tone: 'idle', why: '' };
  switch (row.status.state) {
    case 'listening':
      return { text: 'Listening', tone: 'live', why: '' };
    case 'failed':
      return { text: 'Failed', tone: 'err', why: row.status.reason };
    case 'blocked':
      return {
        text: 'Not approved',
        tone: 'warn',
        why: 'Left out until you approve the synced settings.',
      };
    default:
      return { text: 'Starting…', tone: 'idle', why: '' };
  }
}
