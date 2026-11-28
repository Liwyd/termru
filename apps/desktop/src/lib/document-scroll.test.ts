// @vitest-environment jsdom
/**
 * Only a page's own scroller may scroll. The document, `body` and the app root
 * never do: a jump to a section of the host editor or of Preferences (from the
 * index, or from the palette's "go to section") moved the whole shell up when the
 * document had scrollable overflow of its own (absolutely positioned strays that
 * escaped the scroller), and the key at the end of the page slid it with it.
 *
 * jsdom has no layout, so this pins the two halves of the fix: the jump touches
 * nothing but the scroller (no `scrollIntoView`, no `scrollTo`, no focus that
 * scrolls), and the CSS gives the document nothing to scroll.
 */

import { readFileSync } from 'node:fs';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HostEditPage from './pages/HostEditPage.svelte';
import PreferencesPage from './pages/PreferencesPage.svelte';
import { hosts } from './stores/hosts.svelte';
import { intents } from './stores/intents.svelte';
import { defaultPrefs, prefs } from './stores/prefs.svelte';
import { route } from './stores/route.svelte';
import { click, stubBrowserApis } from './test-support/dom';
import { answers, resetTauriMock } from './test-support/tauri-core-mock';
import type { Host } from './types';

vi.mock('@tauri-apps/api/core', () => import('./test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: async () => {},
    onCloseRequested: async () => () => {},
  }),
}));

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.#[\]]/g, '\\$&');
  const match = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(source);
  if (!match) throw new Error(`no rule ${selector}`);
  return match[2];
}

const STAMP = '2026-01-01T00:00:00Z';
const APP: Host = {
  id: 'app',
  name: 'app',
  address: 'app.example.test',
  port: 22,
  username: 'ops',
  auth: { type: 'agent' },
  group_id: null,
  tags: [],
  favorite: false,
  description: null,
  term: 'xterm-256color',
  keepalive_seconds: 0,
  sort_order: 0,
  created_at: STAMP,
  updated_at: STAMP,
  deleted: false,
};

let root: HTMLElement;
let target: HTMLElement;
let component: ReturnType<typeof mount> | null = null;
let scrollIntoView: ReturnType<typeof vi.fn>;
let scrollTo: ReturnType<typeof vi.fn>;

/** Nothing outside the page's scroller moved. */
function expectShellStill(): void {
  expect(document.scrollingElement?.scrollTop ?? 0).toBe(0);
  expect(document.documentElement.scrollTop).toBe(0);
  expect(document.body.scrollTop).toBe(0);
  expect(root.scrollTop).toBe(0);
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(scrollTo).not.toHaveBeenCalled();
}

beforeEach(() => {
  resetTauriMock();
  stubBrowserApis();
  answers.set('app_info', { name: 'termru-desktop', version: '0.3.0' });
  answers.set('identity_bindings', []);
  prefs.prefs = defaultPrefs();
  hosts.hosts = [APP];
  hosts.groups = [];
  hosts.identities = [];
  hosts.tags = [];
  // The app mounts into `#app`, the element the CSS clips.
  root = document.createElement('div');
  root.id = 'app';
  document.body.append(root);
  target = document.createElement('div');
  root.append(target);
  scrollIntoView = vi.fn();
  scrollTo = vi.fn();
  Element.prototype.scrollIntoView =
    scrollIntoView as unknown as typeof Element.prototype.scrollIntoView;
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('a jump to a section moves the page scroller and nothing else', () => {
  it('host editor: every item of the section index', () => {
    route.edit(APP);
    component = mount(HostEditPage, { target });
    flushSync();
    const index = target.querySelector('nav[aria-label="Sections of this host"]') as HTMLElement;
    const items = Array.from(index.querySelectorAll('button'));
    expect(items.length).toBeGreaterThanOrEqual(6);
    for (const item of items) {
      click(item);
      expectShellStill();
    }
    // The last jump landed on the last section, and the focus went to its heading
    // without scrolling anything.
    expect(document.activeElement?.tagName).toBe('H2');
  });

  it('Preferences: every item of the index, and the palette’s go-to-section', async () => {
    component = mount(PreferencesPage, { target });
    flushSync();
    await tick();
    const index = target.querySelector('nav[aria-label="Sections of Preferences"]') as HTMLElement;
    for (const item of Array.from(index.querySelectorAll('button'))) {
      click(item);
      expectShellStill();
    }
    intents.request({ kind: 'preferences-section', id: 'shortcuts-label' });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById('shortcuts-label')),
    );
    expectShellStill();
  });

  it('focuses the heading with preventScroll, so the focus itself cannot scroll a window', () => {
    route.edit(APP);
    component = mount(HostEditPage, { target });
    flushSync();
    const heading = document.getElementById('sec-forwards') as HTMLElement;
    const focus = vi.spyOn(heading, 'focus');
    const button = Array.from(
      target.querySelectorAll<HTMLButtonElement>('nav[aria-label="Sections of this host"] button'),
    ).find((candidate) => candidate.textContent?.trim() === 'Forwards') as HTMLButtonElement;
    click(button);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

describe('the document has nothing to scroll', () => {
  const css = read('./../app.css');

  it('is clipped at the app root, which is the containing block of its strays', () => {
    // `#app` also heads the rule that sizes html, body and itself: take the one
    // that sets `position`.
    expect(css).toMatch(/\n#app\s*\{[^}]*position:\s*relative[^}]*overflow:\s*clip/);
    expect(css).toMatch(/\nhtml,\nbody\s*\{[^}]*overflow:\s*hidden/);
  });

  it('makes the scrollers that hold absolutely positioned fields their containing block', () => {
    for (const path of ['./components/HostEditor.svelte', './pages/PreferencesPage.svelte']) {
      const source = read(path);
      const style = source.slice(source.indexOf('<style>'));
      expect(rule(style, '.scroll'), path).toMatch(/position:\s*relative/);
      expect(rule(style, '.scroll'), path).toMatch(/overflow:\s*auto/);
    }
  });
});
