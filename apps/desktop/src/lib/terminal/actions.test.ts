// @vitest-environment jsdom
/**
 * The Paste entry of the terminal context menu reads the clipboard through the
 * app's own command, and tells an empty clipboard from one that cannot be read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '../notify.svelte';
import { defaultPrefs, prefs } from '../stores/prefs.svelte';
import { answers, callsOf, failures, resetTauriMock } from '../test-support/tauri-core-mock';
import { runTerminalAction } from './actions';
import { pasteGate } from './paste.svelte';
import { pruneTerminals, registerTerminal, type TerminalHandle } from './registry';

vi.mock('@tauri-apps/api/core', () => import('../test-support/tauri-core-mock'));

type Internals = { __TAURI_INTERNALS__?: unknown };

function fakeHandle(paneId: string) {
  const pasted: string[] = [];
  const handle = {
    paneId,
    disposed: false,
    generation: 0,
    dispose: () => {},
    term: {
      paste: (text: string) => pasted.push(text),
      focus: () => {},
    },
  } as unknown as TerminalHandle;
  registerTerminal(handle);
  return { handle, pasted };
}

const settle = () => new Promise<void>((done) => setTimeout(done, 0));

beforeEach(() => {
  (globalThis as Internals).__TAURI_INTERNALS__ = {
    metadata: { currentWebview: { label: 'main' } },
  };
  pruneTerminals(new Set());
  pasteGate.pending = null;
  resetTauriMock();
  notices.reset();
  prefs.prefs = defaultPrefs();
});

afterEach(() => {
  delete (globalThis as Internals).__TAURI_INTERNALS__;
  pruneTerminals(new Set());
  notices.reset();
});

describe('the Paste menu action', () => {
  it('pastes the text of the clipboard command', async () => {
    const { pasted } = fakeHandle('pane-1');
    answers.set('clipboard_read_text', 'ls -la');
    await runTerminalAction('paste', 'pane-1');
    expect(callsOf('clipboard_read_text')).toHaveLength(1);
    expect(pasted).toEqual(['ls -la']);
    expect(notices.visible).toHaveLength(0);
  });

  it('does nothing, and shows no error, when the clipboard is empty', async () => {
    const { pasted } = fakeHandle('pane-1');
    answers.set('clipboard_read_text', '');
    await runTerminalAction('paste', 'pane-1');
    expect(callsOf('clipboard_read_text')).toHaveLength(1);
    expect(pasted).toEqual([]);
    expect(pasteGate.pending).toBeNull();
    expect(notices.visible).toHaveLength(0);
  });

  it('shows the error when the clipboard could not be read', async () => {
    const { pasted } = fakeHandle('pane-1');
    failures.set('clipboard_read_text', 'The clipboard did not answer in time');
    await runTerminalAction('paste', 'pane-1');
    expect(pasted).toEqual([]);
    expect(notices.visible.map((notice) => notice.key)).toEqual(['clipboard.read-failed']);
    expect(notices.visible[0].kind).toBe('error');
  });

  it('does not paste a delayed read into a replacement connection', async () => {
    const { handle, pasted } = fakeHandle('pane-1');
    let resolve: (text: string) => void = () => {};
    answers.set(
      'clipboard_read_text',
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const action = runTerminalAction('paste', 'pane-1');
    await vi.waitFor(() => expect(callsOf('clipboard_read_text')).toHaveLength(1));
    handle.generation++;
    resolve('must not reach another connection');
    await action;
    await settle();
    expect(pasted).toEqual([]);
    expect(pasteGate.pending).toBeNull();
    expect(notices.visible).toHaveLength(0);
  });
});
