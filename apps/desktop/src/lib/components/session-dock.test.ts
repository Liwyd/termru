// @vitest-environment jsdom
/**
 * Moving tabs and panes: the drag (the tab and the pane header are the
 * handles, one preview that glides between zones, the strip marker), the
 * Move menu and the Move… dialog, and the seam where a drag leaves the window.
 *
 * jsdom has no layout, so the tests give the elements their boxes and say
 * what is under the pointer.
 */

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SessionsPage from '../pages/SessionsPage.svelte';
import SessionDock from './SessionDock.svelte';
import { dockUi } from '../stores/dock-ui.svelte';
import { hosts } from '../stores/hosts.svelte';
import { defaultPrefs, prefs } from '../stores/prefs.svelte';
import { route } from '../stores/route.svelte';
import { sessions, type Pane, type Tab } from '../stores/sessions.svelte';
import { terminalUi } from '../stores/terminal-ui.svelte';
import { notices } from '../notify.svelte';
import { getTerminal, pruneTerminals } from '../terminal/registry';
import { click, newTarget, press, stubBrowserApis, type } from '../test-support/dom';
import { answers, callsOf, resetTauriMock } from '../test-support/tauri-core-mock';
import { resetXtermMock, terminals } from '../test-support/xterm-mock';
import type { Host, SessionStatus } from '../types';
import type { DockTransport } from '../window-docking';

const seam = vi.hoisted(() => ({
  transport: null as DockTransport | null,
  release: vi.fn(async () => {}),
  cancel: vi.fn(),
  begin: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@xterm/xterm', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-fit', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-webgl', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-search', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-web-links', () => import('../test-support/xterm-mock'));
vi.mock('../window-docking', async (original) => ({
  ...(await original<typeof import('../window-docking')>()),
  dockTransport: () => Promise.resolve(seam.transport),
}));
vi.mock('../outside-transfer', async (original) => ({
  ...(await original<typeof import('../outside-transfer')>()),
  beginOutsideTransfer: (source: unknown) => {
    seam.begin(source);
    return { release: seam.release, cancel: seam.cancel };
  },
}));

function host(name: string): Host {
  const now = new Date().toISOString();
  return {
    id: `host-${name}`,
    name,
    address: `${name}.test`,
    port: 22,
    username: 'deploy',
    auth: { type: 'agent' },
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

let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
let hit: Element | null = null;
const originalHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');

beforeEach(() => {
  resetTauriMock();
  answers.set('session_open', 's1');
  resetXtermMock();
  pruneTerminals(new Set());
  stubBrowserApis();
  sessions.tabs = [];
  sessions.activeId = null;
  sessions.layoutLoaded = true;
  sessions.closeRequest = null;
  hosts.hosts = [];
  hosts.loaded = true;
  notices.reset();
  route.route = 'sessions';
  terminalUi.menu = null;
  dockUi.reset();
  prefs.prefs = { ...defaultPrefs(), keybindings: {} };
  seam.transport = null;
  seam.release.mockClear();
  seam.cancel.mockClear();
  seam.begin.mockClear();
  hit = null;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit });
  target = newTarget();
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  target.remove();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  if (originalHit) Object.defineProperty(document, 'elementFromPoint', originalHit);
  else Reflect.deleteProperty(document, 'elementFromPoint');
});

function mountPage(): void {
  component = mount(SessionsPage, { target });
  flushSync();
}

function ready(pane: Pane, sessionId = 's1'): void {
  pane.sessionId = sessionId;
  sessions.applyStatus(pane, { state: 'ready' });
  flushSync();
}

function openTab(name = 'web-1', status: SessionStatus | null = { state: 'ready' }) {
  const tab = sessions.open(host(name), {});
  const stored = sessions.tabs.find((entry) => entry.id === tab.id) as Tab;
  const pane = sessions.activePaneOf(stored) as Pane;
  if (status?.state === 'ready') ready(pane, `s-${name}`);
  else if (status) sessions.applyStatus(pane, status);
  flushSync();
  return { tab: stored, pane };
}

const tabElement = (id: string) => target.querySelector<HTMLElement>(`[data-dock-tab="${id}"]`)!;
const paneElement = (id: string) => target.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!;
const paneHeader = (id: string) => paneElement(id).querySelector<HTMLElement>('header')!;
const page = () => target.querySelector<HTMLElement>('[data-sx-page]')!;
const strip = () => target.querySelector<HTMLElement>('[data-dock-strip]')!;
const preview = () => document.querySelector<HTMLElement>('.dock-preview');
const ghost = () => document.querySelector<HTMLElement>('.dock-ghost');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const menuItems = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
    (entry) => entry.querySelector('.text')?.textContent?.trim() ?? '',
  );
const menuItem = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (entry) => entry.querySelector('.text')?.textContent?.trim() === label,
  ) as HTMLElement;
const order = () => sessions.tabs.map((tab) => tab.id);

/** The preview as the page draws it: `translate3d(x, y, 0)` and a size. */
function previewBox(): { x: number; y: number; width: number; height: number } {
  const element = preview()!;
  const [x, y] = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(element.style.transform)!.slice(1);
  return {
    x: Number(x),
    y: Number(y),
    width: Number.parseFloat(element.style.width),
    height: Number.parseFloat(element.style.height),
  };
}

function pointer(
  element: EventTarget,
  kind: string,
  x = 0,
  y = 0,
  init: PointerEventInit = {},
): void {
  element.dispatchEvent(
    new PointerEvent(kind, {
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      ...init,
    }),
  );
  flushSync();
}

/** The tabs side by side, 90 px wide, 100 px apart, in a strip that starts at 10. */
function layoutStrip(): void {
  const tabs = Array.from(target.querySelectorAll<HTMLElement>('[data-dock-tab]'));
  tabs.forEach((tab, index) => {
    vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(10 + index * 100, 7, 90, 32),
    );
  });
  const list = tabs[0]?.parentElement;
  if (list)
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(10, 0, tabs.length * 100, 46),
    );
}

