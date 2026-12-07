<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { DockEdge } from '../pane-tree';
  import { dockTargets, moveToNewTab, paneSource } from '../dock-entries';
  import { listen } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import {
    beginOutsideTransfer,
    moveToNewWindow,
    type NativeOutcome,
    type OutsideTransfer,
  } from '../outside-transfer';
  import { presence } from '../presence.svelte';
  import { dockUi } from '../stores/dock-ui.svelte';
  import { errorMessage } from '../stores/hosts.svelte';
  import { sessions, type DockSource } from '../stores/sessions.svelte';
  import { getTerminal } from '../terminal/registry';
  import { paneTone, tabHealth, type StatusTone } from '../terminal/session-view';
  import {
    cancelDock,
    dockTransport,
    isDockToken,
    NATIVE_CANCEL,
    NATIVE_DROP,
    NATIVE_DROPPED,
    NATIVE_LEAVE,
    NATIVE_OVER,
    NATIVE_RELEASE,
    POINTER_CLEAR,
    POINTER_DROP,
    POINTER_PREVIEW,
    rejectDock,
    routeDock,
    waitForDock,
    type DockDestination,
    type DockPointer,
    type DockTransport,
    type NativeDockPoint,
    type NativeDockToken,
  } from '../window-docking';
  import SessionDialog from './SessionDialog.svelte';

  /**
   * Moving tabs and panes with the pointer.
   *
   * A tab (the whole tab, not its close button) and a pane header are the
   * handles. A press that moves 5 px picks the tab or pane up: the page
   * captures the pointer, the source dims, a chip with its name follows the
   * pointer, and one preview shows what a release would do. It glides from
   * zone to zone, fades in on the first and out on the last:
   *
   * - a pane of the page: the half of it next to the nearest edge (anywhere in
   *   the pane); the dragged terminal docks there, beside that pane;
   * - the tab strip: a marker between two tabs. A tab goes there (it
   *   reorders), a pane of a split becomes a tab of its own at that place;
   * - another tab, held for 400 ms: it opens, so its panes can be targets.
   *
   * Every platform uses the same pointer events (no HTML5 drag and drop: it
   * does not work in WebKitGTK on Wayland). A drag that leaves the window
   * continues in `window-docking.ts` (pointer transport) or `outside-transfer.ts`
   * (native transport). Escape and a window blur cancel; the layout changes
   * only on release. The keyboard has the same moves in the Move… dialog
   * (`dock-entries.ts`), opened from a menu.
   *
   * On the native transport (Wayland) the drag that left the window becomes a
   * system drag (GTK, ADR 0020) and the page gets no more pointer events: that
   * is not a cancel. The host then tells every window where the drag is: the
   * windows under it show the same preview from `window-dock-native-over`, and
   * a drop is taken from `window-dock-native-drop`. The window the drag began
   * in hears how it ended. Coming back over it, the drag is shown and dropped
   * from the same events.
   */
  let { scope, stacked }: { scope: HTMLElement | undefined; stacked: boolean } = $props();

  interface Drag {
    source: DockSource;
    pointerId: number;
    pointerType: string;
    x: number;
    y: number;
    originalTab: string | null;
    revealedTab: string | null;
    label: string;
    tone: StatusTone;
    started: boolean;
    /** Set while the pointer is outside the window on the native transport. */
    outside: OutsideTransfer | null;
  }

  interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  /**
   * Where a release would put the drag: beside a pane (`box` is the half of it
   * that the dragged terminal takes), or at a place of the tab strip (`index` is
   * the number of tabs in front of it, `box` the marker between two tabs).
   */
  type Zone =
    | { kind: 'pane'; id: string; edge: DockEdge; box: Box }
    | { kind: 'strip'; index: number; box: Box };

  /** How far the pointer moves before a press becomes a drag. */
  const THRESHOLD = 5;
  /** How long another tab is held before it opens. */
  const REVEAL_MS = 400;
  /** The preview is drawn this far inside the half it shows. */
  const INSET = 4;
  /** The width of the marker between two tabs. */
  const MARKER = 3;
  /** The chip is drawn this far right of and below the pointer. */
  const CHIP_OFFSET = 14;

  const edges: { value: DockEdge; label: string }[] = [
    { value: 'left', label: 'Left' },
    { value: 'right', label: 'Right' },
    { value: 'top', label: 'Above' },
    { value: 'bottom', label: 'Below' },
  ];

  let drag: Drag | null = null;
  let frame = 0;
  let position = { x: 0, y: 0 };
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hoverTab: string | null = null;
  let suppressClick = false;
  let transport: DockTransport | null = null;
  let remoteSource: string | null = null;
  /** The drag of this window, when a system drag that began here is over it again. */
  let remoteCurrent: Drag | null = null;
  let remoteFrame = 0;
  let remotePosition = { x: 0, y: 0 };
  let hintSent = false;
  let hintInFlight = false;

  /** The target of the pointer now; the preview keeps the last one while it fades out. */
  let zone = $state.raw<Zone | null>(null);
  let lastZone = $state.raw<Zone | null>(null);
  const preview = presence(() => zone !== null);
  const previewZone = $derived(zone ?? lastZone);

  /** The chip under the pointer, with the same exit as the preview. */
  let ghost = $state.raw<{ label: string; tone: StatusTone } | null>(null);
  let lastGhost = $state.raw<{ label: string; tone: StatusTone } | null>(null);
  const chip = presence(() => ghost !== null);
  const chipView = $derived(ghost ?? lastGhost);
  let ghostElement = $state<HTMLElement>();

  let landing = $state<string | null>(null);
  let landingTimer: ReturnType<typeof setTimeout> | undefined;

  let targetId = $state('');
  let side = $state<DockEdge>('bottom');
  const targets = $derived(dockUi.choosing ? dockTargets(dockUi.choosing) : []);

  const isHorizontal = (edge: DockEdge) => edge === 'left' || edge === 'right';
  const edgeAllowed = (edge: DockEdge) => !stacked || !isHorizontal(edge);
  const canSubmit = $derived(targets.some((entry) => entry.id === targetId) && edgeAllowed(side));

  // A new Move… dialog starts at the first destination, below it.
  $effect(() => {
    if (!dockUi.choosing) return;
    untrack(() => {
      targetId = targets[0]?.id ?? '';
      side = 'bottom';
    });
  });

  function sourceOf(handle: HTMLElement): DockSource | null {
    const paneId = handle.dataset.paneDrag;
    if (paneId) {
      const tab = sessions.tabOfPane(paneId);
      return tab && !tab.zoomedPaneId ? paneSource(paneId) : null;
    }
    const tabId = handle.dataset.tabDrag;
    return sessions.tabs.some((entry) => entry.id === tabId) && tabId ? { tabId } : null;
  }

  function sourceExists(source: DockSource): boolean {
    const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
    return !!tab && (!source.paneId || tab.panes.some((pane) => pane.id === source.paneId));
  }

  /** The name and the state dot of the chip. */
  function describe(source: DockSource): { label: string; tone: StatusTone } {
    const pane = source.paneId ? sessions.paneById(source.paneId) : null;
    if (pane) return { label: pane.title, tone: paneTone(pane) };
    const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
    return tab ? { label: tab.title, tone: tabHealth(tab).tone } : { label: 'Tab', tone: 'idle' };
  }

  function fromPage(event: Event, selector: string): HTMLElement | null {
    const element =
      event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
    return element && scope?.contains(element) ? element : null;
  }

  function start(event: PointerEvent): void {
    // A press while a system drag is believed to go on: the system does not
    // give presses to the page during a drag, so that drag is over.
    if (drag?.outside?.native) stop();
    if (event.button !== 0 || event.isPrimary === false || drag || dockUi.choosing) return;
    suppressClick = false;
    const handle = fromPage(event, '[data-pane-drag], [data-tab-drag]');
    if (!handle) return;
    // The buttons of a header, the close button of a tab and a name field keep their presses.
    const control = (event.target as Element).closest('[data-no-drag], input, select, textarea');
    if (control && handle.contains(control)) return;
    const source = sourceOf(handle);
    if (!source) return;
    drag = {
      source,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX,
      y: event.clientY,
      originalTab: sessions.activeId,
      revealedTab: null,
      ...describe(source),
      started: false,
      outside: null,
    };
  }

  function clearHover(): void {
    clearTimeout(hoverTimer);
    hoverTab = null;
  }

  function hoverDestination(id: string | null, source: DockSource): void {
    if (hoverTab === id) return;
    clearHover();
    if (!id || id === sessions.activeId) return;
    const tab = sessions.tabs.find((entry) => entry.id === id);
    if (
      !tab ||
      tab.zoomedPaneId ||
      !tab.panes.some((pane) => sessions.canDock(source, pane.id, true))
    )
      return;
    hoverTab = id;
    hoverTimer = setTimeout(() => {
      if (drag && sourceExists(source)) {
        drag.revealedTab = id;
        sessions.setActive(id);
      }
    }, REVEAL_MS);
  }

  function rectStyle(box: Box): string {
    return `left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px`;
  }

  function sameZone(a: Zone | null, b: Zone | null): boolean {
    if (!a || !b) return a === b;
    return (
      a.kind === b.kind &&
      a.box.x === b.box.x &&
      a.box.y === b.box.y &&
      a.box.width === b.box.width &&
      a.box.height === b.box.height
    );
  }

  function setZone(next: Zone | null): void {
    if (sameZone(zone, next)) return;
    zone = next;
    if (next) lastZone = next;
  }

  /** The marker between two tabs, for the place `index` of the strip. */
  function stripZone(strip: HTMLElement, x: number, current: Drag | null): Zone | null {
    const tabs = Array.from(strip.querySelectorAll<HTMLElement>('[data-dock-tab]'));
    if (tabs.length === 0) return null;
    const boxes = tabs.map((tab) => tab.getBoundingClientRect());
    // A drop from another window is added at the end of the strip.
    let index = tabs.length;
    if (current) {
      const whole = !current.source.paneId;
      if (!whole && !sessions.canExtractPane(current.source, true)) return null;
      const found = boxes.findIndex((box) => x < (box.left + box.right) / 2);
      if (found >= 0) index = found;
      if (whole) {
        // In front of itself or behind itself: the tab would not move.
        const from = tabs.findIndex((tab) => tab.dataset.dockTab === current.source.tabId);
        if (from < 0 || index === from || index === from + 1) return null;
      }
    } else if (!sessions.canReceiveWindowDock({ kind: 'strip' })) return null;

    const list = tabs[0].parentElement?.getBoundingClientRect() ?? strip.getBoundingClientRect();
    const between =
      index === 0
        ? boxes[0].left
        : index === tabs.length
          ? boxes[index - 1].right
          : (boxes[index - 1].right + boxes[index].left) / 2;
    const row = boxes[Math.min(index, tabs.length - 1)];
    const left = Math.max(list.left, Math.min(between - MARKER / 2, list.right - MARKER));
    return {
      kind: 'strip',
      index,
      box: { x: Math.round(left), y: Math.round(row.top), width: MARKER, height: row.height },
    };
  }

  function paneZone(element: HTMLElement, x: number, y: number, current: Drag | null): Zone | null {
    const id = element.dataset.paneId;
    const box = element.getBoundingClientRect();
    if (!id || box.width <= 0 || box.height <= 0) return null;
    const left = (x - box.left) / box.width;
    const top = (y - box.top) / box.height;
    // The nearest edge, anywhere in the pane: the diagonals divide it in four.
    const candidates = [
      { edge: 'left', distance: left },
      { edge: 'right', distance: 1 - left },
      { edge: 'top', distance: top },
      { edge: 'bottom', distance: 1 - top },
    ] as const;
    const { edge } = candidates
      .filter((entry) => edgeAllowed(entry.edge))
      .reduce((best, entry) => (entry.distance < best.distance ? entry : best));
    if (
      current
        ? !sessions.canDock(current.source, id, true)
        : !sessions.canReceiveWindowDock({ kind: 'pane', id, edge })
    )
      return null;
    const width = isHorizontal(edge) ? box.width / 2 : box.width;
    const height = isHorizontal(edge) ? box.height : box.height / 2;
    const from = {
      x: box.x + (edge === 'right' ? width : 0),
      y: box.y + (edge === 'bottom' ? height : 0),
    };
    return {
      kind: 'pane',
      id,
      edge,
      box: {
        x: Math.round(from.x + INSET),
        y: Math.round(from.y + INSET),
        width: Math.round(width - 2 * INSET),
        height: Math.round(height - 2 * INSET),
      },
    };
  }

  function dropAt(x: number, y: number, current: Drag | null): Zone | null {
    const hit = document.elementFromPoint?.(x, y);
    if (!hit || !scope?.contains(hit)) {
      clearHover();
      return null;
    }
    const tabId = hit.closest<HTMLElement>('[data-dock-tab]')?.dataset.dockTab;
    if (current && tabId) hoverDestination(tabId, current.source);
    else clearHover();
    const strip = hit.closest<HTMLElement>('[data-dock-strip]');
    if (strip) return stripZone(strip, x, current);
    const pane = hit.closest<HTMLElement>('[data-pane-id]');
    return pane ? paneZone(pane, x, y, current) : null;
  }

  function outsideWindow(x: number, y: number): boolean {
    return x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight;
  }

  /** Pointer transport: the windows of Termru under the pointer show where it would land. */
  function previewRemote(current: Drag): void {
    if (transport !== 'pointer' || !sessions.canMoveAcrossWindows(current.source)) return;
    if (!outsideWindow(position.x, position.y)) {
      if (hintSent) void routeDock('clear').catch(() => {});
      hintSent = false;
      return;
    }
    if (hintInFlight) return;
    hintSent = true;
    hintInFlight = true;
    void routeDock('preview')
      .catch(() => {})
      .finally(() => {
        hintInFlight = false;
        if (!hintSent) void routeDock('clear').catch(() => {});
      });
  }

  /** Native transport: leaving the window hands the drag to `outside-transfer.ts`. */
  function trackOutside(current: Drag): void {
    if (transport !== 'native') return;
    const outside = outsideWindow(position.x, position.y);
    if (outside && !current.outside) {
      current.outside = beginOutsideTransfer(current.source, {
        title: current.label,
        started: () => {
          if (drag === current) nativeStarted(current);
        },
        ended: () => {
          if (drag === current) stop();
        },
      });
    } else if (!outside && current.outside && !current.outside.native) {
      current.outside.cancel();
      current.outside = null;
    }
  }

  /** The system draws the chip and owns the pointer from here: the page lets go of it. */
  function nativeStarted(current: Drag): void {
    ghost = null;
    if (scope?.hasPointerCapture?.(current.pointerId))
      scope.releasePointerCapture(current.pointerId);
  }

  function placeChip(): void {
    ghostElement?.style.setProperty(
      'transform',
      `translate3d(${position.x + CHIP_OFFSET}px, ${position.y + CHIP_OFFSET}px, 0)`,
    );
  }

  // The chip appears where the pointer is.
  $effect(() => {
    if (ghostElement) placeChip();
  });

  function begin(current: Drag, event: PointerEvent): void {
    current.started = true;
    dockUi.status = '';
    dockUi.dragging = current.source;
    ghost = lastGhost = { label: current.label, tone: current.tone };
    document.documentElement.dataset.dockDrag = '';
    scope?.setPointerCapture?.(event.pointerId);
  }

  function move(event: PointerEvent): void {
    const current = drag;
    if (!current || event.pointerId !== current.pointerId) return;
    if (current.outside?.native) return;
    if (!sourceExists(current.source)) {
      stop();
      return;
    }
    if (!current.started) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < THRESHOLD) return;
      begin(current, event);
    }
    event.preventDefault();
    position = { x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (drag !== current) return;
      placeChip();
      setZone(dropAt(position.x, position.y, current));
      if (current.pointerType !== 'touch') {
        previewRemote(current);
        trackOutside(current);
      }
    });
  }

  function stop(restore = true): void {
    const previous = drag;
    drag = null;
    setZone(null);
    ghost = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    clearHover();
    if (hintSent) void routeDock('clear').catch(() => {});
    hintSent = false;
    if (!previous) return;
    previous.outside?.cancel();
    previous.outside = null;
    dockUi.dragging = null;
    delete document.documentElement.dataset.dockDrag;
    if (previous.started) suppressClick = true;
    if (scope?.hasPointerCapture?.(previous.pointerId))
      scope.releasePointerCapture(previous.pointerId);
    if (restore) restoreTab(previous);
  }

  function restoreTab(previous: Drag): void {
    if (previous.revealedTab === sessions.activeId && previous.originalTab) {
      sessions.setActive(previous.originalTab);
    }
  }

  /** How long the tabs take to make room: the dock motion, none when motion is reduced. */
  function motionMs(): number {
    const value = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--motion-dock'),
    );
    return Number.isFinite(value) ? value : 0;
  }

  function measureTabs(): Map<string, number> {
    const tabs = Array.from(scope?.querySelectorAll<HTMLElement>('[data-dock-tab]') ?? []);
    return new Map(
      tabs.map((tab) => [tab.dataset.dockTab ?? '', tab.getBoundingClientRect().left]),
    );
  }

  /**
   * The tabs that changed place slide from where they were; a tab that is new
   * grows in. `moved` (the tab that was dragged) lands where it was dropped.
   * Called once the layout has changed and the DOM has caught up.
   */
  function slideTabs(before: Map<string, number>, moved: string): void {
    const duration = motionMs();
    if (duration <= 0) return;
    const easing =
      getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim() ||
      'ease-out';
    for (const tab of Array.from(scope?.querySelectorAll<HTMLElement>('[data-dock-tab]') ?? [])) {
      if (typeof tab.animate !== 'function') continue;
      const id = tab.dataset.dockTab ?? '';
      const from = before.get(id);
      if (from === undefined) {
        tab.animate(
          [
            { opacity: 0, transform: 'scale(0.92)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration, easing },
        );
        continue;
      }
      const shift = from - tab.getBoundingClientRect().left;
      if (id === moved || Math.abs(shift) < 1) continue;
      tab.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], {
        duration,
        easing,
      });
    }
  }

  function panesOf(ids: ReadonlySet<string>): HTMLElement[] {
    return Array.from(scope?.querySelectorAll<HTMLElement>('[data-pane-id]') ?? []).filter((pane) =>
      ids.has(pane.dataset.paneId ?? ''),
    );
  }

  function focusPane(id: string | null | undefined): void {
    const handle = id ? getTerminal(id) : undefined;
    if (handle && !handle.disposed) handle.term.focus();
  }

  async function commit(
    source: DockSource,
    id: string,
    edge: DockEdge,
    keyboard: boolean,
  ): Promise<boolean> {
    const movedPanes = new Set(
      source.paneId
        ? [source.paneId]
        : sessions.tabs.find((tab) => tab.id === source.tabId)?.panes.map((pane) => pane.id),
    );
    const before = measureTabs();
    if (!edgeAllowed(edge) || !sessions.dock(source, id, edge)) return false;
    dockUi.status = source.paneId ? 'Pane moved' : 'Tab moved';
    const movedId = sessions.active?.activePaneId;
    if (keyboard) dockUi.choosing = null;
    landing = null;
    clearTimeout(landingTimer);
    await tick();
    slideTabs(before, '');
    showLanding(panesOf(movedPanes));
    if (keyboard) focusPane(movedId);
    return true;
  }

  function showLanding(panes: HTMLElement[]): void {
    const boxes = panes
      .map((pane) => pane.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    if (boxes.length === 0) return;
    const left = Math.min(...boxes.map((box) => box.left));
    const top = Math.min(...boxes.map((box) => box.top));
    const right = Math.max(...boxes.map((box) => box.right));
    const bottom = Math.max(...boxes.map((box) => box.bottom));
    landing = rectStyle({ x: left, y: top, width: right - left, height: bottom - top });
    landingTimer = setTimeout(() => {
      landing = null;
    }, 220);
  }

  function commitLocal(current: Drag, final: Zone): void {
    const { source } = current;
    if (final.kind === 'pane') {
      void commit(source, final.id, final.edge, false).then((moved) => {
        if (!moved) restoreTab(current);
      });
      return;
    }
    const before = measureTabs();
    if (!source.paneId) {
      const from = sessions.tabs.findIndex((tab) => tab.id === source.tabId);
      sessions.reorder(from, final.index > from ? final.index - 1 : final.index);
      dockUi.status = 'Tab moved';
      void tick().then(() => slideTabs(before, source.tabId));
    } else if (sessions.extractPane(source, sessions.tabs[final.index]?.id ?? '')) {
      dockUi.status = 'Pane moved to a new tab';
      void tick().then(() => {
        slideTabs(before, '');
        showLanding(panesOf(new Set([source.paneId ?? ''])));
      });
    }
  }

  async function finishPointerDrop(source: DockSource): Promise<void> {
    const move = sessions.holdWindowDock(source);
    if (!move) return;
    const token = crypto.randomUUID();
    let committed = false;
    try {
      if (await routeDock('drop', token, move.branch)) committed = await waitForDock(token);
      else await cancelDock(token);
    } catch (error) {
      committed = (await cancelDock(token).catch(() => 'cancelled')) === 'committed';
      if (!committed)
        notify({ key: 'session.move-failed', values: { detail: errorMessage(error) } });
    } finally {
      move.finish(committed);
    }
  }

  function finish(event: PointerEvent): void {
    const current = drag;
    if (!current || event.pointerId !== current.pointerId) return;
    // The system drag has the pointer; the host says how it ends.
    if (current.outside?.native) return;
    if (!current.started) {
      stop(false);
      return;
    }
    const final = dropAt(event.clientX, event.clientY, current);
    const released = event.pointerType !== 'touch' && outsideWindow(event.clientX, event.clientY);
    const tearOff = !final && released && transport === 'native';
    // A release outside belongs to the transfer; `stop` must not cancel it.
    // Without one (the pointer was never seen outside) the terminal is torn off.
    const transfer = tearOff ? current.outside : null;
    if (tearOff) current.outside = null;
    stop(final?.kind !== 'pane');
    if (final) commitLocal(current, final);
    else if (tearOff) void (transfer ? transfer.release() : moveToNewWindow(current.source));
    else if (released && transport === 'pointer') void finishPointerDrop(current.source);
  }

  /** A cancelled pointer while the system takes the drag over is not a cancel of the drag. */
  function cancel(event: PointerEvent): void {
    if (drag?.pointerId === event.pointerId && !drag.outside?.active) stop();
  }

  function lostCapture(event: PointerEvent): void {
    if (event.target === scope) cancel(event);
  }

  function escape(event: KeyboardEvent): void {
    if (drag && event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    }
  }

  /**
   * A drag from another window: the preview and the drop, with no chip of
   * ours. `current` is the drag of this window when the system drag that began
   * here is over it again: the zones are the ones of an in-window drag.
   */
  function queueRemotePreview(
    x: number,
    y: number,
    source: string,
    current: Drag | null = null,
  ): void {
    remotePosition = { x, y };
    remoteSource = source;
    remoteCurrent = current;
    if (remoteFrame) cancelAnimationFrame(remoteFrame);
    remoteFrame = requestAnimationFrame(() => {
      remoteFrame = 0;
      if (remoteCurrent && drag !== remoteCurrent) return;
      setZone(dropAt(remotePosition.x, remotePosition.y, remoteCurrent));
    });
  }

  function clearRemote(source?: string): void {
    if (source && remoteSource !== source) return;
    if (remoteFrame) cancelAnimationFrame(remoteFrame);
    remoteFrame = 0;
    remoteSource = null;
    remoteCurrent = null;
    // The pointer of a drag of this window owns the preview, unless the system has it.
    if (!drag || drag.outside?.native) setZone(null);
    clearHover();
  }

  /** The system drag of this window, when it is the one `token` names. */
  function ownTransfer(token: string): { current: Drag; outside: OutsideTransfer } | null {
    const current = drag;
    const outside = current?.outside;
    return current && outside?.active && outside.token === token ? { current, outside } : null;
  }

  function nativeOver({ token, x, y }: NativeDockPoint): void {
    if (!isDockToken(token)) return;
    const own = ownTransfer(token);
    if (own) queueRemotePreview(x, y, token, own.current);
    else if (!drag && !dockUi.choosing) queueRemotePreview(x, y, token);
  }

  function nativeDrop({ token, x, y }: NativeDockPoint): void {
    if (!isDockToken(token)) return;
    clearRemote(token);
    const own = ownTransfer(token);
    if (own) void dropOnSource(own.current, own.outside, x, y);
    else void acceptRemote(token, dockUi.choosing ? null : dropAt(x, y, null));
  }

  /** The system drag that began here was dropped here: a move inside the window, or nothing. */
  async function dropOnSource(
    current: Drag,
    outside: OutsideTransfer,
    x: number,
    y: number,
  ): Promise<void> {
    const final = dropAt(x, y, current);
    if (!(await outside.dropHere()) || drag !== current) return;
    stop(final?.kind !== 'pane');
    if (final) commitLocal(current, final);
  }

  function nativeEnd(outcome: NativeOutcome, { token }: NativeDockToken): void {
    const outside = drag?.outside;
    if (isDockToken(token) && outside?.token === token) void outside.settle(outcome);
  }

  async function acceptRemote(token: string, final: Zone | null): Promise<void> {
    if (!final) {
      await rejectDock(token);
      return;
    }
    const destination: DockDestination =
      final.kind === 'pane' ? { kind: 'pane', id: final.id, edge: final.edge } : { kind: 'strip' };
    const moved = await sessions.receiveWindowDock(token, destination);
    if (!moved) return;
    dockUi.status = moved.length === 1 ? 'Pane moved here' : 'Tab moved here';
    await tick();
    showLanding(panesOf(new Set(moved)));
  }

  /** After a click that ended a drag: it must not also press what is under the pointer. */
  function click(event: MouseEvent): void {
    if (suppressClick && event.detail > 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  async function extractWithKeyboard(): Promise<void> {
    const source = dockUi.choosing;
    if (!source || !moveToNewTab(source)) return;
    dockUi.choosing = null;
    await tick();
    focusPane(source.paneId);
  }

  function confirm(event: SubmitEvent): void {
    event.preventDefault();
    if (dockUi.choosing && canSubmit) void commit(dockUi.choosing, targetId, side, true);
  }

  $effect(() => {
    if (!scope) return;
    const page = scope;
    const stops: (() => void)[] = [];
    let disposed = false;
    void dockTransport().then((value) => {
      if (disposed) return;
      transport = value;
      const subscribe = (cancel: Promise<() => void>) =>
        void cancel
          .then((unlisten) => (disposed ? unlisten() : stops.push(unlisten)))
          .catch(() => {});
      if (value === 'native') {
        subscribe(listen<NativeDockPoint>(NATIVE_OVER, ({ payload }) => nativeOver(payload)));
        subscribe(
          listen<NativeDockToken>(NATIVE_LEAVE, ({ payload }) => clearRemote(payload.token)),
        );
        subscribe(listen<NativeDockPoint>(NATIVE_DROP, ({ payload }) => nativeDrop(payload)));
        subscribe(
          listen<NativeDockToken>(NATIVE_RELEASE, ({ payload }) => nativeEnd('release', payload)),
        );
        subscribe(
          listen<NativeDockToken>(NATIVE_CANCEL, ({ payload }) => nativeEnd('cancel', payload)),
        );
        subscribe(
          listen<NativeDockToken>(NATIVE_DROPPED, ({ payload }) => nativeEnd('dropped', payload)),
        );
      }
      if (value !== 'pointer') return;
      subscribe(
        listen<DockPointer>(POINTER_PREVIEW, ({ payload }) => {
          if (!drag && !dockUi.choosing) queueRemotePreview(payload.x, payload.y, payload.source);
        }),
      );
      subscribe(listen<string>(POINTER_CLEAR, ({ payload }) => clearRemote(payload)));
      subscribe(
        listen<DockPointer>(POINTER_DROP, ({ payload }) => {
          clearRemote(payload.source);
          if (isDockToken(payload.token))
            void acceptRemote(
              payload.token,
              dockUi.choosing ? null : dropAt(payload.x, payload.y, null),
            );
        }),
      );
    });
    page.addEventListener('pointerdown', start);
    page.addEventListener('click', click, true);
    page.addEventListener('lostpointercapture', lostCapture);
    window.addEventListener('keydown', escape, true);
    return () => {
      disposed = true;
      for (const unlisten of stops) unlisten();
      page.removeEventListener('pointerdown', start);
      page.removeEventListener('click', click, true);
      page.removeEventListener('lostpointercapture', lostCapture);
      window.removeEventListener('keydown', escape, true);
      clearTimeout(landingTimer);
      stop();
      clearRemote();
    };
  });
</script>

<svelte:window
  onpointermove={move}
  onpointerup={finish}
  onpointercancel={cancel}
  onblur={() => {
    // Handing the drag to the system takes the focus from the page.
    if (!drag?.outside?.active) stop();
  }}
/>

{#if preview.mounted && previewZone}
  <div
    class="dock-preview"
    class:shown={preview.shown}
    class:marker={previewZone.kind === 'strip'}
    style:transform={`translate3d(${previewZone.box.x}px, ${previewZone.box.y}px, 0)`}
    style:width={`${previewZone.box.width}px`}
    style:height={`${previewZone.box.height}px`}
    aria-hidden="true"
  ></div>
{/if}
{#if chip.mounted && chipView}
  <div class="dock-ghost" bind:this={ghostElement} aria-hidden="true">
    <span class="chip" class:shown={chip.shown}>
      <span class="dot {chipView.tone}"></span>
      <span class="name">{chipView.label}</span>
    </span>
  </div>
{/if}
{#if landing}
  <div
    class="dock-landing"
    style={landing}
    aria-hidden="true"
    onanimationend={() => {
      landing = null;
    }}
  ></div>
{/if}
<span class="sr-only" role="status">{dockUi.status}</span>

<SessionDialog
  open={dockUi.choosing !== null}
  title={dockUi.choosing?.paneId ? 'Move pane' : 'Move tab'}
  role="dialog"
  onclose={() => {
    dockUi.choosing = null;
  }}
  onsubmit={confirm}
>
  {#if targets.length > 0}
    <div class="fields">
      <label>
        Destination pane
        <select data-autofocus bind:value={targetId}>
          {#each targets as target (target.id)}
            <option value={target.id}>{target.label}</option>
          {/each}
        </select>
      </label>
      <label>
        Position
        <select bind:value={side}>
          {#each edges as edge (edge.value)}
            <option value={edge.value} disabled={!edgeAllowed(edge.value)}>{edge.label}</option>
          {/each}
        </select>
      </label>
      {#if stacked}
        <p>Widen the window to dock to the left or right.</p>
      {/if}
    </div>
  {:else}
    <p>There are no available destination panes.</p>
  {/if}
  {#snippet actions()}
    {#if dockUi.choosing && sessions.canExtractPane(dockUi.choosing)}
      <button type="button" class="ghost sx-press" onclick={extractWithKeyboard}>New tab</button>
    {/if}
    <button
      type="button"
      class="ghost sx-press"
      onclick={() => {
        dockUi.choosing = null;
      }}
    >
      Cancel
    </button>
    <button type="submit" class="primary sx-press" disabled={!canSubmit}>Move</button>
  {/snippet}
</SessionDialog>

<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
  }

  /* While something is carried, the page is not read or selected and shows the grip. */
  :global(html[data-dock-drag]),
  :global(html[data-dock-drag] *) {
    cursor: grabbing !important;
    user-select: none !important;
  }

  .dock-preview,
  .dock-ghost,
  .dock-landing {
    position: fixed;
    z-index: 10;
    pointer-events: none;
  }

  .dock-preview,
  .dock-landing {
    border: 1px solid var(--termru-accent);
    border-radius: var(--termru-radius-pane);
  }

  /*
   * One element for every target. It is placed with a transform and sized with
   * width and height, so it glides from one zone to the next (a half of a pane,
   * another pane, the marker of the strip) instead of appearing again; the
   * first zone fades it in and the last one fades it out.
   */
  .dock-preview {
    top: 0;
    left: 0;
    box-sizing: border-box;
    border-color: color-mix(in srgb, var(--termru-accent) 62%, transparent);
    background: color-mix(in srgb, var(--termru-accent) 14%, transparent);
    box-shadow:
      var(--termru-shadow-float),
      inset 0 0 0 1px color-mix(in srgb, var(--termru-accent) 14%, transparent);
    opacity: 0;
    transition:
      transform var(--motion-dock) var(--ease-out),
      width var(--motion-dock) var(--ease-out),
      height var(--motion-dock) var(--ease-out),
      border-radius var(--motion-dock) var(--ease-out),
      border-color var(--motion-dock) var(--ease-out),
      background-color var(--motion-dock) var(--ease-out),
      box-shadow var(--motion-dock) var(--ease-out),
      opacity var(--motion-context) var(--ease-out);
    will-change: transform, opacity;
  }

  .dock-preview.shown {
    opacity: 1;
  }

  /* Between two tabs: a bar with a soft glow. */
  .dock-preview.marker {
    border-color: transparent;
    border-radius: 2px;
    background: var(--termru-accent);
    box-shadow: 0 0 10px color-mix(in srgb, var(--termru-accent) 70%, transparent);
  }

  .dock-ghost {
    top: 0;
    left: 0;
    z-index: 11;
    will-change: transform;
  }

  /* The chip rises out of the pointer: a little larger than the tab it carries. */
  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--termru-space-8);
    max-width: 240px;
    padding: var(--termru-space-6) var(--termru-space-12);
    border: 1px solid color-mix(in srgb, var(--termru-accent) 55%, transparent);
    border-radius: var(--termru-radius-input);
    background: var(--termru-raised);
    box-shadow: var(--termru-shadow-float);
    color: var(--termru-text);
    font-size: var(--termru-text-body-size);
    line-height: var(--termru-text-body-lh);
    font-weight: var(--termru-text-control-weight);
    white-space: nowrap;
    opacity: 0;
    transform: scale(0.9);
    transform-origin: -14px -14px;
    transition:
      opacity var(--motion-context) var(--ease-out),
      transform var(--motion-dock) var(--ease-out);
  }

  .chip.shown {
    opacity: 1;
    transform: scale(1.03);
  }

  .chip .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* The state dot of the tab strip. */
  .dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--termru-live);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-live) 16%, transparent);
  }

  .dot.busy,
  .dot.closed {
    background: var(--termru-warn);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-warn) 16%, transparent);
  }

  .dot.failed {
    background: var(--termru-err);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--termru-err) 16%, transparent);
  }

  .dot.idle {
    background: var(--termru-text-3);
    box-shadow: none;
  }

  .dock-landing {
    animation: dock-land var(--motion-dock) var(--ease-out) both;
  }

  @keyframes dock-land {
    from {
      opacity: 0.9;
      transform: scale(0.985);
    }
    to {
      opacity: 0;
      transform: scale(1);
    }
  }

  .fields {
    display: grid;
    gap: var(--termru-space-12);
  }

  .fields label {
    display: grid;
    gap: var(--termru-space-4);
    min-width: 0;
  }

  .fields select {
    min-width: 0;
  }
</style>
