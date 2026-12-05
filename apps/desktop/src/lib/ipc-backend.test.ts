// @vitest-environment jsdom
/**
 * `listen` registers for the window it runs in: the backend addresses the
 * questions of a session (host key, authentication) to the windows that show
 * it, and a listener without a target would hear them in every window.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const tauriListen = vi.hoisted(() => vi.fn(async () => () => {}));
const tauriInvoke = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/event', () => ({ listen: tauriListen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauriInvoke, Channel: class {} }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

const { listen, readClipboardText, writeClipboardText } = await import('./ipc-backend');

type Internals = { metadata?: { currentWebview?: { label?: unknown } } };

function setWindowLabel(label: unknown): void {
  (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__ = {
    metadata: { currentWebview: { label } },
  };
}

afterEach(() => {
  delete (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;
  tauriListen.mockClear();
  tauriInvoke.mockReset();
});

/** Makes the WebView clipboard API fail, so a test sees when it is used. */
function denyWebViewClipboard() {
  const denied = vi.fn(async () => {
    throw new Error('WebView permission denied');
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: denied, writeText: denied },
  });
  return denied;
}

describe('native clipboard', () => {
  it("uses the app's own clipboard commands when the WebView clipboard API is denied", async () => {
    setWindowLabel('main');
    const denied = denyWebViewClipboard();
    tauriInvoke.mockResolvedValueOnce('native text').mockResolvedValueOnce(undefined);
    expect(await readClipboardText()).toBe('native text');
    await writeClipboardText('selected output');
    expect(tauriInvoke).toHaveBeenNthCalledWith(1, 'clipboard_read_text');
    expect(tauriInvoke).toHaveBeenNthCalledWith(2, 'clipboard_write_text', {
      text: 'selected output',
    });
    expect(denied).not.toHaveBeenCalled();
  });

  it('does not use the clipboard plugin on the desktop', async () => {
    setWindowLabel('session-1');
    tauriInvoke.mockResolvedValue('');
    await readClipboardText();
    await writeClipboardText('x');
    const commands = tauriInvoke.mock.calls.map(([command]) => command);
    expect(commands).toEqual(['clipboard_read_text', 'clipboard_write_text']);
  });

  it('answers an empty clipboard with an empty string, not an error', async () => {
    setWindowLabel('main');
    tauriInvoke.mockResolvedValueOnce('');
    await expect(readClipboardText()).resolves.toBe('');
  });

  it('reports native access errors without reading a second clipboard source', async () => {
    setWindowLabel('session-test');
    const denied = denyWebViewClipboard();
    tauriInvoke.mockRejectedValueOnce(new Error('native clipboard unavailable'));
    await expect(readClipboardText()).rejects.toThrow('native clipboard unavailable');
    tauriInvoke.mockRejectedValueOnce(new Error('native clipboard unavailable'));
    await expect(writeClipboardText('x')).rejects.toThrow('native clipboard unavailable');
    expect(denied).not.toHaveBeenCalled();
  });

  it("keeps Android on the clipboard plugin, which the app's own commands do not cover", async () => {
    setWindowLabel('main');
    const userAgent = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
    try {
      tauriInvoke.mockResolvedValueOnce('phone text').mockResolvedValueOnce(undefined);
      expect(await readClipboardText()).toBe('phone text');
      await writeClipboardText('selected output');
      expect(tauriInvoke).toHaveBeenNthCalledWith(1, 'plugin:clipboard-manager|read_text');
      expect(tauriInvoke).toHaveBeenNthCalledWith(2, 'plugin:clipboard-manager|write_text', {
        text: 'selected output',
      });
    } finally {
      userAgent.mockRestore();
    }
  });

  it('uses the WebView clipboard outside the packaged app', async () => {
    const readText = vi.fn(async () => 'browser text');
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText, writeText },
    });
    expect(await readClipboardText()).toBe('browser text');
    await writeClipboardText('copied');
    expect(writeText).toHaveBeenCalledExactlyOnceWith('copied');
    expect(tauriInvoke).not.toHaveBeenCalled();
  });
});

describe('listen', () => {
  it('listens for this window only', async () => {
    setWindowLabel('session-7');
    const handler = vi.fn();
    await listen('auth-prompt', handler);
    expect(tauriListen).toHaveBeenCalledWith('auth-prompt', handler, {
      target: { kind: 'WebviewWindow', label: 'session-7' },
    });
  });

  it('falls back to an untargeted listener outside Tauri', async () => {
    const handler = vi.fn();
    await listen('sync-applied', handler);
    expect(tauriListen).toHaveBeenCalledWith('sync-applied', handler);
  });

  it('ignores a label that is not a string', async () => {
    setWindowLabel(42);
    const handler = vi.fn();
    await listen('sync-applied', handler);
    expect(tauriListen).toHaveBeenCalledWith('sync-applied', handler);
  });
});