/** A pane 200 by 200 at (100, 100). */
function layoutPane(id: string): HTMLElement {
  const section = paneElement(id);
  vi.spyOn(section, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 200));
  return section;
}

/** Picks up what `handle` is and moves 30 px: the drag has begun. */
async function pickUp(handle: Element, x = 20, y = 20): Promise<void> {
  pointer(handle, 'pointerdown', x, y);
  pointer(window, 'pointermove', x + 30, y);
  await vi.waitFor(() => expect(ghost()).not.toBeNull());
}

/** Moves over a place (what is under the pointer) and waits for the preview to follow. */
async function moveOver(element: Element, x: number, y: number): Promise<void> {
  hit = element;
  pointer(window, 'pointermove', x, y);
  await vi.waitFor(() => expect(preview()?.classList.contains('shown') ?? false).toBe(true));
}

const gone = () => vi.waitFor(() => expect(preview()).toBeNull());
/** What the page tells a screen reader after a move. */
const said = () => document.querySelector('.sr-only[role="status"]')?.textContent;

/** The terminals that mount start a connection: the backend says ready again. */
async function reconnectAll(): Promise<void> {
  for (let round = 0; round < 6; round += 1) {
    await Promise.resolve();
    flushSync();
  }
  for (const tab of sessions.tabs)
    for (const pane of tab.panes) if (pane.sessionId) ready(pane, pane.sessionId);
}

