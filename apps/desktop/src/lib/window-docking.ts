/** The desktop-only transport for a drag between distinct native webviews. */
import { Channel, invoke, windowLabel } from './ipc-backend';
import type { DockEdge } from './pane-tree';
import type { SessionUpdate, TabLayout } from './types';

export const POINTER_PREVIEW = 'window-dock-pointer-preview';
export const POINTER_CLEAR = 'window-dock-pointer-clear';
export const POINTER_DROP = 'window-dock-pointer-drop';

/**
 * The system drag of the native transport (ADR 0020). A window under the drag
 * hears `over`, `leave` and `drop`; the window it began in hears how it ended:
 * `release` (over nothing of Termru), `cancel`, or `dropped` (another window
 * took it).
 */
export const NATIVE_OVER = 'window-dock-native-over';
export const NATIVE_LEAVE = 'window-dock-native-leave';
export const NATIVE_DROP = 'window-dock-native-drop';
export const NATIVE_DROPPED = 'window-dock-native-dropped';
export const NATIVE_RELEASE = 'window-dock-native-release';
export const NATIVE_CANCEL = 'window-dock-native-cancel';

export type DockTransport = 'pointer' | 'native';
export type DockResult = 'pending' | 'claimed' | 'committed' | 'cancelled';
export type DockDestination = { kind: 'pane'; id: string; edge: DockEdge } | { kind: 'strip' };

export interface DockBranch {
  tab: TabLayout;
  panes: { pane_id: string; session_id: string; title: string }[];
}

export interface DockPointer {
  source: string;
  x: number;
  y: number;
  token: string | null;
}

/** Where the system drag is in a window: CSS pixels from the top left of the page. */
export interface NativeDockPoint {
  token: string;
  x: number;
  y: number;
}

export interface NativeDockToken {
  token: string;
}

const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function isDockToken(token: string | null): token is string {
  return token !== null && tokenPattern.test(token);
}

export function supportsWindowDocking(): boolean {
  return windowLabel() !== null && !/Android/i.test(navigator.userAgent);
}

let transport: Promise<DockTransport | null> | null = null;
export function dockTransport(): Promise<DockTransport | null> {
  if (!supportsWindowDocking()) return Promise.resolve(null);
  transport ??= invoke<DockTransport>('window_dock_transport').catch(() => null);
  return transport;
}

export const routeDock = (
  action: 'preview' | 'clear' | 'drop' | 'desktop',
  token?: string,
  branch?: DockBranch,
) => invoke<boolean>('window_dock_route', { action, token, branch });
export const offerDock = (token: string, branch: DockBranch) =>
  invoke<void>('window_dock_offer', { token, branch });
export const beginNativeDock = (token: string, title: string) =>
  invoke<void>('window_dock_native_begin', { token, title });
export const abortNativeDock = (token: string) =>
  invoke<void>('window_dock_native_abort', { token });
export const claimDock = (token: string) => invoke<DockBranch>('window_dock_claim', { token });
export const attachDock = (token: string, id: string, channel: Channel<SessionUpdate>) =>
  invoke<void>('window_dock_attach', { token, id, channel });
export const commitDock = (token: string) => invoke<void>('window_dock_commit', { token });
export const cancelDock = (token: string) => invoke<DockResult>('window_dock_cancel', { token });
const dockResult = (token: string) => invoke<DockResult>('window_dock_result', { token });

export async function rejectDock(token: string): Promise<void> {
  // Routed pointer drops already name their target. Native drops need to
  // establish that this webview was the actual recipient before cancelling.
  try {
    await cancelDock(token);
  } catch {
    try {
      await claimDock(token);
      await cancelDock(token);
    } catch {
      // Missing or stale transfers have no data or views to release.
    }
  }
}

export async function waitForDock(token: string): Promise<boolean> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await dockResult(token);
    if (result !== 'pending' && result !== 'claimed') return result === 'committed';
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
  }
  return (await cancelDock(token)) === 'committed';
}

/**
 * A destination subscribes before it takes ownership. The existing Channel
 * is adopted by xterm after the layout is published, so there is one replay
 * and no gap between the replay and live updates.
 */
interface PreparedChannel {
  channel: Channel<SessionUpdate>;
  take: (listener: (update: SessionUpdate) => void) => Channel<SessionUpdate>;
  discard: () => void;
  seal: () => boolean;
}

const staged = new Map<string, PreparedChannel>();
const MAX_STAGED_DATA = 2 * 1024 * 1024;

export function stageDockChannel(paneId: string): PreparedChannel {
  const buffer: SessionUpdate[] = [];
  let stagedSize = 0;
  let overflowed = false;
  let sealed = false;
  const sizeOf = (update: SessionUpdate) => (update.kind === 'data' ? update.base64.length : 1);
  const channel = new Channel<SessionUpdate>((update) => {
    const size = sizeOf(update);
    if (!sealed && stagedSize + size > MAX_STAGED_DATA) {
      overflowed = true;
      return;
    }
    buffer.push(update);
    stagedSize += size;
    // Once commit can be in flight, retain the newest output within the
    // replay budget. Earlier output can roll out, as it does in Rust's ring,
    // while later bytes and the current status still reach the new terminal.
    while (stagedSize > MAX_STAGED_DATA) {
      const firstData = buffer.findIndex((item) => item.kind === 'data');
      const [removed] = buffer.splice(Math.max(0, firstData), 1);
      stagedSize -= sizeOf(removed);
    }
  });
  const prepared: PreparedChannel = {
    channel,
    take(listener) {
      staged.delete(paneId);
      channel.onmessage = listener;
      // The handler needs the handle's channel to have been set.
      queueMicrotask(() => {
        for (const update of buffer) listener(update);
        buffer.length = 0;
      });
      return channel;
    },
    discard() {
      staged.delete(paneId);
      channel.onmessage = () => {};
      buffer.length = 0;
    },
    seal() {
      sealed = !overflowed;
      return sealed;
    },
  };
  staged.set(paneId, prepared);
  return prepared;
}

export function takeDockChannel(
  paneId: string,
  listener: (update: SessionUpdate) => void,
): Channel<SessionUpdate> | undefined {
  return staged.get(paneId)?.take(listener);
}

export function discardDockChannel(paneId: string): void {
  staged.get(paneId)?.discard();
}
