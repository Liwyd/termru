/**
 * What a sync conflict looks like to a person: the record's name, its kind,
 * and the fields that differ between this device's copy and the server's.
 * Shared by the desktop Sync page and the Android one.
 */
import type { ConflictView } from './types';

export const KINDS: Record<string, string> = {
  host: 'Host',
  group: 'Folder',
  identity: 'Identity',
  tag: 'Tag',
  preferences: 'Preferences',
};

/** Fields that always differ between two revisions of a record. */
const BOOKKEEPING = new Set(['updated_at', 'created_at', 'server_rev', 'dirty', 'id']);

export function recordName(conflict: ConflictView): string {
  for (const copy of [conflict.local, conflict.remote]) {
    if (copy && typeof copy === 'object' && 'name' in copy) {
      const name = (copy as { name?: unknown }).name;
      if (typeof name === 'string' && name.length > 0) return name;
    }
  }
  return conflict.kind === 'preferences' ? 'Preferences' : conflict.record_id;
}

function show(value: unknown): string {
  if (value === undefined) return '—';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 64 ? `${text.slice(0, 63)}…` : text;
}

export interface Difference {
  field: string;
  local: string;
  server: string;
}

/** The fields whose values differ; empty when one side was deleted. */
export function differences(conflict: ConflictView): Difference[] {
  const local = conflict.local as Record<string, unknown> | null;
  const remote = conflict.remote as Record<string, unknown> | null;
  if (!local || !remote || typeof local !== 'object' || typeof remote !== 'object') return [];
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const out: Difference[] = [];
  for (const key of keys) {
    if (BOOKKEEPING.has(key)) continue;
    if (JSON.stringify(local[key]) === JSON.stringify(remote[key])) continue;
    out.push({ field: key, local: show(local[key]), server: show(remote[key]) });
  }
  return out;
}

export const MAX_DIFFERENCES = 4;
