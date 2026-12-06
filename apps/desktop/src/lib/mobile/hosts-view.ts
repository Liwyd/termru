import { folderPath } from '../folders';
import { formatLastSession } from '../last-session';
import type { Pane, Tab } from '../stores/sessions.svelte';
import type { Group, Host, Tag } from '../types';

/** What the filter chips of the Hosts page can select. */
export type HostChip =
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'unfiled' }
  | { kind: 'folder'; id: string }
  | { kind: 'tag'; id: string };

export const ALL_HOSTS: HostChip = { kind: 'all' };

/** One folder of the list: its hosts, in the order they are shown. */
export interface HostSection {
  /** The folder id, or `unfiled`. */
  id: string;
  label: string;
  folder: boolean;
  hosts: Host[];
}

export interface ChipSpec {
  key: string;
  label: string;
  chip: HostChip;
}

/** `user@address:port`, the line under a host's name. */
export function hostTarget(host: Pick<Host, 'username' | 'address' | 'port'>): string {
  return `${host.username}@${host.address}:${host.port}`;
}

export function sameChip(a: HostChip, b: HostChip): boolean {
  if (a.kind !== b.kind) return false;
  return 'id' in a && 'id' in b ? a.id === b.id : true;
}

/**
 * The chips after All and Favorites: every folder (by its path), a chip for
 * the hosts without a folder when there are folders, and every tag in use.
 */
export function chipSpecs(
  folders: { id: string; label: string }[],
  tags: Tag[],
  hosts: Host[],
): ChipSpec[] {
  const specs: ChipSpec[] = folders.map((folder) => ({
    key: `folder:${folder.id}`,
    label: folder.label,
    chip: { kind: 'folder', id: folder.id },
  }));
  if (folders.length > 0 && hosts.some((host) => !host.group_id)) {
    specs.push({ key: 'unfiled', label: 'No folder', chip: { kind: 'unfiled' } });
  }
  const used = new Set(hosts.flatMap((host) => host.tags));
  for (const tag of tags) {
    if (used.has(tag.id)) {
      specs.push({ key: `tag:${tag.id}`, label: tag.name, chip: { kind: 'tag', id: tag.id } });
    }
  }
  return specs;
}

/** Whether a host passes the selected chip. */
export function matchesChip(
  host: Host,
  chip: HostChip,
  inFolder: (host: Host, folderId: string) => boolean,
): boolean {
  switch (chip.kind) {
    case 'favorites':
      return host.favorite;
    case 'unfiled':
      return !host.group_id;
    case 'folder':
      return inFolder(host, chip.id);
    case 'tag':
      return host.tags.includes(chip.id);
    default:
      return true;
  }
}

/**
 * The list under the chips: one section per folder (the folder's path, A to Z),
 * the hosts without a folder last. Inside a section the favorites come first,
 * then by name.
 */
export function sectionsOf(rows: Host[], groups: Group[], folderLabels: Map<string, string>) {
  const byFolder = new Map<string, Host[]>();
  const unfiled: Host[] = [];
  const known = new Set(groups.map((group) => group.id));
  for (const host of rows) {
    if (host.group_id && known.has(host.group_id)) {
      const list = byFolder.get(host.group_id);
      if (list) list.push(host);
      else byFolder.set(host.group_id, [host]);
    } else {
      unfiled.push(host);
    }
  }
  const order = (a: Host, b: Host): number =>
    a.favorite === b.favorite
      ? a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0
      : a.favorite
        ? -1
        : 1;
  const sections: HostSection[] = [...byFolder.entries()]
    .map(([id, hosts]) => ({
      id,
      label: folderLabels.get(id) ?? folderPath(groups, id),
      folder: true,
      hosts: hosts.sort(order),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (unfiled.length > 0) {
    sections.push({ id: 'unfiled', label: 'Unfiled', folder: false, hosts: unfiled.sort(order) });
  }
  return sections;
}

/** When each host last had a live session: its panes that are connected right now. */
export function liveHosts(tabs: Tab[]): Map<string, number> {
  const live = new Map<string, number>();
  for (const pane of tabs.flatMap((tab) => tab.panes)) {
    const id = pane.host?.id;
    if (!id || pane.status.state !== 'ready') continue;
    live.set(id, Math.max(live.get(id) ?? 0, pane.connectedAt ?? 0));
  }
  return live;
}

/** Tabs that hold at least one connected pane: the badge of the Sessions item. */
export function liveTabCount(tabs: Tab[]): number {
  return tabs.filter((tab) => tab.panes.some((pane: Pane) => pane.status.state === 'ready')).length;
}

export interface RecentEntry {
  host: Host;
  live: boolean;
  /** Live: since when. Otherwise the last connection. */
  at: number | null;
}

/** How many hosts the Recent strip shows. */
export const RECENT_LIMIT = 5;

/**
 * The Recent strip: the hosts connected right now, then those connected
 * lately (the last-used time the backend keeps), newest first.
 */
export function recentEntries(
  hostsList: Host[],
  recentAt: Record<string, number>,
  live: Map<string, number>,
  limit = RECENT_LIMIT,
): RecentEntry[] {
  const entries: RecentEntry[] = [];
  for (const host of hostsList) {
    const liveAt = live.get(host.id);
    const last = recentAt[host.id];
    if (liveAt === undefined && last === undefined) continue;
    entries.push({
      host,
      live: liveAt !== undefined,
      at: liveAt !== undefined ? liveAt || (last ?? null) : (last ?? null),
    });
  }
  return entries
    .sort((a, b) => Number(b.live) - Number(a.live) || (b.at ?? 0) - (a.at ?? 0))
    .slice(0, limit);
}

/** `just now`, `12 min`, `2 h ago`, `Yesterday`, `18 Oct`: the line of a Recent card. */
export function sinceText(at: number | null, live: boolean, now = Date.now()): string {
  if (at === null || at <= 0) return live ? 'Live' : '';
  const minutes = Math.floor((now - at) / 60_000);
  if (live) {
    if (minutes < 1) return 'Live · just now';
    if (minutes < 60) return `Live · ${minutes} min`;
    return `Live · ${Math.floor(minutes / 60)} h`;
  }
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 12) return `${Math.floor(minutes / 60)} h ago`;
  const text = formatLastSession(at, new Date(now));
  return text.startsWith('Today') ? 'Today' : text;
}
