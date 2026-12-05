/**
 * The one place the frontend touches Tauri.
 *
 * Every Tauri call of the app (commands, channels, events, the window, the
 * file dialog) goes through this seam, so the backend can be swapped. In
 * production it is the real Tauri API. In a dev server opened with
 * `?mock` (for example `http://127.0.0.1:1420/?mock#hosts`) it is the
 * in-memory fake of `dev/mock-ipc.ts`, which lets the whole UI run in a
 * plain browser with realistic data.
 *
 * The mock is loaded by a dynamic import behind `import.meta.env.DEV`:
 * Vite replaces that constant with `false` in a production build, the
 * branch is dropped, and neither the mock nor its fixtures reach the
 * bundle (`scripts/check-no-mock-in-dist.sh` greps the build output).
 *
 * The exports are thin functions (and a lazy `Channel`) instead of eager
 * re-exports on purpose: a test that mocks only part of
 * `@tauri-apps/api/core` must still be able to load this module.
 */

import { Channel as TauriChannel, invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { InvokeArgs } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';
import type { EventCallback, UnlistenFn } from '@tauri-apps/api/event';
import { open as tauriOpen, save as tauriSave } from '@tauri-apps/plugin-dialog';
import { openUrl as tauriOpenUrl } from '@tauri-apps/plugin-opener';

export type { EventCallback, InvokeArgs, UnlistenFn };

/** The window operations the app uses (the title bar controls). */
export interface WindowHandle {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  /**
   * Runs `handler` when the window is asked to close; `preventDefault()` on
   * the event keeps it open. Resolves to the function that removes it.
   */
  onCloseRequested(handler: (event: { preventDefault(): void }) => void): Promise<() => void>;
}

/** The options of the single-file picker. */
export interface OpenFileOptions {
  title?: string;
}

/** The options of the multi-file picker (uploads). */
export interface OpenFilesOptions {
  title?: string;
}

/** The options of the save dialog (the destination of a download). */
export interface SaveFileOptions {
  title?: string;
  /** The file name the dialog starts with (the file's own name). */
  defaultName?: string;
}

/** Files dropped on the window from the system: where, and what. */
export interface FileDrop {
  /** Absolute local paths (files and folders). */
  paths: string[];
  /** CSS pixels from the top left of the window. */
  x: number;
  y: number;
}

/** What `dev/mock-ipc.ts` provides; it mirrors the exports below. */
export type MockBackend = typeof import('./dev/mock-ipc');

/**
 * The fake backend, only when this is a dev server and the URL asks for it.
 * `import.meta.env.DEV` is the first operand so a production build folds
 * the whole expression to `null` and drops the dynamic import.
 */
const mock: MockBackend | null =
  import.meta.env.DEV &&
  typeof location !== 'undefined' &&
  new URLSearchParams(location.search).has('mock')
    ? await import('./dev/mock-ipc')
    : null;

/** Calls a backend command (a Tauri command, or its mock). */
export function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  return mock ? mock.invoke<T>(cmd, args) : tauriInvoke<T>(cmd, args);
}

