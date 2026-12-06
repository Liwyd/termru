import { describe, expect, it } from 'vitest';
import { defaultPrefs } from '../stores/prefs.svelte';
import type { SyncStatus } from '../types';
import {
  accountInitials,
  agoText,
  deviceKind,
  lastSeenText,
  serverHost,
  settingsSummaries,
  syncLine,
} from './settings-view';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const minutes = (count: number): number => NOW - count * 60_000;

function status(over: Partial<SyncStatus> = {}): SyncStatus {
  return {
    settings: {
      server_url: 'https://sync.example.com',
      email: 'mira.k@example.com',
      device_name: 'Pixel 9',
      device_id: 'd1',
    },
    signed_in: true,
    pending: 0,
    conflicts: 0,
    cursor: 1,
    last_sync_at: new Date(minutes(2)).toISOString(),
    last_error: null,
    ...over,
  };
}

const idle = { busy: false, online: true, conflicts: 0 };

describe('how long ago', () => {
  it('speaks in the largest unit that fits', () => {
    expect(agoText(NOW - 5_000, NOW)).toBe('just now');
    expect(agoText(minutes(2), NOW)).toBe('2 min ago');
    expect(agoText(minutes(180), NOW)).toBe('3 h ago');
    expect(agoText(NOW - 4 * 86_400_000, NOW)).toBe('4 d ago');
    expect(agoText(Date.parse('2026-11-20T10:00:00Z'), NOW)).toBe('Nov 20');
    expect(agoText(Date.parse('2025-03-02T10:00:00Z'), NOW)).toBe('Mar 2 2025');
    expect(agoText(null, NOW)).toBe('never');
  });

  it('calls a device seen a moment ago active', () => {
    expect(lastSeenText(new Date(minutes(1)).toISOString(), NOW)).toBe('Active now');
    expect(lastSeenText(new Date(minutes(180)).toISOString(), NOW)).toBe('Last seen 3 h ago');
    expect(lastSeenText(null, NOW)).toBe('Never seen');
  });
});

describe('the one line about the sync', () => {
  it('says it is off when nobody is signed in', () => {
    expect(syncLine(null, idle, NOW)).toMatchObject({ tone: 'off', row: 'Not signed in' });
    expect(syncLine(status({ signed_in: false }), idle, NOW).tone).toBe('off');
  });

  it('says synced with the time', () => {
    expect(syncLine(status(), idle, NOW)).toEqual({
      tone: 'ok',
      label: 'All synced',
      row: 'Synced 2 min ago',
    });
  });

  it('puts what needs a person before what is only waiting', () => {
    expect(syncLine(status(), { ...idle, busy: true }, NOW).tone).toBe('working');
    expect(syncLine(status(), { ...idle, online: false }, NOW)).toMatchObject({
      tone: 'offline',
      row: 'Offline · last sync 2 min ago',
    });
    expect(syncLine(status({ last_error: 'refused' }), idle, NOW).tone).toBe('failed');
    expect(syncLine(status(), { ...idle, conflicts: 2 }, NOW)).toMatchObject({
      tone: 'attention',
      row: '2 conflicts to decide',
    });
    expect(syncLine(status({ pending: 1 }), idle, NOW)).toMatchObject({
      tone: 'working',
      row: '1 change waiting',
    });
  });
});

describe('the account and its devices', () => {
  it('makes two letters of the address', () => {
    expect(accountInitials('mira.k@example.com')).toBe('MI');
    expect(accountInitials('x@example.com')).toBe('X');
    expect(accountInitials('@example.com')).toBe('?');
  });

  it('shows the host of the server', () => {
    expect(serverHost('https://sync.example.com/api')).toBe('sync.example.com');
    expect(serverHost('not a url')).toBe('not a url');
  });

  it('guesses the icon of a device from its name', () => {
    expect(deviceKind('Pixel 9')).toBe('phone');
    expect(deviceKind('Pixel Tablet')).toBe('tablet');
    expect(deviceKind('Fedora desktop')).toBe('monitor');
  });
});

describe('the lines under the Settings rows', () => {
  it('describes the preferences and the library', () => {
    const prefs = defaultPrefs();
    expect(settingsSummaries(prefs, { folders: 2, hosts: 1 })).toEqual({
      library: '2 folders · 1 host',
      appearance: 'Obsidian · Dark',
      terminal: 'Geist Mono 13 · 10,000 lines',
      keyboard: 'Extra keys · Paste confirmation on',
      motion: 'Follows the system',
    });
    prefs.focus_visibility = true;
    prefs.reduced_motion = 'on';
    expect(settingsSummaries(prefs, { folders: 0, hosts: 0 }).motion).toBe(
      'Reduced motion · Strong focus',
    );
  });
});
