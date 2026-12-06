import type { SyncStatus } from '../types';
import { fontLabel, grouped } from '../prefs-rules';
import type { Preferences } from '../types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `just now`, `2 min ago`, `3 h ago`, `4 d ago`, then the date (`Nov 29`). */
export function agoText(at: number | null, now = Date.now()): string {
  if (at === null || Number.isNaN(at)) return 'never';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d ago`;
  const date = new Date(at);
  const stamp = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? stamp
    : `${stamp} ${date.getFullYear()}`;
}

export type SyncTone = 'off' | 'ok' | 'working' | 'attention' | 'failed' | 'offline';

export interface SyncLine {
  tone: SyncTone;
  /** The big word of the hero ("All synced") and the line of the settings row. */
  label: string;
  /** The settings row's line ("Synced 2 min ago"). */
  row: string;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** The one honest line about the sync: what is true, in words. */
export function syncLine(
  status: SyncStatus | null,
  state: { busy: boolean; online: boolean; conflicts: number },
  now = Date.now(),
): SyncLine {
  if (!status?.signed_in) return { tone: 'off', label: 'Sync is off', row: 'Not signed in' };
  const last = status.last_sync_at ? Date.parse(status.last_sync_at) : null;
  if (state.busy) return { tone: 'working', label: 'Syncing…', row: 'Syncing…' };
  if (!state.online) {
    return { tone: 'offline', label: 'Offline', row: `Offline · last sync ${agoText(last, now)}` };
  }
  if (status.last_error) {
    return { tone: 'failed', label: 'Sync failed', row: 'Last sync failed' };
  }
  if (state.conflicts > 0) {
    const text = plural(state.conflicts, 'conflict');
    return { tone: 'attention', label: `${text} to decide`, row: `${text} to decide` };
  }
  if (status.pending > 0) {
    const text = plural(status.pending, 'change');
    return { tone: 'working', label: `${text} waiting`, row: `${text} waiting` };
  }
  return { tone: 'ok', label: 'All synced', row: `Synced ${agoText(last, now)}` };
}

/** The two letters of an account's avatar: from `mira.k@example.com` → `MI`. */
export function accountInitials(email: string): string {
  const local = email.split('@')[0] ?? '';
  const letters = local.replace(/[^\p{L}\p{N}]/gu, '');
  return (letters.slice(0, 2) || '?').toUpperCase();
}

/** The host name of a server address (`https://sync.example.com/x` → `sync.example.com`). */
export function serverHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export type DeviceKind = 'phone' | 'tablet' | 'monitor';

/** A guess from the name the device was given. */
export function deviceKind(name: string): DeviceKind {
  if (/tablet|ipad|\btab\b/i.test(name)) return 'tablet';
  if (/pixel|phone|android|galaxy|iphone|oneplus|xiaomi|redmi|motorola/i.test(name)) return 'phone';
  return 'monitor';
}

/** "Active now" for a device seen in the last five minutes, else "Last seen 3 h ago". */
export function lastSeenText(at: string | null, now = Date.now()): string {
  if (!at) return 'Never seen';
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return 'Never seen';
  if (now - ms < 5 * 60_000) return 'Active now';
  return `Last seen ${agoText(ms, now)}`;
}

/** The lines under the rows of the Settings list. */
export function settingsSummaries(
  prefs: Preferences,
  library: { folders: number; hosts: number },
): { library: string; appearance: string; terminal: string; keyboard: string; motion: string } {
  const theme = { system: 'System', light: 'Light', dark: 'Dark' }[prefs.theme];
  const motion = { system: 'Follows the system', on: 'Reduced motion', off: 'Full motion' }[
    prefs.reduced_motion
  ];
  return {
    library: `${plural(library.folders, 'folder')} · ${plural(library.hosts, 'host')}`,
    appearance: `Obsidian · ${theme}`,
    terminal: `${fontLabel(prefs.terminal.font_family)} ${prefs.terminal.font_size} · ${grouped(prefs.terminal.scrollback)} lines`,
    keyboard: `Extra keys · Paste confirmation ${prefs.terminal.confirm_multiline_paste ? 'on' : 'off'}`,
    motion: prefs.focus_visibility ? `${motion} · Strong focus` : motion,
  };
}
