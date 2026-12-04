import { describe, expect, it, vi } from 'vitest';
import { SessionStore, type Tab, type Pane } from './sessions.svelte';
import { collectPanes } from '../pane-tree';
import { api } from '../ipc';
import { notices } from '../notify.svelte';
import type { Host, WorkspaceDoc } from '../types';

vi.mock('../ipc', () => ({
  api: {
    layoutSave: vi.fn(async () => undefined),
    layoutLoad: vi.fn(async (): Promise<WorkspaceDoc | null> => null),
    sessionClose: vi.fn(async () => undefined),
  },
}));

function host(id: string, name: string): Host {
  const now = new Date().toISOString();
  return {
    id,
    name,
    address: `${name}.test`,
    port: 22,
    username: 'deploy',
    auth: { type: 'password' },
    group_id: null,
    tags: [],
    favorite: false,
    description: null,
    term: 'xterm-256color',
    keepalive_seconds: 0,
    sort_order: 0,
    created_at: now,
    updated_at: now,
    deleted: false,
  };
}

function openLocal(store: SessionStore): Tab {
  store.openLocal();
  return store.active!;
}

function splitLocal(store: SessionStore, direction: 'columns' | 'rows'): Pane {
  return store.paneById(store.splitActive(direction)!.id)!;
}

