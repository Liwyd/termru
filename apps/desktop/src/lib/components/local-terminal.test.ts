// @vitest-environment jsdom
/**
 * The local terminal: a shell on this computer as a tab and as a pane. Its
 * entry points (the + menu, the empty state, the palette, the shortcut), what
 * the tab, the pane and the sidebar say about it, the actions that only an
 * SSH session has (hidden or off, with the reason), splitting, closing,
 * restoring and the layout it leaves behind.
 */

import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Sidebar from './Sidebar.svelte';
import SessionsPage from '../pages/SessionsPage.svelte';
import CloseConfirm from './CloseConfirm.svelte';
import { COMMANDS, defaultAccelerator, findConflicts } from '../keybindings';
import { buildPaletteEntries } from '../palette-entries';
import { hosts } from '../stores/hosts.svelte';
import { defaultPrefs, prefs } from '../stores/prefs.svelte';
import { route } from '../stores/route.svelte';
import { sessions, type Pane } from '../stores/sessions.svelte';
import { terminalUi } from '../stores/terminal-ui.svelte';
import { notices } from '../notify.svelte';
import { pruneTerminals, getTerminal } from '../terminal/registry';
import {
  inputLine,
  isLocalTab,
  paneReason,
  reconnectLabel,
  reconnectState,
  statusLabel,
  tabHealth,
} from '../terminal/session-view';
import { click, findButton, newTarget, stubBrowserApis } from '../test-support/dom';
import { answers, callsOf, channels, resetTauriMock } from '../test-support/tauri-core-mock';
import { resetXtermMock } from '../test-support/xterm-mock';
import type { Host, SessionUpdate, WorkspaceDoc } from '../types';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('@xterm/xterm', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-fit', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-webgl', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-search', () => import('../test-support/xterm-mock'));
vi.mock('@xterm/addon-web-links', () => import('../test-support/xterm-mock'));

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

beforeEach(() => {
  resetTauriMock();
  answers.set('session_open', 's-ssh');
  answers.set('session_open_local', { id: 'l1', shell: 'zsh' });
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
  prefs.prefs = { ...defaultPrefs(), keybindings: {} };
  target = newTarget();
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  target.remove();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mountPage(): void {
  component = mount(SessionsPage, { target });
  flushSync();
}

/** The local tab the store opened, with its pane as the store holds it. */
function openLocal() {
  const tab = sessions.openLocal();
  const stored = sessions.tabs.find((entry) => entry.id === tab.id) ?? tab;
  const pane = sessions.activePaneOf(stored) as Pane;
  flushSync();
  return { tab: stored, pane };
}

/** The shell is up: what the backend's `ready` does to the pane. */
function running(pane: Pane, sessionId = 'l1'): void {
  pane.sessionId = sessionId;
  sessions.applyStatus(pane, { state: 'ready' });
  flushSync();
}

const items = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map(
    (item) => item.querySelector('.text')?.textContent?.trim() ?? '',
  );
const item = (label: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (entry) => entry.querySelector('.text')?.textContent?.trim() === label,
  ) as HTMLElement;
const tool = (label: string) =>
  document.querySelector<HTMLButtonElement>(
    `[role="toolbar"] [aria-label^="${label}"]`,
  ) as HTMLButtonElement;

describe('the entry points', () => {
  it('the + button opens a menu with a new SSH session and a new local terminal', () => {
    mountPage();
    const plus = document.querySelector<HTMLButtonElement>('nav [aria-label="New session"]');
    expect(plus?.getAttribute('aria-haspopup')).toBe('menu');
    click(plus as HTMLElement);
    expect(items()).toEqual(['New SSH session…', 'New local terminal']);
    // The shortcuts are the ones of the commands.
    const hint = (label: string) => item(label).querySelector('.hint')?.textContent ?? '';
    expect(hint('New SSH session…')).toBe('Ctrl+Shift+T');
    expect(hint('New local terminal')).toBe('Ctrl+Alt+Shift+T');
    expect(plus?.getAttribute('aria-expanded')).toBe('true');

    click(item('New local terminal'));
    expect(sessions.tabs).toHaveLength(1);
    expect(sessions.tabs[0].title).toBe('Local');
    expect(sessions.activePane?.local).toBe(true);
    expect(sessions.activePane?.host).toBeNull();
  });

  it('the + menu still starts an SSH session (the quick switcher)', async () => {
    hosts.hosts = [host('web-1')];
    mountPage();
    click(document.querySelector('nav [aria-label="New session"]') as HTMLElement);
    click(item('New SSH session…'));
    const { palette } = await import('../stores/palette.svelte');
    expect(palette.open).toBe(true);
    expect(sessions.tabs).toHaveLength(0);
  });

  it('the empty page offers a local terminal next to Open Hosts', () => {
    mountPage();
    click(findButton(document.body, 'Local terminal'));
    expect(sessions.tabs).toHaveLength(1);
    expect(sessions.tabs[0].panes[0].local).toBe(true);
  });

  it('the command has a shortcut that clashes with nothing, on every platform', () => {
    const command = COMMANDS.find((candidate) => candidate.id === 'tab.newLocal');
    expect(command?.title).toBe('Open local terminal');
    for (const mac of [true, false]) {
      const bindings = COMMANDS.map((entry) => ({
        commandId: entry.id,
        accelerator: defaultAccelerator(entry, mac),
      }));
      expect(findConflicts(bindings)).toEqual([]);
    }
    // Never a bare Ctrl+letter (readline) or an Option+letter (it types a character).
    expect(defaultAccelerator(command as (typeof COMMANDS)[number], false)).toBe('Mod+Alt+Shift+T');
    expect(defaultAccelerator(command as (typeof COMMANDS)[number], true)).toBe('Mod+Shift+T');
  });

  it('the palette lists "Open local terminal" without any session open', () => {
    const entry = buildPaletteEntries({
      run: vi.fn(),
      connect: vi.fn(),
      openRunning: vi.fn(),
      showFiles: vi.fn(),
      setTheme: vi.fn(),
    }).find((candidate) => candidate.id === 'tab.newLocal');
    expect(entry?.title).toBe('Open local terminal');
    expect(entry?.group).toBe('Create');
  });
});

describe('a local tab', () => {
  it('opens connecting, then runs, and asks the backend for a shell without a host', async () => {
    const { tab, pane } = openLocal();
    mountPage();
    await vi.waitFor(() => expect(callsOf('session_open_local')).toHaveLength(1));
    expect(callsOf('session_open')).toHaveLength(0);
    expect(callsOf('session_open_local')[0].args).toMatchObject({
      geometry: { cols: expect.any(Number), rows: expect.any(Number) },
    });
    await vi.waitFor(() => expect(pane.sessionId).toBe('l1'));
    expect(pane.shell).toBe('zsh');

    // The backend says the shell runs.
    const channel = channels.find((entry) => entry.cmd === 'session_open_local')?.channel;
    (channel?.onmessage as (update: SessionUpdate) => void)({
      kind: 'status',
      status: { state: 'ready' },
    });
    flushSync();
    expect(tab.title).toBe('Local');
    // A single pane has no header or footer: the tab carries the name and the
    // state, and the grid is a floating diagnostic over the terminal.
    expect(document.querySelector('.pane header')).toBeNull();
    expect(document.querySelector('.pane footer')).toBeNull();
    expect(document.querySelector('.pane .banner')).toBeNull();
    getTerminal(pane.id)?.term.resize(100, 30);
    flushSync();
    expect(document.querySelector('.pane .diagnostic')?.textContent).toContain('Running');
    // The tab strip is quiet while it runs, like a connected tab.
    expect(document.querySelector('.tab .state.quiet')?.textContent).toBe('Running');
  });

  it('says how the shell ended, and Restart starts a new one in the same pane', async () => {
    const { pane } = openLocal();
    mountPage();
    await vi.waitFor(() => expect(pane.sessionId).toBe('l1'));
    running(pane);

    const channel = channels.find((entry) => entry.cmd === 'session_open_local')?.channel;
    const send = channel?.onmessage as (update: SessionUpdate) => void;
    send({ kind: 'exit', code: 3 });
    send({ kind: 'status', status: { state: 'closed', reason: 'code 3' } });
    flushSync();
    expect(document.querySelector('.pane .banner .state')?.textContent).toBe(
      'Exited (code 3) · input off',
    );
    expect(statusLabel(pane)).toBe('Exited');
    expect(document.querySelector('.tab .state')?.textContent).toBe('Exited');

    // The one button of the banner is Restart, not Reconnect.
    const again = document.querySelector<HTMLButtonElement>('.pane .banner .again');
    expect(again?.textContent?.trim()).toBe('Restart');
    expect(again?.title).toBe('Start a new shell in this pane');
    answers.set('session_open_local', { id: 'l2', shell: 'zsh' });
    answers.set('session_list', [{ id: 'l1', local: true, shell: 'zsh', status: pane.status }]);
    click(again as HTMLElement);
    await vi.waitFor(() => expect(callsOf('session_open_local')).toHaveLength(2));
    // The old entry is released first, and no retry (there is nothing to retry).
    expect(callsOf('session_retry')).toHaveLength(0);
    expect(callsOf('session_close').map((call) => call.args)).toEqual([{ id: 'l1' }]);
    await vi.waitFor(() => expect(pane.sessionId).toBe('l2'));
  });

  it('a signal is worded like the code', () => {
    const { pane } = openLocal();
    running(pane);
    sessions.applyStatus(pane, { state: 'closed', reason: 'signal Hangup' });
    expect(inputLine(pane)).toBe('Exited (signal Hangup) · input off');
    expect(paneReason(pane)).toBe('Exited (signal Hangup)');
  });
});

describe('what only an SSH session has', () => {
  it('Files is off with the reason, and there is no SSH command to copy', async () => {
    const { pane } = openLocal();
    mountPage();
    await vi.waitFor(() => expect(pane.sessionId).toBe('l1'));
    running(pane);

    const files = tool('Files');
    expect(files.getAttribute('aria-disabled')).toBe('true');
    expect(files.title).toBe('Files browses a server over SFTP; a local terminal has none');
    click(files);
    expect(pane.view).not.toBe('files');

    click(tool('More'));
    expect(items()).toEqual([
      'Open files',
      'Restart',
      'Find in terminal',
      'Clear scrollback',
      'Move…',
      'Move to new window',
      'Close session',
    ]);
    expect(item('Open files').getAttribute('aria-disabled')).toBe('true');
    expect(item('Open files').title).toBe(
      'Files browses a server over SFTP; a local terminal has none',
    );
    // Nothing to restart while it runs.
    expect(item('Restart').getAttribute('aria-disabled')).toBe('true');
    expect(item('Restart').title).toBe('The shell is running');
  });

  it('shows no forwards chip and no approval notice', async () => {
    const { pane } = openLocal();
    mountPage();
    running(pane);
    expect(document.querySelector('[aria-label^="Forwards"]')).toBeNull();
    expect(document.querySelector('.approval')).toBeNull();
  });

  it('cannot open files from the palette', () => {
    const { pane } = openLocal();
    running(pane);
    expect(sessions.canOpenFiles(pane)).toBe(false);
    const entries = buildPaletteEntries({
      run: vi.fn(),
      connect: vi.fn(),
      openRunning: vi.fn(),
      showFiles: vi.fn(),
      setTheme: vi.fn(),
    });
    expect(entries.some((entry) => entry.id.startsWith('files:'))).toBe(false);
  });

  it('Duplicate opens another local shell in a new tab', async () => {
    const { tab, pane } = openLocal();
    mountPage();
    running(pane);
    expect(tool('Duplicate').title).toBe('Open another local terminal in a new tab');
    click(tool('Duplicate'));
    expect(sessions.tabs).toHaveLength(2);
    const copy = sessions.tabs[1].panes[0];
    expect(copy.local).toBe(true);
    expect(copy.sessionId).toBeNull();
    expect(sessions.tabs[1].id).not.toBe(tab.id);
    await vi.waitFor(() => expect(callsOf('session_open_local').length).toBeGreaterThan(0));
    // A copy of a shell is a new shell: never the SSH duplicate.
    expect(callsOf('session_duplicate')).toHaveLength(0);
  });
});

describe('panes', () => {
  it('splitting a local pane opens another local shell', () => {
    const { tab } = openLocal();
    const created = sessions.splitActive('columns');
    expect(created?.local).toBe(true);
    expect(created?.status).toEqual({ state: 'connecting' });
    expect(created?.dead).toBe(false);
    expect(tab.panes.every((pane) => pane.local)).toBe(true);
  });

  it('splitting an SSH pane leaves an empty pane that can take a local shell or a host', () => {
    hosts.hosts = [host('web-1')];
    const tab = sessions.open(host('web-1'), {});
    const stored = sessions.tabs.find((entry) => entry.id === tab.id)!;
    mountPage();
    const empty = sessions.splitActive('rows') as Pane;
    flushSync();
    expect(empty.local).toBeUndefined();
    expect(empty.host).toBeNull();

    const pick = document.querySelector<HTMLButtonElement>('.empty .local');
    expect(pick?.textContent).toContain('Local terminal');
    click(pick as HTMLElement);
    const filled = stored.panes.find((entry) => entry.id === empty.id) as Pane;
    expect(filled.local).toBe(true);
    expect(filled.status).toEqual({ state: 'connecting' });
    // The tab still holds an SSH pane and a local one.
    expect(isLocalTab(stored)).toBe(false);
    expect(stored.panes.map((entry) => (entry.local ? 'local' : 'ssh'))).toEqual(['ssh', 'local']);
  });

  it('the health of a tab mixes both kinds and reports the worst word', () => {
    hosts.hosts = [host('web-1')];
    const tab = sessions.open(host('web-1'), {});
    const stored = sessions.tabs.find((entry) => entry.id === tab.id)!;
    const ssh = sessions.activePaneOf(stored) as Pane;
    running(ssh, 's-ssh');
    const local = sessions.splitActive('columns') as Pane; // an empty pane first
    sessions.connectLocalPane(local);
    const stale = stored.panes.find((entry) => entry.id === local.id) as Pane;
    running(stale, 'l9');
    expect(tabHealth(stored)).toMatchObject({ tone: 'ready', word: 'Connected', count: 1, of: 2 });
    sessions.applyStatus(stale, { state: 'closed', reason: 'code 0' });
    expect(tabHealth(stored)).toMatchObject({ tone: 'closed', word: 'Exited', count: 1, of: 2 });
  });
});

describe('the palette', () => {
  it('says what a local tab is doing: starting, running, exited', () => {
    const { pane } = openLocal();
    const detail = () =>
      buildPaletteEntries({
        run: vi.fn(),
        connect: vi.fn(),
        openRunning: vi.fn(),
        showFiles: vi.fn(),
        setTheme: vi.fn(),
      }).find((entry) => entry.id.startsWith('live:'))?.detail;
    expect(detail()).toBe('1 pane · starting');
    running(pane);
    expect(detail()).toBe('1 pane · running');
    sessions.applyStatus(pane, { state: 'closed', reason: 'code 0' });
    expect(detail()).toBe('1 pane · exited');
  });
});

describe('words', () => {
  it('Running and Exited, never Connected or Disconnected, for a shell here', () => {
    const { pane } = openLocal();
    expect(statusLabel(pane)).toBe('Starting');
    expect(inputLine(pane)).toBe('Starting · input off');
    running(pane);
    expect(statusLabel(pane)).toBe('Running');
    expect(inputLine(pane)).toBe('Running · UTF-8');
    expect(reconnectState(pane)).toEqual({ can: false, reason: 'The shell is running' });
    expect(reconnectLabel(pane)).toBe('Restart');
    sessions.applyStatus(pane, { state: 'closed', reason: 'code 0' });
    pane.exitCode = 0;
    expect(statusLabel(pane)).toBe('Exited');
    expect(inputLine(pane)).toBe('Exited (code 0) · input off');
    expect(reconnectState(pane).can).toBe(true);
    // An SSH pane keeps its words.
    expect(reconnectLabel({ local: undefined })).toBe('Reconnect');
  });

  it('a shell that could not start says so', () => {
    const { pane } = openLocal();
    sessions.fail(pane, 'the shell could not be started: no such file');
    expect(statusLabel(pane)).toBe('Failed');
    expect(inputLine(pane)).toBe('Failed · the shell could not be started: no such file');
  });
});

describe('closing', () => {
  it('asks like an SSH tab does, in words that fit a shell', () => {
    const { tab, pane } = openLocal();
    running(pane);
    component = mount(CloseConfirm, { target });
    sessions.requestClose(tab);
    flushSync();
    expect(sessions.closeRequest).toMatchObject({ kind: 'tab', live: 1 });
    const text = document.body.textContent ?? '';
    expect(text).toContain('This ends the local shell. Programs running in it may stop.');
    expect(text).not.toContain('SSH');
    expect(findButton(document.body, 'Close shell')).toBeTruthy();
  });

  it('a shell that already exited closes at once', async () => {
    const { tab, pane } = openLocal();
    running(pane);
    sessions.applyStatus(pane, { state: 'closed', reason: 'code 0' });
    sessions.requestClose(tab);
    expect(sessions.closeRequest).toBeNull();
    await vi.waitFor(() => expect(sessions.tabs).toHaveLength(0));
    expect(callsOf('session_close')).toHaveLength(1);
  });
});

describe('the sidebar', () => {
  it('lists a local tab with a terminal glyph, not the dot of a host', () => {
    hosts.hosts = [host('web-1')];
    const ssh = sessions.open(host('web-1'), {});
    running(sessions.activePaneOf(ssh) as Pane, 's-ssh');
    const { pane } = openLocal();
    running(pane);
    component = mount(Sidebar, { target, props: { onpalette: () => {} } });
    flushSync();
    const rows = Array.from(document.querySelectorAll('[aria-label="Live sessions"] ul .item'));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.dot')).not.toBeNull();
    expect(rows[0].querySelector('.glyph')).toBeNull();
    expect(rows[1].querySelector('.dot')).toBeNull();
    const glyph = rows[1].querySelector('.glyph');
    expect(glyph?.classList.contains('ready')).toBe(true);
    expect(glyph?.querySelector('svg')).not.toBeNull();
    expect(rows[1].getAttribute('aria-label')).toBe('Local, 1 pane, running');
    expect(rows[1].textContent).toContain('Local');
  });
});

describe('the layout', () => {
  it('saves a local pane as a local leaf and restores it as a fresh shell', async () => {
    const { tab, pane } = openLocal();
    running(pane);
    const doc = sessions.toLayoutDoc();
    expect(doc.windows[0].tabs[0].root).toEqual({
      leaf: { pane: pane.id, host_id: null, local: true },
    });
    expect(doc.windows[0].tabs[0].title).toBe(tab.title);

    // Next start: the saved layout comes back.
    sessions.tabs = [];
    sessions.activeId = null;
    answers.set('layout_load', doc as WorkspaceDoc);
    await sessions.restoreLayout();
    expect(sessions.tabs).toHaveLength(1);
    const restored = sessions.tabs[0].panes[0];
    expect(restored.id).toBe(pane.id);
    expect(restored.local).toBe(true);
    // Nothing to wait for (no credentials): it starts, it is not a "not connected" placeholder.
    expect(restored.restored).toBe(false);
    expect(restored.dead).toBe(false);
    expect(restored.status).toEqual({ state: 'connecting' });
  });
});