describe('the handles of a drag', () => {
  it('are the tab and the pane header: there is no dock button', () => {
    openTab('one');
    openTab('two');
    sessions.splitActive('columns');
    mountPage();
    expect(target.querySelector('[data-tab-dock], [data-pane-dock]')).toBeNull();
    expect(target.querySelectorAll('[data-tab-drag]')).toHaveLength(2);
    // Every pane of every tab has its header.
    expect(target.querySelectorAll('[data-pane-drag]')).toHaveLength(3);
    expect(target.textContent).not.toContain('Dock');
  });

  it('picks the tab up by its body: a chip with its name and state, the tab dims', async () => {
    const { tab } = openTab('source');
    openTab('other');
    mountPage();
    const handle = tabElement(tab.id);
    pointer(handle, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 22, 21);
    // Not yet: the press has to move 5 px.
    expect(ghost()).toBeNull();
    expect(dockUi.dragging).toBeNull();

    pointer(window, 'pointermove', 40, 20);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    expect(ghost()!.textContent?.trim()).toBe('source');
    expect(ghost()!.querySelector('.dot.ready')).not.toBeNull();
    await vi.waitFor(() => expect(ghost()!.style.transform).toBe('translate3d(54px, 34px, 0)'));
    expect(dockUi.dragging).toEqual({ tabId: tab.id });
    expect(handle.classList.contains('lifted')).toBe(true);
    expect(document.documentElement.dataset.dockDrag).toBeDefined();

    pointer(window, 'pointerup', 40, 20);
    expect(handle.classList.contains('lifted')).toBe(false);
    expect(dockUi.dragging).toBeNull();
    expect(document.documentElement.dataset.dockDrag).toBeUndefined();
    await vi.waitFor(() => expect(ghost()).toBeNull());
  });

  it('picks a pane up by its header and leaves its buttons alone', async () => {
    const { tab, pane } = openTab('one');
    const second = sessions.splitActive('columns')!;
    mountPage();
    // The expand button of the header is a button, not a handle.
    const expand = paneHeader(pane.id).querySelector<HTMLElement>('[data-no-drag]')!;
    pointer(expand, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 80, 20);
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 80, 20);

    await pickUp(paneHeader(second.id));
    expect(dockUi.dragging).toEqual({ tabId: tab.id, paneId: second.id });
    expect(paneElement(second.id).classList.contains('lifted')).toBe(true);
    expect(paneElement(pane.id).classList.contains('lifted')).toBe(false);
    expect(ghost()!.textContent?.trim()).toBe(second.title);
    pointer(window, 'pointerup', 50, 20);
  });

  it('is never started by the close button or the name field', () => {
    const { tab } = openTab('one');
    openTab('two');
    mountPage();
    const close = tabElement(tab.id).querySelector<HTMLElement>('[data-no-drag]')!;
    pointer(close, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 80, 20);
    expect(ghost()).toBeNull();
    pointer(window, 'pointerup', 80, 20);

    tabElement(tab.id)
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    const field = tabElement(tab.id).querySelector<HTMLInputElement>('input.rename')!;
    pointer(field, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 80, 20);
    expect(ghost()).toBeNull();
  });

  it('still clicks to open a tab and double-clicks to rename it', () => {
    const { tab: first } = openTab('one');
    const { tab: second } = openTab('two');
    mountPage();
    expect(sessions.activeId).toBe(second.id);
    const label = tabElement(first.id).querySelector('button')!;
    // A press that moves 3 px is still a click.
    pointer(label, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 22, 22);
    pointer(window, 'pointerup', 22, 22);
    click(label);
    expect(sessions.activeId).toBe(first.id);
    expect(ghost()).toBeNull();

    label.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect(tabElement(first.id).querySelector('input.rename')).not.toBeNull();
  });

  it('swallows the click that ends a drag, but not a keyboard click', async () => {
    const { tab } = openTab('one');
    const { tab: other } = openTab('two');
    mountPage();
    sessions.setActive(other.id);
    const label = tabElement(tab.id).querySelector('button')!;
    await pickUp(label);
    pointer(window, 'pointerup', 50, 20);
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    flushSync();
    expect(sessions.activeId).toBe(other.id);
    // Enter and Space press the button with a click of detail 0.
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    flushSync();
    expect(sessions.activeId).toBe(tab.id);
  });

  it('can pick up the only tab of the only pane, with nowhere to drop it in the window', async () => {
    const { tab } = openTab('only');
    mountPage();
    const root = tab.root;
    await pickUp(tabElement(tab.id));
    hit = paneElement(tab.panes[0].id);
    layoutPane(tab.panes[0].id);
    pointer(window, 'pointermove', 150, 150);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(preview()).toBeNull();
    pointer(window, 'pointerup', 150, 150);
    expect(order()).toEqual([tab.id]);
    expect(tab.root).toBe(root);
    // The header of that pane is the same handle for the same tab.
    await pickUp(paneHeader(tab.panes[0].id));
    expect(dockUi.dragging).toEqual({ tabId: tab.id });
    pointer(window, 'pointerup', 50, 20);
  });

  it('cannot pick up the header of an expanded pane', () => {
    const { pane } = openTab('one');
    sessions.splitActive('columns');
    sessions.toggleZoom(pane);
    mountPage();
    expect(paneHeader(pane.id).hasAttribute('data-pane-drag')).toBe(false);
  });

  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur'])(
    'is cancelled by %s and changes nothing',
    async (how) => {
      const { tab, pane } = openTab('one');
      const moved = sessions.splitActive('rows')!;
      mountPage();
      const section = layoutPane(pane.id);
      const root = tab.root;
      await pickUp(paneHeader(moved.id));
      await moveOver(section, 110, 200);
      if (how === 'Escape') press(window, 'Escape');
      else if (how === 'blur') window.dispatchEvent(new Event('blur'));
      else if (how === 'lostpointercapture') pointer(page(), how);
      else pointer(window, how);
      flushSync();
      expect(dockUi.dragging).toBeNull();
      await gone();
      await vi.waitFor(() => expect(ghost()).toBeNull());
      expect(tab.root).toBe(root);
      expect(sessions.tabs).toHaveLength(1);
    },
  );
});