describe('layout persistence', () => {
  it('builds a layout document from the open tabs', () => {
    const store = new SessionStore();
    store.open(host('h1', 'web-1'), {});
    store.open(host('h2', 'db-1'), {});

    const doc = store.toLayoutDoc();
    expect(doc.version).toBe(1);
    expect(doc.windows).toHaveLength(1);
    expect(doc.active_window).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
    expect(doc.windows[0].id).toBe(doc.active_window);
    expect(doc.windows[0].tabs).toHaveLength(2);
    expect(doc.windows[0].tabs[0].root.leaf?.host_id).toBe('h1');
    expect(doc.windows[0].tabs[1].root.leaf?.host_id).toBe('h2');
    expect(doc.windows[0].active_tab).toBe(store.activeId);
  });

  it('reorders tabs', () => {
    const store = new SessionStore();
    const a = store.open(host('h1', 'a'), {});
    const b = store.open(host('h2', 'b'), {});
    const c = store.open(host('h3', 'c'), {});
    store.reorder(0, 2);
    expect(store.tabs.map((tab) => tab.id)).toEqual([b.id, c.id, a.id]);
    // Out-of-range moves are ignored.
    store.reorder(0, 99);
    expect(store.tabs.map((tab) => tab.id)).toEqual([b.id, c.id, a.id]);
  });

  it('saves and restores a docked local subtree and the focused tab and pane', async () => {
    const store = new SessionStore();
    const destination = openLocal(store);
    const dockedInto = store.activePaneOf(destination)!;
    const retainedTab = openLocal(store);
    const source = openLocal(store);
    const second = splitLocal(store, 'rows');
    if (source.root.kind !== 'split') throw new Error('source was not split');
    store.resizeSplit(source, source.root.id, 0.68);
    const before = source.root;

    expect(store.dock({ tabId: source.id }, dockedInto.id, 'left')).toBe(true);
    expect(store.tabs.map((tab) => tab.id)).toEqual([destination.id, retainedTab.id]);
    expect(destination.root.kind === 'split' && destination.root.first).toBe(before);
    expect(destination.panes.find((pane) => pane.id === second.id)).toBe(second);
    expect(destination.activePaneId).toBe(second.id);
    store.setActive(retainedTab.id);

    const doc = JSON.parse(JSON.stringify(store.toLayoutDoc())) as WorkspaceDoc;
    vi.mocked(api.layoutLoad).mockResolvedValueOnce(doc);
    const restored = new SessionStore();
    await restored.restoreLayout();
    expect(restored.activeId).toBe(retainedTab.id);
    expect(restored.tabs[0].activePaneId).toBe(second.id);
    expect(restored.tabs[0].panes.every((pane) => pane.local)).toBe(true);
    expect(restored.toLayoutDoc()).toEqual(doc);
  });

  it.each([
    ['left', 'columns', true],
    ['right', 'columns', false],
    ['top', 'rows', true],
    ['bottom', 'rows', false],
  ] as const)('moves a pane to the %s edge in its own tab', (edge, direction, before) => {
    const store = new SessionStore();
    const tab = openLocal(store);
    const target = store.activePaneOf(tab)!;
    const moved = splitLocal(store, 'columns');
    moved.sessionId = 'live';
    const generation = moved.generation;

    expect(store.dock({ tabId: tab.id, paneId: moved.id }, target.id, edge)).toBe(true);
    expect(tab.root.kind === 'split' && tab.root.direction).toBe(direction);
    expect(collectPanes(tab.root)).toEqual(before ? [moved.id, target.id] : [target.id, moved.id]);
    expect(store.activePaneOf(tab)).toBe(moved);
    expect(moved).toMatchObject({ sessionId: 'live', generation });
  });

  it('rejects stale or unavailable targets and collapses the source after a cross-tab move', () => {
    const store = new SessionStore();
    const destination = openLocal(store);
    const target = store.activePaneOf(destination)!;
    const source = openLocal(store);
    const remaining = store.activePaneOf(source)!;
    const moved = splitLocal(store, 'rows');
    const payload = { tabId: source.id, paneId: moved.id };
    expect(store.dock(payload, moved.id, 'left')).toBe(false);
    expect(store.dock({ tabId: source.id }, remaining.id, 'left')).toBe(false);
    store.toggleZoom(moved);
    expect(store.dock(payload, target.id, 'left')).toBe(false);
    store.toggleZoom(moved);

    expect(store.dock(payload, target.id, 'left')).toBe(true);
    expect(source.root).toEqual({ kind: 'leaf', pane: remaining.id });
    expect(source.activePaneId).toBe(remaining.id);
    expect(store.paneById(moved.id)).toBe(moved);
    expect(store.dock(payload, target.id, 'right')).toBe(false);
  });

  it('allows the persisted depth boundary and rejects a deeper docking operation', () => {
    const store = new SessionStore();
    const destination = openLocal(store);
    let target = store.activePaneOf(destination)!;
    for (let depth = 1; depth <= 7; depth += 1) target = splitLocal(store, 'rows');
    const source = openLocal(store);
    const moved = store.activePaneOf(source)!;
    expect(store.dock({ tabId: source.id }, target.id, 'top')).toBe(true);
    notices.reset();
    expect(store.splitActive('columns')).toBeNull();
    expect(notices.visible.some((notice) => notice.key === 'session.split-depth')).toBe(true);
    notices.reset();

    const extra = openLocal(store);
    expect(store.dock({ tabId: extra.id }, moved.id, 'top')).toBe(false);
    expect(store.tabs.map((tab) => tab.id)).toEqual([destination.id, extra.id]);
  });

  it('enforces the combined pane limit while allowing same-tab moves at capacity', () => {
    const store = new SessionStore();
    const destination = openLocal(store);
    for (let level = 0; level < 4; level += 1) {
      for (const pane of [...destination.panes]) {
        store.focusPane(pane);
        splitLocal(store, 'columns');
      }
    }
    expect(destination.panes).toHaveLength(16);
    const [target, moved] = destination.panes;
    const source = openLocal(store);
    expect(store.dock({ tabId: source.id }, target.id, 'top')).toBe(false);
    expect(store.dock({ tabId: destination.id, paneId: moved.id }, target.id, 'top')).toBe(true);
    expect(destination.panes).toHaveLength(16);
  });

  it('blocks docking from or into a tab with a close still in flight', async () => {
    const store = new SessionStore();
    const source = openLocal(store);
    const pane = store.activePaneOf(source)!;
    pane.sessionId = 'closing';
    const destination = openLocal(store);
    const target = store.activePaneOf(destination)!;
    let closed!: () => void;
    vi.mocked(api.sessionClose).mockReturnValueOnce(
      new Promise((resolve) => {
        closed = resolve;
      }),
    );
    const closing = store.close(source);
    expect(store.dock({ tabId: source.id }, target.id, 'bottom')).toBe(false);
    expect(store.dock({ tabId: destination.id }, pane.id, 'bottom')).toBe(false);
    closed();
    await closing;
    expect(store.tabs).toEqual([destination]);
  });

  it('shows one layout save notice across repeated errors and retains the tabs', async () => {
    notices.reset();
    const store = new SessionStore();
    const tab = openLocal(store);
    vi.mocked(api.layoutSave)
      .mockRejectedValueOnce(new Error('First failure'))
      .mockRejectedValueOnce(new Error('Second failure'));
    await store.saveLayout();
    await store.saveLayout();
    const failures = notices.visible.filter((notice) => notice.key === 'layout.save-failed');
    expect(failures).toHaveLength(1);
    expect(failures[0].description).toBe('Second failure');
    expect(store.active).toBe(tab);
    notices.reset();
  });
});
