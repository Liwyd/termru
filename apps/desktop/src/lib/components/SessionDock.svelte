<script lang="ts">
  import { tick } from 'svelte';
  import { collectPanes, type DockEdge } from '../pane-tree';
  import { sessions, type DockSource } from '../stores/sessions.svelte';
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
  }

  type Drop =
    | { kind: 'pane'; id: string; edge: DockEdge; style: string }
    | { kind: 'tab'; id: string; style: string };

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
    if (!tab || tab.zoomedPaneId || !tab.panes.some((pane) => sessions.canDock(source, pane.id)))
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

  function dropAt(x: number, y: number, current: Drag): Drop | null {
    const hit = document.elementFromPoint?.(x, y);
    if (!hit || !scope?.contains(hit)) {
      clearHover();
      return null;
    }
    const tab = hit.closest<HTMLElement>('[data-dock-tab]');
    const tabId = tab?.dataset.dockTab;
    if (tab && tabId) {
      hoverDestination(tabId, current.source);
      if (!current.reorder || tabId === current.source.tabId) return null;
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
    clearHover();

    const element = hit.closest<HTMLElement>('[data-pane-id]');
    const id = element?.dataset.paneId;
    if (!element || !id || !sessions.canDock(current.source, id)) return null;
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

  function move(event: PointerEvent): void {
    const current = drag;
    if (!current || event.pointerId !== current.pointerId) return;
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
    if (!previous) return;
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

  function finish(event: PointerEvent): void {
    const current = drag;
    if (!current || event.pointerId !== current.pointerId) return;
    if (!current.started) {
      stop(false);
      return;
    }
    const final = dropAt(event.clientX, event.clientY, current);
    stop(final?.kind !== 'pane');
    if (final?.kind === 'pane') {
      void commit(current.source, final.id, final.edge, false).then((moved) => {
        if (!moved) restoreTab(current);
      });
    } else if (final?.kind === 'tab') {
      sessions.reorder(
        sessions.tabs.findIndex((tab) => tab.id === current.source.tabId),
        sessions.tabs.findIndex((tab) => tab.id === final.id),
      );
    }
  }

  function cancel(event: PointerEvent): void {
    if (drag?.pointerId === event.pointerId) stop();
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

  function confirm(event: SubmitEvent): void {
    event.preventDefault();
    if (choosing && canSubmit) void commit(choosing, targetId, side, true);
  }

  $effect(() => {
    if (!scope) return;
    const page = scope;
    page.addEventListener('pointerdown', start);
    page.addEventListener('click', click, true);
    page.addEventListener('lostpointercapture', lostCapture);
    window.addEventListener('keydown', escape, true);
    return () => {
      page.removeEventListener('pointerdown', start);
      page.removeEventListener('click', click, true);
      page.removeEventListener('lostpointercapture', lostCapture);
      window.removeEventListener('keydown', escape, true);
      clearTimeout(landingTimer);
      stop();
    };
  });
</script>

<svelte:window
  onpointermove={move}
  onpointerup={finish}
  onpointercancel={cancel}
  onblur={() => stop()}
/>

{#if drop}
  {#key `${drop.id}:${drop.kind === 'pane' ? drop.edge : 'tab'}`}
    <div
      class="dock-preview"
      class:tab-marker={drop.kind === 'tab'}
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