describe('the preview over a pane', () => {
  /** One tab with a pane to drop on, and a pane header to drag. */
  function arrange() {
    const { tab, pane } = openTab('target');
    const moved = sessions.splitActive('rows')!;
    mountPage();
    return { tab, pane, moved, section: layoutPane(pane.id) };
  }

  it.each([
    // The point (x, y) is in the pane at (100, 100, 200, 200).
    ['left', 110, 200, { x: 104, y: 104, width: 92, height: 192 }, 'columns', 'first'],
    ['right', 290, 200, { x: 204, y: 104, width: 92, height: 192 }, 'columns', 'second'],
    ['top', 200, 110, { x: 104, y: 104, width: 192, height: 92 }, 'rows', 'first'],
    ['bottom', 200, 290, { x: 104, y: 204, width: 192, height: 92 }, 'rows', 'second'],
  ] as const)(
    'docks to the %s: the half it takes is previewed, and the terminal lands there',
    async (_edge, x, y, box, direction, place) => {
      const { tab, pane, moved, section } = arrange();
      await pickUp(paneHeader(moved.id));
      await moveOver(section, x, y);
      expect(previewBox()).toEqual(box);
      pointer(window, 'pointerup', x, y);
      const root = tab.root;
      expect(root.kind === 'split' && root.direction).toBe(direction);
      const dropped = root.kind === 'split' ? root[place] : null;
      expect(dropped).toMatchObject({ kind: 'leaf', pane: moved.id });
      expect(sessions.tabOfPane(pane.id)).toBe(tab);
      await gone();
    },
  );

  it('has no dead centre: the middle of a pane still names its nearest edge', async () => {
    const { section, moved } = arrange();
    await pickUp(paneHeader(moved.id));
    // 50 % across and a little above the middle: the top edge is the nearest.
    await moveOver(section, 200, 190);
    expect(previewBox()).toEqual({ x: 104, y: 104, width: 192, height: 92 });
    // A wide pane: the diagonals decide, not the shorter distance in pixels.
    pointer(window, 'pointermove', 130, 200);
    await vi.waitFor(() => expect(previewBox().width).toBe(92));
  });

  it('is one element that glides from zone to zone and leaves when there is none', async () => {
    const { section, moved } = arrange();
    await pickUp(paneHeader(moved.id));
    await moveOver(section, 110, 200);
    const element = preview()!;
    expect(previewBox().x).toBe(104);

    pointer(window, 'pointermove', 290, 200);
    await vi.waitFor(() => expect(previewBox().x).toBe(204));
    // The same element moved: it did not appear again.
    expect(preview()).toBe(element);

    hit = null;
    pointer(window, 'pointermove', 400, 700);
    await vi.waitFor(() => expect(element.classList.contains('shown')).toBe(false));
    await gone();

    // A new zone after it left brings a new, faded-in element.
    await moveOver(section, 200, 290);
    expect(preview()).not.toBe(element);
  });

  it('offers no zone over the pane that is being dragged', async () => {
    const { section, moved } = arrange();
    const own = layoutPane(moved.id);
    await pickUp(paneHeader(moved.id));
    hit = own;
    pointer(window, 'pointermove', 150, 150);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(preview()).toBeNull();
    expect(section).not.toBe(own);
  });

  it('offers only above and below in a stacked workspace', async () => {
    const { tab, pane } = openTab('stacked');
    const moved = sessions.splitActive('rows')!;
    const scope = newTarget();
    const section = document.createElement('section');
    section.dataset.paneId = pane.id;
    const header = document.createElement('div');
    header.dataset.paneDrag = moved.id;
    scope.append(section, header);
    vi.spyOn(section, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 200));
    component = mount(SessionDock, { target, props: { scope, stacked: true } });
    flushSync();
    pointer(header, 'pointerdown', 20, 20);
    pointer(window, 'pointermove', 80, 20);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    // The point is at the left edge: left is not offered, the top is nearest of the rest.
    await moveOver(section, 105, 130);
    expect(previewBox()).toEqual({ x: 104, y: 104, width: 192, height: 92 });
    pointer(window, 'pointerup', 105, 130);
    const root = tab.root;
    expect(root.kind === 'split' && root.direction).toBe('rows');
  });

  it('docks a whole tab onto a pane of another tab and keeps its branch and terminals', async () => {
    const { tab: source, pane: moved } = openTab('source');
    sessions.splitActive('rows');
    const branch = source.root;
    const { tab: destination, pane } = openTab('target');
    mountPage();
    const handle = getTerminal(moved.id)!;
    const section = layoutPane(pane.id);
    await pickUp(tabElement(source.id));
    await moveOver(section, 200, 290);
    expect(previewBox()).toEqual({ x: 104, y: 204, width: 192, height: 92 });
    expect(ghost()!.textContent?.trim()).toBe('source');
    pointer(window, 'pointerup', 200, 290);
    expect(order()).toEqual([destination.id]);
    expect(destination.root.kind === 'split' && destination.root.second).toBe(branch);
    expect(getTerminal(moved.id)).toBe(handle);
    expect(handle.disposed).toBe(false);
    expect(callsOf('session_close')).toHaveLength(0);
    expect(said()).toBe('Tab moved');
  });

  it('shows the landing of the panes that moved', async () => {
    const { section, moved } = arrange();
    await pickUp(paneHeader(moved.id));
    await moveOver(section, 110, 200);
    // The split makes new elements: every pane has a box.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.hasAttribute('data-pane-id') ? new DOMRect(100, 100, 200, 200) : new DOMRect();
    });
    pointer(window, 'pointerup', 110, 200);
    await vi.waitFor(() => expect(document.querySelector('.dock-landing')).not.toBeNull());
  });
});