/** True in the Android build, whose clipboard is the plugin's (the desktop one is Termru's own). */
function isAndroid(): boolean {
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

/**
 * The text on the OS clipboard in a packaged app; WebView clipboard
 * permissions differ by platform. An empty clipboard, or one that holds
 * something other than text, is an empty string; a clipboard that cannot be
 * reached rejects.
 *
 * The desktop app reads through its own command, not the clipboard plugin:
 * on GNOME's Wayland the plugin (arboard) goes through XWayland, which only
 * answers a focused X11 client, so the read always failed.
 */
export async function readClipboardText(): Promise<string> {
  if (!mock && windowLabel() !== null) {
    return tauriInvoke<string>(
      isAndroid() ? 'plugin:clipboard-manager|read_text' : 'clipboard_read_text',
    );
  }
  return navigator.clipboard.readText();
}

/** Plain text only: no clipboard images, HTML, or implicit background reads. */
export async function writeClipboardText(text: string): Promise<void> {
  if (!mock && windowLabel() !== null) {
    await tauriInvoke<void>(
      isAndroid() ? 'plugin:clipboard-manager|write_text' : 'clipboard_write_text',
      { text },
    );
    return;
  }
  await navigator.clipboard.writeText(text);
}

/**
 * A stream from the backend (Tauri's `Channel`, or its mock). It is passed
 * to a command as an argument; `onmessage` receives the updates.
 *
 * The constructor resolves the implementation when it runs, not when this
 * module loads.
 */
export type Channel<T = unknown> = TauriChannel<T>;
export const Channel = class BackendChannel<T> {
  constructor(onmessage?: (response: T) => void) {
    // A constructor that returns an object hands that object to `new`.
    return mock
      ? (new mock.Channel<T>(onmessage) as unknown as TauriChannel<T>)
      : new TauriChannel<T>(onmessage);
  }
} as unknown as new <T = unknown>(onmessage?: (response: T) => void) => TauriChannel<T>;

/**
 * The label of the window this script runs in, as Tauri's own
 * `getCurrentWebviewWindow()` reads it; `null` outside Tauri (tests).
 */
export function windowLabel(): string | null {
  const internals = (
    globalThis as {
      __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: unknown } } };
    }
  ).__TAURI_INTERNALS__;
  const label = internals?.metadata?.currentWebview?.label;
  return typeof label === 'string' ? label : null;
}

/**
 * Subscribes to a backend event; resolves to the function that unsubscribes.
 *
 * The listener is registered for **this window**. A listener without a
 * target hears every event, also the ones the backend addresses to one
 * window — and then each window would show the dialog of a question that
 * belongs to another window's session. Events the backend broadcasts reach
 * a window-scoped listener as well.
 */
export function listen<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  if (mock) return mock.listen<T>(event, handler);
  const label = windowLabel();
  return label
    ? tauriListen<T>(event, handler, { target: { kind: 'WebviewWindow', label } })
    : tauriListen<T>(event, handler);
}

/** Opens the native file picker for one file; `null` when cancelled. */
export function openFile(options: OpenFileOptions = {}): Promise<string | null> {
  if (mock) return mock.openFile(options);
  return tauriOpen({ multiple: false, directory: false, title: options.title });
}

/** Opens the native picker for several files; an empty list when cancelled. */
export async function openFiles(options: OpenFilesOptions = {}): Promise<string[]> {
  if (mock) return mock.openFiles(options);
  const picked = await tauriOpen({ multiple: true, directory: false, title: options.title });
  return Array.isArray(picked) ? picked : picked ? [picked] : [];
}

/** Opens the native save dialog; `null` when cancelled. */
export function saveFile(options: SaveFileOptions = {}): Promise<string | null> {
  if (mock) return mock.saveFile(options);
  return tauriSave({ title: options.title, defaultPath: options.defaultName });
}

/**
 * Calls `handler` while files are dragged over the window (`hover`, with the
 * position, to light up the pane under it), when they leave (`leave`) and
 * when they are dropped (`drop`, with their paths). Resolves to the function
 * that stops listening. The positions are CSS pixels.
 */
export async function onFileDrag(handlers: {
  hover: (x: number, y: number) => void;
  leave: () => void;
  drop: (drop: FileDrop) => void;
}): Promise<() => void> {
  if (mock) return mock.onFileDrag(handlers);
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  const scale = (): number => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);
  return getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === 'leave') {
      handlers.leave();
      return;
    }
    // The position is in physical pixels.
    const x = payload.position.x / scale();
    const y = payload.position.y / scale();
    if (payload.type === 'drop') handlers.drop({ paths: payload.paths, x, y });
    else handlers.hover(x, y);
  });
}

/**
 * Opens an address in the system browser (the opener plugin). The backend's
 * capability limits it to http, https and mailto: anything else is refused
 * there, whatever this function is asked for. Rejects when it cannot open.
 */
export function openUrl(url: string): Promise<void> {
  if (mock) return mock.openUrl(url);
  return tauriOpenUrl(url);
}

/**
 * The current window. Loaded on demand so tests and non-Tauri builds never
 * touch the window API.
 */
export async function currentWindow(): Promise<WindowHandle> {
  if (mock) return mock.currentWindow();
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}
