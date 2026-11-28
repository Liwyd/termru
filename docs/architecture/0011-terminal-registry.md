# ADR 0011: Terminals live in a registry outside the component tree

* Status: Accepted
* Date: 2026-11-29
* Deciders: Termru maintainers
* Source: `apps/desktop/src/lib/terminal/registry.ts` (Phase 1, the lifecycle bug fixes)

## Context

An xterm instance *is* the scrollback of a session. In the first design a
Svelte component created it on mount and disposed it on unmount. The Sessions
page is a routed page and its panes are a tree: leaving the page, splitting a
pane and closing a split destroy and recreate the pane components. Every such change threw the scrollback away and, worse,
made the new component connect a new session, so a route change or a split
silently killed the user's shells (the lifecycle bug fixed in Phase 1,
commit `5f48b0e`, which introduced the registry).

## Decision

1. **The registry owns the terminals.** `registry.ts` holds a
   `Map<paneId, TerminalHandle>`. A handle carries the `Terminal`, its fit,
   search and WebGL addons, the element xterm renders into, the backend
   channel of the current connection, the pane `generation` it last connected
   for, and the `dispose` closure its factory (`create.ts`) set.
2. **A component only hosts a terminal.** On mount it re-parents the handle's
   element into its container (`attachTerminal`); on unmount it detaches it
   **without disposing** (`detachTerminal`), and does nothing when another
   container has already taken the terminal over, because during a layout
   change the new component may mount before the old one is torn down.
3. **A terminal is disposed only when its pane is really gone.**
   `disposeTerminal(paneId)` and `pruneTerminals(keep)` are called from the
   session store (`sessions.svelte.ts`) when a pane or tab is removed. Nothing
   else disposes one.
4. **A remount never starts or closes a session by itself.** The pane has a
   `generation`; the handle remembers the generation it connected for (`-1`
   = never). Only a difference starts a connection (a reconnect, a restart),
   so mounting the same pane again is a no-op for the backend.
5. **Local shells use the same registry.** A pane with `local: true` has a
   handle like any other; the registry does not know what is behind the
   channel.
6. **GPU contexts are bounded.** A terminal holds a WebGL renderer only while
   it is visible and at most `MAX_WEBGL_CONTEXTS` (8) are held at once
   (`create.ts`); the others fall back to xterm's DOM renderer.
7. **No runtime imports.** The module references xterm only as a type, so the
   stores can import it without loading xterm.

## Consequences

* Scrollback survives page changes and splits; it is lost only with the pane. That is a different thing from the
  *backend's* replay ring (ADR 0012): the ring serves a view that attaches
  later (another window); the registry serves the same window coming back.
* A moved tab (ADR 0006) disposes its terminal in the old window and builds
  a new one in the new window, which is filled from the replay ring.
* The registry is module state: the tests reset it explicitly
  (`registry.test.ts`), and a leak shows as `terminalCount()` not returning to
  zero.
* The cost is that pane components must be written as hosts: nothing inside a
  pane component may own state that has to outlive it. State of that kind goes
  to the handle or the store.

## Alternatives considered

* **Keep the components alive** (hide instead of unmount): keeps every page
  and pane in the DOM, breaks the routed shell and does not help a pane that
  moves in the tree.
* **Rebuild the scrollback from the backend on every mount:** the replay ring
  is bounded (512 KiB) and replaying through xterm each time is visible as a
  flicker and loses the selection and the find state.