describe('the tab strip', () => {
  function arrange() {
    const { tab: a } = openTab('a');
    const { tab: b } = openTab('b');
    const split = sessions.splitActive('columns')!;
    const { tab: c } = openTab('c');
    sessions.setActive(b.id);
    mountPage();
    layoutStrip();
    return { a, b, c, split };
  }

  it('moves a pane of a split into a new tab at the marker, and makes it independent', async () => {
    const { a, b, c, split } = arrange();
    await pickUp(paneHeader(split.id));
    // Between a (10..100) and b (110..200): x 60 is past the middle of a.
    await moveOver(strip(), 160, 20);
    expect(previewBox()).toEqual({ x: 204, y: 7, width: 3, height: 32 });
    expect(preview()!.classList.contains('marker')).toBe(true);
    pointer(window, 'pointerup', 160, 20);
    const created = sessions.tabOfPane(split.id)!;
    expect(order()).toEqual([a.id, b.id, created.id, c.id]);
    expect(created.panes).toHaveLength(1);
    expect(sessions.activeId).toBe(created.id);
    expect(b.panes).toHaveLength(1);
    expect(said()).toBe('Pane moved to a new tab');
  });

  it('puts a pane at the front and at the end of the strip', async () => {
    const { a, c, split } = arrange();
    await pickUp(paneHeader(split.id));
    await moveOver(strip(), 20, 20);
    expect(previewBox()).toEqual({ x: 10, y: 7, width: 3, height: 32 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    pointer(window, 'pointerup', 20, 20);
    expect(order()[0]).toBe(sessions.tabOfPane(split.id)!.id);
    expect(order().slice(1)).toContain(a.id);
    expect(order()).toContain(c.id);
  });

  it('puts a pane after the last tab when it is dropped past it', async () => {
    const { split } = arrange();
    await pickUp(paneHeader(split.id));
    await moveOver(strip(), 600, 20);
    const created = () => sessions.tabOfPane(split.id)!;
    pointer(window, 'pointerup', 600, 20);
    expect(order().at(-1)).toBe(created().id);
  });

  it('reorders a tab: the marker is between tabs and the tab moves there', async () => {
    const { a, b, c } = arrange();
    await pickUp(tabElement(c.id));
    // In front of a.
    await moveOver(strip(), 20, 20);
    expect(previewBox()).toEqual({ x: 10, y: 7, width: 3, height: 32 });
    pointer(window, 'pointerup', 20, 20);
    expect(order()).toEqual([c.id, a.id, b.id]);
  });

  it('moves a tab forward to the place after its neighbour', async () => {
    const { a, b, c } = arrange();
    await pickUp(tabElement(a.id));
    // Past the middle of b: between b and c (the marker is 3 px wide, centred on the gap).
    await moveOver(strip(), 190, 20);
    expect(previewBox().x).toBe(204);
    pointer(window, 'pointerup', 190, 20);
    expect(order()).toEqual([b.id, a.id, c.id]);
  });

  it('only reorders a tab of several panes: it is never split into tabs', async () => {
    const { a, b, c } = arrange();
    expect(b.panes).toHaveLength(2);
    await pickUp(tabElement(b.id));
    await moveOver(strip(), 600, 20);
    pointer(window, 'pointerup', 600, 20);
    expect(order()).toEqual([a.id, c.id, b.id]);
    expect(b.panes).toHaveLength(2);
  });

  it('shows no marker where a tab would not move', async () => {
    const { b } = arrange();
    await pickUp(tabElement(b.id));
    // Over its own place: in front of itself and behind itself.
    hit = strip();
    pointer(window, 'pointermove', 120, 20);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(preview()).toBeNull();
    pointer(window, 'pointermove', 190, 20);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(preview()).toBeNull();
    pointer(window, 'pointerup', 190, 20);
    expect(order()[1]).toBe(b.id);
  });
});

describe('another tab during a drag', () => {
  it('opens after 400 ms, and Escape brings the first one back', async () => {
    const { tab: source, pane } = openTab('source');
    sessions.splitActive('rows');
    const { tab: destination } = openTab('target');
    sessions.setActive(source.id);
    mountPage();
    await pickUp(paneHeader(pane.id));
    hit = tabElement(destination.id);
    pointer(window, 'pointermove', 250, 20);
    expect(sessions.activeId).toBe(source.id);
    await vi.waitFor(() => expect(sessions.activeId).toBe(destination.id), { timeout: 4000 });

    hit = tabElement(source.id);
    pointer(window, 'pointermove', 50, 20);
    await vi.waitFor(() => expect(sessions.activeId).toBe(source.id), { timeout: 4000 });
    hit = tabElement(destination.id);
    pointer(window, 'pointermove', 250, 20);
    await vi.waitFor(() => expect(sessions.activeId).toBe(destination.id), { timeout: 4000 });
    press(window, 'Escape');
    expect(sessions.activeId).toBe(source.id);
    expect(order()).toEqual([source.id, destination.id]);
    expect(sessions.tabOfPane(pane.id)).toBe(source);
  });

  it('is left as it was when the drop lands on its panes: the dragged branch moves in', async () => {
    const { tab: source } = openTab('source');
    const { tab: destination, pane } = openTab('target');
    sessions.setActive(source.id);
    mountPage();
    await pickUp(tabElement(source.id));
    hit = tabElement(destination.id);
    pointer(window, 'pointermove', 250, 20);
    await vi.waitFor(() => expect(sessions.activeId).toBe(destination.id), { timeout: 4000 });
    const section = layoutPane(pane.id);
    await moveOver(section, 290, 200);
    pointer(window, 'pointerup', 290, 200);
    expect(order()).toEqual([destination.id]);
    expect(sessions.activeId).toBe(destination.id);
  });
});

describe('a drag that leaves the window', () => {
  it('hands a native drag to the transfer once, and takes it back when the pointer returns', async () => {
    seam.transport = 'native';
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    await pickUp(tabElement(tab.id));
    pointer(window, 'pointermove', -20, 10);
    await vi.waitFor(() => expect(seam.begin).toHaveBeenCalledTimes(1));
    expect(seam.begin).toHaveBeenCalledWith({ tabId: tab.id });
    pointer(window, 'pointermove', -40, 12);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(seam.begin).toHaveBeenCalledTimes(1);

    hit = null;
    pointer(window, 'pointermove', 60, 60);
    await vi.waitFor(() => expect(seam.cancel).toHaveBeenCalledTimes(1));
    pointer(window, 'pointerup', 60, 60);
    expect(seam.release).not.toHaveBeenCalled();
  });

  it('releases the transfer when the button is let go outside', async () => {
    seam.transport = 'native';
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    await pickUp(tabElement(tab.id));
    pointer(window, 'pointermove', 5000, 10);
    await vi.waitFor(() => expect(seam.begin).toHaveBeenCalledTimes(1));
    pointer(window, 'pointerup', 5000, 10);
    expect(seam.release).toHaveBeenCalledTimes(1);
    expect(seam.cancel).not.toHaveBeenCalled();
  });

  it('begins the transfer on release even if the last move was never drawn', async () => {
    seam.transport = 'native';
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    await pickUp(tabElement(tab.id));
    pointer(window, 'pointerup', -30, 10);
    expect(seam.begin).toHaveBeenCalledTimes(1);
    expect(seam.release).toHaveBeenCalledTimes(1);
  });

  it('cancels the transfer with Escape', async () => {
    seam.transport = 'native';
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    await pickUp(tabElement(tab.id));
    pointer(window, 'pointermove', -20, 10);
    await vi.waitFor(() => expect(seam.begin).toHaveBeenCalledTimes(1));
    press(window, 'Escape');
    expect(seam.cancel).toHaveBeenCalledTimes(1);
    expect(seam.release).not.toHaveBeenCalled();
  });

  it('never hands a touch drag over', async () => {
    seam.transport = 'native';
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    pointer(tabElement(tab.id), 'pointerdown', 20, 20, { pointerType: 'touch' });
    pointer(window, 'pointermove', -40, 20, { pointerType: 'touch' });
    await new Promise((resolve) => setTimeout(resolve, 40));
    pointer(window, 'pointerup', -40, 20, { pointerType: 'touch' });
    expect(seam.begin).not.toHaveBeenCalled();
  });

  it('keeps the pointer transport: the windows under the pointer are told, a release is routed', async () => {
    seam.transport = 'pointer';
    answers.set('window_dock_route', true);
    answers.set('window_dock_result', 'committed');
    const { tab } = openTab('one');
    mountPage();
    await Promise.resolve();
    await pickUp(tabElement(tab.id));
    pointer(window, 'pointermove', -20, 10);
    await vi.waitFor(() =>
      expect(callsOf('window_dock_route').map((call) => call.args?.action)).toContain('preview'),
    );
    expect(seam.begin).not.toHaveBeenCalled();
    pointer(window, 'pointerup', -20, 10);
    await vi.waitFor(() =>
      expect(callsOf('window_dock_route').map((call) => call.args?.action)).toContain('drop'),
    );
  });
});

describe('the Move menu', () => {
  const rightClick = (element: HTMLElement, x = 40, y = 20): void => {
    element.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
    flushSync();
  };
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 4; round += 1) {
      await Promise.resolve();
      flushSync();
    }
  };

  it('opens on a tab and offers Move… and Move to new window', async () => {
    const { tab } = openTab('one');
    openTab('two');
    mountPage();
    await reconnectAll();
    rightClick(tabElement(tab.id));
    await settle();
    expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Move');
    expect(menuItems()).toEqual(['Move…', 'Move to new window']);
    expect(menuItem('Move…').getAttribute('aria-disabled')).toBeNull();
    expect(menuItem('Move to new window').getAttribute('aria-disabled')).toBeNull();
    expect(dockUi.menu?.source).toEqual({ tabId: tab.id });
  });

  it('says why Move… is not there for the only pane, and moves a connected one to a window', async () => {
    const { tab } = openTab('only');
    mountPage();
    await reconnectAll();
    rightClick(tabElement(tab.id));
    await settle();
    expect(menuItem('Move…').getAttribute('aria-disabled')).toBe('true');
    expect(menuItem('Move…').title).toBe('There is no other pane to move it next to');
    const spy = vi.spyOn(sessions, 'moveToNewWindow').mockResolvedValue();
    click(menuItem('Move to new window'));
    expect(spy).toHaveBeenCalledWith(tab);
  });

  it('does not offer a window to a session that is not connected', async () => {
    const { tab } = openTab('idle', { state: 'connecting' });
    mountPage();
    rightClick(tabElement(tab.id));
    await settle();
    expect(menuItem('Move to new window').getAttribute('aria-disabled')).toBe('true');
    expect(menuItem('Move to new window').title).toBe(
      'Moving to a window needs a connected session',
    );
  });

  it('opens on the header of a pane of a split, with Move to new tab', async () => {
    const { tab, pane } = openTab('one');
    sessions.splitActive('columns');
    mountPage();
    rightClick(paneHeader(pane.id));
    await settle();
    expect(menuItems()).toEqual(['Move…', 'Move to new tab', 'Move to new window']);
    expect(dockUi.menu?.source).toEqual({ tabId: tab.id, paneId: pane.id });
    click(menuItem('Move to new tab'));
    await settle();
    const created = sessions.tabOfPane(pane.id)!;
    expect(created.id).not.toBe(tab.id);
    expect(order()).toEqual([tab.id, created.id]);
    expect(said()).toBe('Pane moved to a new tab');
  });

  it('moves a pane to a window of its own through a tab of its own', async () => {
    const { tab, pane } = openTab('one');
    sessions.splitActive('columns');
    mountPage();
    await reconnectAll();
    const spy = vi.spyOn(sessions, 'moveToNewWindow').mockResolvedValue();
    rightClick(paneHeader(pane.id));
    await settle();
    click(menuItem('Move to new window'));
    await settle();
    const own = sessions.tabOfPane(pane.id)!;
    expect(own).not.toBe(tab);
    expect(spy).toHaveBeenCalledWith(own);
  });

  it('is also in the More menu of the toolbar, for the pane on screen', async () => {
    const { tab, pane } = openTab('one');
    sessions.splitActive('columns');
    sessions.focusPane(pane);
    mountPage();
    click(document.querySelector('[aria-label="More"]')!);
    await settle();
    expect(menuItems()).toContain('Move…');
    expect(menuItems()).toContain('Move to new tab');
    click(menuItem('Move…'));
    await settle();
    expect(dockUi.choosing).toEqual({ tabId: tab.id, paneId: pane.id });
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Move pane');
  });

  it('opens from the keyboard (the Menu key), below the tab', async () => {
    const { tab } = openTab('one');
    mountPage();
    const li = tabElement(tab.id);
    vi.spyOn(li, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 7, 90, 32));
    li.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }),
    );
    flushSync();
    expect(dockUi.menu).toMatchObject({ x: 34, y: 39, animate: false });
  });
});

