<script lang="ts">
  import { tick } from 'svelte';
  import { collectPanes, type DockEdge } from '../pane-tree';
  import { sessions, type DockSource } from '../stores/sessions.svelte';
  import { listen } from '../ipc-backend';
  import { notify } from '../notify.svelte';
  import { errorMessage } from '../stores/hosts.svelte';
  import {
    cancelDock,
    DOCK_MIME,
    dockTransport,
    isDockToken,
    NATIVE_RELEASE,
    offerDock,
    POINTER_CLEAR,
    POINTER_DROP,
    POINTER_PREVIEW,
    rejectDock,
    routeDock,
    settleUnreportedDock,
    waitForDock,
    type DockDestination,
    type DockPointer,
    type DockTransport,
  } from '../window-docking';
  import SessionDialog from './SessionDialog.svelte';

  let { scope, stacked }: { scope: HTMLElement | undefined; stacked: boolean } = $props();

  interface Drag {
    source: DockSource;
    pointerId: number;
    x: number;
    y: number;
    originalTab: string | null;
    revealedTab: string | null;
    label: string;
    reorder: boolean;
    started: boolean;
    nativeButton: HTMLElement | null;
    native: NativeDrag | null;
  }

  interface NativeDrag {
    token: string;
    move: NonNullable<ReturnType<typeof sessions.holdWindowDock>>;
    offered: Promise<void>;
    releasedOnDesktop: boolean;
    ending: boolean;
  }

  type Drop =
    | { kind: 'pane'; id: string; edge: DockEdge; style: string }
    | { kind: 'tab'; id: string; style: string }
    | { kind: 'strip'; id: string; style: string };

  const edges: { value: DockEdge; label: string }[] = [
    { value: 'left', label: 'Left' },
    { value: 'right', label: 'Right' },
    { value: 'top', label: 'Above' },
    { value: 'bottom', label: 'Below' },
  ];

  let drag: Drag | null = null;
  let drop = $state.raw<Drop | null>(null);
  let ghost = $state.raw<{ x: number; y: number; label: string } | null>(null);
  let landing = $state<string | null>(null);
  let landingTimer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let position = { x: 0, y: 0 };
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hoverTab: string | null = null;
  let suppressClick = false;
  let transport: DockTransport | null = null;
  let remoteSource: string | null = null;
  let remoteFrame = 0;
  let remotePosition = { x: 0, y: 0 };
  let hintSent = false;
  let hintInFlight = false;

  let choosing = $state.raw<DockSource | null>(null);
  let targetId = $state('');
  let side = $state<DockEdge>('bottom');
  let status = $state('');
  const targets = $derived.by(() => {
    if (!choosing) return [];
    const source = choosing;
    return sessions.tabs.flatMap((tab) =>
      collectPanes(tab.root).flatMap((id, index) => {
        const pane = tab.panes.find((entry) => entry.id === id);
        return pane && sessions.canDock(source, id)
          ? [{ id, label: `${tab.title} · ${index + 1}. ${pane.title}` }]
          : [];
      }),
    );
  });

  const isHorizontal = (edge: DockEdge) => edge === 'left' || edge === 'right';
  const edgeAllowed = (edge: DockEdge) => !stacked || !isHorizontal(edge);
  const canSubmit = $derived(targets.some((entry) => entry.id === targetId) && edgeAllowed(side));

  function sourceOf(button: HTMLElement): DockSource | null {
    const paneId = button.dataset.paneDock;
    if (paneId) {
      const tab = sessions.tabOfPane(paneId);
      return tab && !tab.zoomedPaneId ? { tabId: tab.id, paneId } : null;
    }
    const tabId = button.dataset.tabDock ?? button.dataset.tabDrag;
    const tab = sessions.tabs.find((entry) => entry.id === tabId);
    return tab && !tab.zoomedPaneId ? { tabId: tab.id } : null;
  }

  function sourceExists(source: DockSource): boolean {
    const tab = sessions.tabs.find((entry) => entry.id === source.tabId);
    return (
      !!tab &&
      !tab.zoomedPaneId &&
      (!source.paneId || tab.panes.some((pane) => pane.id === source.paneId))
    );
  }

  function fromPage(event: Event, selector: string): HTMLElement | null {
    const element =
      event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;
    return element && scope?.contains(element) ? element : null;
  }

  function start(event: PointerEvent): void {
    if (event.button !== 0 || event.isPrimary === false || drag || choosing) return;
    suppressClick = false;
    const button = fromPage(event, '[data-pane-dock], [data-tab-dock], [data-tab-drag]');
    if (!button) return;
    const source = sourceOf(button);
    if (!source) return;
    const nativeButton =
      transport === 'native' &&
      event.pointerType === 'mouse' &&
      sessions.canMoveAcrossWindows(source)
        ? button
        : null;
    nativeButton?.setAttribute('draggable', 'true');
    drag = {
      source,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      originalTab: sessions.activeId,
      revealedTab: null,
      label: source.paneId
        ? (sessions.paneById(source.paneId)?.title ?? 'Pane')
        : (sessions.tabs.find((entry) => entry.id === source.tabId)?.title ?? 'Tab'),
      reorder: button.hasAttribute('data-tab-drag'),
      started: false,
      nativeButton,
      native: null,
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
    }, 400);
  }

  function rectStyle(x: number, y: number, width: number, height: number): string {
    return `left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
  }

  function stripMarker(strip: HTMLElement, tab: HTMLElement | null, x: number): Drop {
    const stripBox = strip.getBoundingClientRect();
    const box = tab?.getBoundingClientRect() ?? stripBox;
    const before = tab && x <= (box.left + box.right) / 2;
    const id = before ? (tab.dataset.dockTab ?? '') : nextTabId(tab);
    const last = strip.querySelector<HTMLElement>('[data-dock-tab]:last-child');
    const markerX = before
      ? box.left
      : tab
        ? box.right - 2
        : (last?.getBoundingClientRect().right ?? box.left);
    const xWithinStrip = Math.max(stripBox.left, Math.min(markerX, stripBox.right - 2));
    return { kind: 'strip', id, style: rectStyle(xWithinStrip, box.top, 2, box.height) };
  }

  function nextTabId(tab: HTMLElement | null): string {
    if (tab) {
      const index = sessions.tabs.findIndex((entry) => entry.id === tab.dataset.dockTab);
      return sessions.tabs[index + 1]?.id ?? '';
    }
    return '';
  }

  function dropAt(x: number, y: number, current: Drag | null): Drop | null {
    const hit = document.elementFromPoint?.(x, y);
    if (!hit || !scope?.contains(hit)) {
      clearHover();
      return null;
    }
    const tab = hit.closest<HTMLElement>('[data-dock-tab]');
    const tabId = tab?.dataset.dockTab;
    if (current && tabId) hoverDestination(tabId, current.source);
    else clearHover();
    const strip = hit.closest<HTMLElement>('[data-dock-strip]');
    if (strip) {
      if (
        current
          ? sessions.canExtractPane(current.source, true)
          : sessions.canReceiveWindowDock({ kind: 'strip' })
      )
        return stripMarker(strip, tab, x);
      if (!current?.reorder || !tab || !tabId || tabId === current.source.tabId) return null;
      const from = sessions.tabs.findIndex((entry) => entry.id === current.source.tabId);
      const to = sessions.tabs.findIndex((entry) => entry.id === tabId);
      if (from < 0 || to < 0) return null;
      const box = tab.getBoundingClientRect();
      return {
        kind: 'tab',
        id: tabId,
        style: rectStyle(from < to ? box.right - 2 : box.left, box.top, 2, box.height),
      };
    }

    const element = hit.closest<HTMLElement>('[data-pane-id]');
    const id = element?.dataset.paneId;
    if (!element || !id) return null;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    const left = (x - box.left) / box.width;
    const top = (y - box.top) / box.height;
    const candidates = [
      { edge: 'left', distance: left },
      { edge: 'right', distance: 1 - left },
      { edge: 'top', distance: top },
      { edge: 'bottom', distance: 1 - top },
    ] as const;
    const nearest = candidates
      .filter((entry) => edgeAllowed(entry.edge))
      .reduce((best, entry) => (entry.distance < best.distance ? entry : best));
    if (nearest.distance < 0 || nearest.distance > 0.28) return null;
    const edge = nearest.edge;
    if (
      current
        ? !sessions.canDock(current.source, id, true)
        : !sessions.canReceiveWindowDock({ kind: 'pane', id, edge })
    )
      return null;
    const width = isHorizontal(edge) ? box.width / 2 : box.width;
    const height = isHorizontal(edge) ? box.height : box.height / 2;
    return {
      kind: 'pane',
      id,
      edge,
      style: rectStyle(
        box.x + (edge === 'right' ? width : 0),
        box.y + (edge === 'bottom' ? height : 0),
        width,
        height,
      ),
    };
  }

  function outsideWindow(x: number, y: number): boolean {
    return x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight;
  }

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

  function move(event: PointerEvent): void {
    const current = drag;
    if (!current || event.pointerId !== current.pointerId || current.nativeButton) return;
    if (!sourceExists(current.source)) {
      stop();
      return;
    }
    if (!current.started) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
      current.started = true;
      status = '';
      scope?.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    position = { x: event.clientX, y: event.clientY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (drag !== current) return;
      ghost = { ...position, label: current.label };
      drop = dropAt(position.x, position.y, current);
      if (event.pointerType !== 'touch') previewRemote(current);
    });
  }

  function stop(restore = true): void {
    const previous = drag;
    drag = null;
    drop = null;
    ghost = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    clearHover();
    if (hintSent) void routeDock('clear').catch(() => {});
    hintSent = false;
    if (!previous) return;
    previous.nativeButton?.removeAttribute('draggable');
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
    if (!edgeAllowed(edge) || !sessions.dock(source, id, edge)) return false;
    status = source.paneId ? 'Pane docked' : 'Tab docked';
    const movedId = sessions.active?.activePaneId;
    if (keyboard) choosing = null;
    landing = null;
    clearTimeout(landingTimer);
    await tick();
    const panes = Array.from(scope?.querySelectorAll<HTMLElement>('[data-pane-id]') ?? []);
    if (keyboard) {
      panes
        .find((element) => element.dataset.paneId === movedId)
        ?.querySelector<HTMLElement>('[data-pane-dock]')
        ?.focus();
    } else showLanding(panes.filter((element) => movedPanes.has(element.dataset.paneId ?? '')));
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
    landing = rectStyle(left, top, right - left, bottom - top);
    landingTimer = setTimeout(() => {
      landing = null;
    }, 220);
  }

  function commitLocal(current: Drag, final: Drop | null): void {
    if (final?.kind === 'pane') {
      void commit(current.source, final.id, final.edge, false).then((moved) => {
        if (!moved) restoreTab(current);
      });
    } else if (final?.kind === 'tab') {
      sessions.reorder(
        sessions.tabs.findIndex((tab) => tab.id === current.source.tabId),
        sessions.tabs.findIndex((tab) => tab.id === final.id),
      );
    } else if (final?.kind === 'strip' && sessions.extractPane(current.source, final.id)) {
      status = 'Pane moved to a new tab';
      void tick().then(() => {
        const panes = Array.from(scope?.querySelectorAll<HTMLElement>('[data-pane-id]') ?? []);
        showLanding(panes.filter((pane) => pane.dataset.paneId === current.source.paneId));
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
    if (!current || event.pointerId !== current.pointerId || current.native) return;
    if (!current.started) {
      stop(false);
      return;
    }
    const final = dropAt(event.clientX, event.clientY, current);
    stop(final?.kind !== 'pane');
    if (
      !final &&
      transport === 'pointer' &&
      event.pointerType !== 'touch' &&
      outsideWindow(event.clientX, event.clientY)
    ) {
      void finishPointerDrop(current.source);
    } else {
      commitLocal(current, final);
    }
  }

  function cancel(event: PointerEvent): void {
    if (drag?.pointerId === event.pointerId && !drag.native) stop();
  }

  function lostCapture(event: PointerEvent): void {
    if (event.target === scope) cancel(event);
  }

  function escape(event: KeyboardEvent): void {
    if (drag && event.key === 'Escape' && !drag.native) {
      event.preventDefault();
      event.stopImmediatePropagation();
      stop();
    }
  }

  function startNative(event: DragEvent): void {
    const current = drag;
    if (!current?.nativeButton || !event.dataTransfer) return;
    const move = sessions.holdWindowDock(current.source);
    if (!move) {
      event.preventDefault();
      stop();
      return;
    }
    const token = crypto.randomUUID();
    const offered = offerDock(token, move.branch);
    void offered.catch(() => {});
    current.native = { token, move, offered, releasedOnDesktop: false, ending: false };
    current.started = true;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DOCK_MIME, token);
    const blank = document.createElement('canvas');
    blank.width = blank.height = 1;
    event.dataTransfer.setDragImage(blank, 0, 0);
  }

  function isNativeDock(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes(DOCK_MIME) ?? false;
  }

  function queuePreview(x: number, y: number, current: Drag | null, source: string): void {
    remotePosition = { x, y };
    remoteSource = source;
    if (remoteFrame) cancelAnimationFrame(remoteFrame);
    remoteFrame = requestAnimationFrame(() => {
      remoteFrame = 0;
      drop = dropAt(remotePosition.x, remotePosition.y, current);
      ghost = current ? { ...remotePosition, label: current.label } : null;
    });
  }

  function clearRemote(source?: string): void {
    if (source && remoteSource !== source) return;
    if (remoteFrame) cancelAnimationFrame(remoteFrame);
    remoteFrame = 0;
    remoteSource = null;
    drop = null;
    ghost = null;
    clearHover();
  }

  function hoverNative(event: DragEvent): void {
    if (!isNativeDock(event)) return;
    event.preventDefault();
    // An invalid drop inside a Termru window must never tear off a new one.
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    queuePreview(event.clientX, event.clientY, drag, 'native');
  }

  function leaveNative(event: DragEvent): void {
    if (!isNativeDock(event) || event.relatedTarget instanceof Element) return;
    if (remoteFrame) cancelAnimationFrame(remoteFrame);
    remoteFrame = requestAnimationFrame(() => clearRemote('native'));
  }

  async function acceptRemote(token: string, final: Drop | null): Promise<void> {
    if (!final || final.kind === 'tab') {
      await rejectDock(token);
      return;
    }
    const destination: DockDestination = final.kind === 'pane' ? final : { kind: 'strip' };
    const moved = await sessions.receiveWindowDock(token, destination);
    if (!moved) return;
    status = moved.length === 1 ? 'Pane moved here' : 'Tab moved here';
    await tick();
    const ids = new Set(moved);
    const panes = Array.from(scope?.querySelectorAll<HTMLElement>('[data-pane-id]') ?? []);
    showLanding(panes.filter((pane) => ids.has(pane.dataset.paneId ?? '')));
  }

  function dropNative(event: DragEvent): void {
    if (!isNativeDock(event)) return;
    event.preventDefault();
    const token = event.dataTransfer?.getData(DOCK_MIME) ?? null;
    const current = drag;
    clearRemote('native');
    if (!isDockToken(token)) return;
    const final = dropAt(event.clientX, event.clientY, current);
    if (current?.native?.token === token) {
      stop(final?.kind !== 'pane');
      void settleNative(current.native, 'cancel').then((committed) => {
        if (!committed) commitLocal(current, final);
      });
    } else {
      void acceptRemote(token, final);
    }
  }

  async function settleNative(
    native: NativeDrag,
    action: 'cancel' | 'wait' | 'desktop' | 'unreported',
  ): Promise<boolean> {
    if (native.ending) return false;
    native.ending = true;
    let committed = false;
    try {
      await native.offered;
      if (action === 'cancel') committed = (await cancelDock(native.token)) === 'committed';
      else if (action === 'unreported') committed = await settleUnreportedDock(native.token);
      else {
        if (action === 'desktop') await routeDock('desktop', native.token);
        committed = await waitForDock(native.token);
      }
    } catch (error) {
      committed = (await cancelDock(native.token).catch(() => 'cancelled')) === 'committed';
      if (!committed && action !== 'cancel') {
        notify({ key: 'session.move-failed', values: { detail: errorMessage(error) } });
      }
    } finally {
      native.move.finish(committed);
    }
    return committed;
  }

  function endNative(event: DragEvent): void {
    const current = drag;
    const native = current?.native;
    if (!current || !native) return;
    clearRemote('native');
    if (event.dataTransfer?.dropEffect === 'move') {
      stop();
      void settleNative(native, 'wait');
    } else {
      // GTK may deliver its native result just after WebKit's dragend.
      setTimeout(() => {
        if (drag !== current) return;
        stop();
        void settleNative(native, native.releasedOnDesktop ? 'desktop' : 'unreported');
      }, 350);
    }
  }

  function handleNativeRelease(token: string): void {
    if (drag?.native?.token === token) drag.native.releasedOnDesktop = true;
  }

  function click(event: MouseEvent): void {
    if (suppressClick && event.detail > 0) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const button = fromPage(event, '[data-pane-dock], [data-tab-dock]');
    if (!button) return;
    const source = sourceOf(button);
    if (!source) return;
    status = '';
    choosing = source;
    targetId = targets[0]?.id ?? '';
    side = 'bottom';
  }

  async function extractWithKeyboard(): Promise<void> {
    if (!choosing || !sessions.extractPane(choosing)) return;
    const id = choosing.paneId;
    choosing = null;
    status = 'Pane moved to a new tab';
    await tick();
    Array.from(scope?.querySelectorAll<HTMLElement>('[data-pane-dock]') ?? [])
      .find((button) => button.dataset.paneDock === id)
      ?.focus();
  }

  function confirm(event: SubmitEvent): void {
    event.preventDefault();
    if (choosing && canSubmit) void commit(choosing, targetId, side, true);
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
      if (value === 'native')
        subscribe(listen<string>(NATIVE_RELEASE, ({ payload }) => handleNativeRelease(payload)));
      if (value === 'pointer') {
        subscribe(
          listen<DockPointer>(POINTER_PREVIEW, ({ payload }) => {
            if (!drag && !choosing) queuePreview(payload.x, payload.y, null, payload.source);
          }),
        );
        subscribe(listen<string>(POINTER_CLEAR, ({ payload }) => clearRemote(payload)));
        subscribe(
          listen<DockPointer>(POINTER_DROP, ({ payload }) => {
            clearRemote(payload.source);
            if (isDockToken(payload.token))
              void acceptRemote(
                payload.token,
                choosing ? null : dropAt(payload.x, payload.y, null),
              );
          }),
        );
      }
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
      const native = drag?.native;
      stop();
      clearRemote();
      if (native) void settleNative(native, 'cancel');
    };
  });
</script>

<svelte:window
  onpointermove={move}
  onpointerup={finish}
  onpointercancel={cancel}
  onblur={() => {
    if (!drag?.native) stop();
  }}
  ondragstart={startNative}
  ondragover={hoverNative}
  ondragleave={leaveNative}
  ondrop={dropNative}
  ondragend={endNative}
/>

{#if drop}
  {#key `${drop.id}:${drop.kind === 'pane' ? drop.edge : drop.kind}`}
    <div
      class="dock-preview"
      class:tab-marker={drop.kind !== 'pane'}
      style={drop.style}
      aria-hidden="true"
    ></div>
  {/key}
{/if}
{#if ghost}
  <div
    class="dock-ghost"
    style:transform={`translate3d(${ghost.x + 14}px, ${ghost.y + 14}px, 0)`}
    aria-hidden="true"
  >
    <span>{ghost.label}</span>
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
<span class="sr-only" role="status">{status}</span>

<SessionDialog
  open={choosing !== null}
  title={choosing?.paneId ? 'Dock pane' : 'Dock tab'}
  role="dialog"
  onclose={() => {
    choosing = null;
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
    {#if choosing && sessions.canExtractPane(choosing)}
      <button type="button" class="ghost sx-press" onclick={extractWithKeyboard}>New tab</button>
    {/if}
    <button
      type="button"
      class="ghost sx-press"
      onclick={() => {
        choosing = null;
      }}>Cancel</button
    >
    <button type="submit" class="primary sx-press" disabled={!canSubmit}>Dock</button>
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
    border-radius: var(--termru-radius-input);
  }

  .dock-preview {
    background: color-mix(in srgb, var(--termru-accent) 15%, transparent);
    box-shadow: var(--termru-shadow-float);
    animation: dock-preview-in var(--motion-dock) var(--ease-out);
  }

  .dock-preview.tab-marker {
    border: 0;
    background: var(--termru-accent);
    box-shadow: none;
    animation: none;
  }

  .dock-ghost {
    top: 0;
    left: 0;
    z-index: 11;
  }

  .dock-ghost span {
    display: block;
    max-width: 240px;
    padding: var(--termru-space-6) var(--termru-space-10);
    overflow: hidden;
    border: 1px solid var(--termru-accent);
    border-radius: var(--termru-radius-input);
    background: var(--termru-raised);
    box-shadow: var(--termru-shadow-float);
    color: var(--termru-text);
    text-overflow: ellipsis;
    white-space: nowrap;
    animation: dock-preview-in var(--motion-dock) var(--ease-out);
  }

  .dock-landing {
    animation: dock-land var(--motion-dock) var(--ease-out) both;
  }

  @keyframes dock-preview-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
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
