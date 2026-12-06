import { describe, expect, it } from 'vitest';
import { newHost } from '../host-form.svelte';
import type { Tab } from '../stores/sessions.svelte';
import type { Group, Host, Tag } from '../types';
import {
  ALL_HOSTS,
  chipSpecs,
  hostTarget,
  liveHosts,
  liveTabCount,
  matchesChip,
  recentEntries,
  sameChip,
  sectionsOf,
  sinceText,
} from './hosts-view';

function host(name: string, over: Partial<Host> = {}): Host {
  return {
    ...newHost(),
    id: `id-${name}`,
    name,
    address: `${name}.test`,
    username: 'ops',
    ...over,
  };
}

const group = (id: string, name: string, parent: string | null = null): Group => ({
  id,
  name,
  parent_id: parent,
  sort_order: 0,
  created_at: '',
  updated_at: '',
  deleted: false,
});
const tag = (id: string, name: string): Tag => ({
  id,
  name,
  color: null,
  created_at: '',
  updated_at: '',
  deleted: false,
});

describe('the Hosts page view', () => {
  it('writes the line under a host as user@address:port, always with the port', () => {
    expect(hostTarget(host('web', { port: 22 }))).toBe('ops@web.test:22');
    expect(hostTarget(host('web', { port: 2222 }))).toBe('ops@web.test:2222');
  });

  it('offers a chip for every folder and used tag, and "No folder" only next to folders', () => {
    const hosts = [host('a', { group_id: 'g1', tags: ['t1'] }), host('b')];
    const folders = [{ id: 'g1', label: 'Production' }];
    const specs = chipSpecs(folders, [tag('t1', 'db'), tag('t2', 'unused')], hosts);
    expect(specs.map((spec) => spec.label)).toEqual(['Production', 'No folder', 'db']);
    expect(chipSpecs([], [], hosts)).toEqual([]);
    // Without a host outside any folder there is nothing to list under "No folder".
    expect(
      chipSpecs(folders, [], [host('a', { group_id: 'g1' })]).map((spec) => spec.label),
    ).toEqual(['Production']);
  });

  it('filters by favorite, folder (with its subfolders), no folder and tag', () => {
    const a = host('a', { favorite: true, group_id: 'g1', tags: ['t1'] });
    const b = host('b');
    const inFolder = (entry: Host, id: string) => entry.group_id === id;
    expect(matchesChip(a, ALL_HOSTS, inFolder)).toBe(true);
    expect(matchesChip(a, { kind: 'favorites' }, inFolder)).toBe(true);
    expect(matchesChip(b, { kind: 'favorites' }, inFolder)).toBe(false);
    expect(matchesChip(a, { kind: 'folder', id: 'g1' }, inFolder)).toBe(true);
    expect(matchesChip(b, { kind: 'folder', id: 'g1' }, inFolder)).toBe(false);
    expect(matchesChip(b, { kind: 'unfiled' }, inFolder)).toBe(true);
    expect(matchesChip(a, { kind: 'tag', id: 't1' }, inFolder)).toBe(true);
    expect(matchesChip(b, { kind: 'tag', id: 't1' }, inFolder)).toBe(false);
    expect(sameChip({ kind: 'tag', id: 'x' }, { kind: 'tag', id: 'x' })).toBe(true);
    expect(sameChip({ kind: 'tag', id: 'x' }, { kind: 'folder', id: 'x' })).toBe(false);
  });

  it('groups by folder path, favorites first inside, hosts without a folder last', () => {
    const groups = [group('g1', 'Production'), group('g2', 'Home lab')];
    const labels = new Map([
      ['g1', 'Production'],
      ['g2', 'Home lab'],
    ]);
    const rows = [
      host('zeta', { group_id: 'g1' }),
      host('alpha', { group_id: 'g1' }),
      host('mid', { group_id: 'g1', favorite: true }),
      host('pi', { group_id: 'g2' }),
      host('loose'),
      host('orphan', { group_id: 'deleted-folder' }),
    ];
    const sections = sectionsOf(rows, groups, labels);
    expect(sections.map((section) => section.label)).toEqual(['Home lab', 'Production', 'Unfiled']);
    expect(sections[1].hosts.map((entry) => entry.name)).toEqual(['mid', 'alpha', 'zeta']);
    // A host whose folder is gone is listed as unfiled, never dropped.
    expect(sections[2].hosts.map((entry) => entry.name).sort()).toEqual(['loose', 'orphan']);
    expect(sections[2].folder).toBe(false);
  });

  it('counts the live hosts and the tabs that hold a connected pane', () => {
    const ready = (h: Host, at: number) => ({
      host: h,
      status: { state: 'ready' as const },
      connectedAt: at,
    });
    const connecting = (h: Host) => ({ host: h, status: { state: 'connecting' as const } });
    const a = host('a');
    const b = host('b');
    const tabs = [
      { panes: [ready(a, 100), ready(a, 300)] },
      { panes: [connecting(b)] },
      { panes: [{ host: null, status: { state: 'ready' as const } }] },
    ] as unknown as Tab[];
    expect([...liveHosts(tabs)]).toEqual([[a.id, 300]]);
    expect(liveTabCount(tabs)).toBe(2);
  });

  it('puts live hosts first in Recent, then the latest, at most five', () => {
    const hostsList = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => host(name));
    const recentAt: Record<string, number> = {};
    hostsList.forEach((entry, index) => (recentAt[entry.id] = 1000 + index));
    const live = new Map([[hostsList[0].id, 5000]]);
    const entries = recentEntries(hostsList, recentAt, live);
    expect(entries).toHaveLength(5);
    expect(entries[0]).toMatchObject({ live: true, at: 5000 });
    expect(entries[0].host.name).toBe('a');
    expect(entries.slice(1).map((entry) => entry.host.name)).toEqual(['g', 'f', 'e', 'd']);
    expect(recentEntries(hostsList, {}, new Map())).toEqual([]);
  });

  it('says how long ago a host was used', () => {
    const now = new Date(2026, 11, 6, 15, 0, 0).getTime();
    expect(sinceText(now - 20_000, true, now)).toBe('Live · just now');
    expect(sinceText(now - 12 * 60_000, true, now)).toBe('Live · 12 min');
    expect(sinceText(now - 2 * 3_600_000, true, now)).toBe('Live · 2 h');
    expect(sinceText(now - 30_000, false, now)).toBe('Just now');
    expect(sinceText(now - 5 * 60_000, false, now)).toBe('5 min ago');
    expect(sinceText(now - 3 * 3_600_000, false, now)).toBe('3 h ago');
    expect(sinceText(new Date(2026, 11, 5, 9, 0).getTime(), false, now)).toBe('Yesterday');
    expect(sinceText(new Date(2026, 9, 18, 9, 0).getTime(), false, now)).toBe('18 Oct');
    expect(sinceText(null, false, now)).toBe('');
    expect(sinceText(null, true, now)).toBe('Live');
  });
});