describe('the Move… dialog', () => {
  const dialogOf = () => dialog()!;

  it('moves a pane next to another without opening or disposing a terminal', async () => {
    const { tab, pane } = openTab('target');
    const { pane: moved } = openTab('source');
    mountPage();
    const handle = getTerminal(moved.id)!;
    await vi.waitFor(() => expect(handle.generation).toBe(moved.generation));
    const opened = callsOf('session_open').length;

    dockUi.choose({ tabId: sessions.tabOfPane(moved.id)!.id });
    flushSync();
    expect(dialogOf().querySelector('h2')?.textContent).toBe('Move tab');
    const [destination, position] = Array.from(dialogOf().querySelectorAll('select'));
    expect(destination.value).toBe(pane.id);
    type(position, 'right');
    dialogOf()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    flushSync();
    expect(dockUi.choosing).toBeNull();
    expect(sessions.activeId).toBe(tab.id);
    expect(sessions.paneById(moved.id)).toBe(moved);
    expect(getTerminal(moved.id)).toBe(handle);
    expect(handle.disposed).toBe(false);
    expect(callsOf('session_open')).toHaveLength(opened);
    expect(callsOf('session_close')).toHaveLength(0);
    // The keyboard goes on in the terminal that moved.
    const term = handle.term as unknown as (typeof terminals)[number];
    await vi.waitFor(() => expect(term.focuses).toBeGreaterThan(0));
    expect(said()).toBe('Tab moved');
  });

  it('gives a pane a tab of its own with New tab', async () => {
    const { tab, pane } = openTab('one');
    sessions.splitActive('columns');
    mountPage();
    dockUi.choose({ tabId: tab.id, paneId: pane.id });
    flushSync();
    const newTab = Array.from(dialogOf().querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'New tab',
    )!;
    click(newTab);
    await Promise.resolve();
    expect(sessions.tabOfPane(pane.id)).not.toBe(tab);
    expect(dockUi.choosing).toBeNull();
  });

  it('says there is nowhere to move a lone pane', () => {
    const { tab } = openTab('only');
    mountPage();
    dockUi.choose({ tabId: tab.id });
    flushSync();
    expect(dialogOf().textContent).toContain('There are no available destination panes.');
    expect(dialogOf().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      true,
    );
  });

  it('closes with Cancel and starts again at the first destination', () => {
    const { pane } = openTab('target');
    const { tab } = openTab('source');
    mountPage();
    dockUi.choose({ tabId: tab.id });
    flushSync();
    const [destination, position] = Array.from(dialogOf().querySelectorAll('select'));
    type(position, 'top');
    expect(destination.value).toBe(pane.id);
    const cancel = Array.from(dialogOf().querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Cancel',
    )!;
    click(cancel);
    expect(dockUi.choosing).toBeNull();
    dockUi.choose({ tabId: tab.id });
    flushSync();
    expect(Array.from(dialogOf().querySelectorAll('select'))[1].value).toBe('bottom');
  });

  it('explains the horizontal constraint in a stacked workspace', () => {
    const { pane } = openTab('one');
    sessions.splitActive('rows');
    const scope = newTarget();
    component = mount(SessionDock, { target, props: { scope, stacked: true } });
    flushSync();
    dockUi.choose({ tabId: sessions.tabOfPane(pane.id)!.id, paneId: pane.id });
    flushSync();
    expect(dialog()?.textContent).toContain('Widen the window to dock to the left or right.');
    expect(dialog()?.querySelector<HTMLOptionElement>('option[value="left"]')?.disabled).toBe(true);
    expect(dialog()?.querySelector<HTMLOptionElement>('option[value="top"]')?.disabled).toBe(false);
  });
});
