# 0022. Desktop visual system: Nocturne & Iris

* Status: Accepted
* Date: 2026-12-10
* Replaces the Obsidian token values on desktop; Android keeps them as
  shipped

## Context

The desktop interface used the Obsidian token set: a champagne accent, 12 px
cards, a 46 px tab strip and a 34 px pane header. The terminal palette was
derived from the same tokens, so a change to the interface changed the
terminal, and there was no way to choose a palette. The light set needed
several text colours darkened by hand. Android shares `app.css`,
`prefs.svelte.ts` and the terminal component, but its shipped Obsidian look
must not change with a desktop redesign.

## Decision

Desktop moves to **Nocturne & Iris**, one token set in
`apps/desktop/src/app.css`:

* **Colour.** Layered neutral surfaces (`base < side < raised < raised-2`, plus
  `overlay`), an iris-violet accent (`#9f87ca`) for the primary action and the
  focused or selected thing, semantic live/warn/err roles, and a warm-paper
  light set. Every text pair is contrast-checked in
  `lib/design-tokens.test.ts`.
* **Geometry.** 28 px controls and tools, 32 px inputs and tabs, 44 px rows
  and page headers, a 320 px inspector, a 24 px status bar and a 20 px page
  inset. A radius ladder: 2 px tags, 4 px controls and rows, 6 px panels and
  previews, 8 px floating overlays, and 0 for a live terminal pane. One soft
  shadow for floating layers; a docked pane never carries one.
* **Session chrome.** A single pane has no header or footer: the active tab
  carries its title, the terminal reaches the edges, and the state and grid
  are a diagnostic floating over the terminal only on hover, focus or a
  resize. A split pane keeps a 28 px header (the drag handle) and 1 px
  dividers. A session that is not ready adds a 28 px banner above the output
  with the reason and the one **Reconnect**; nothing is painted over the
  output.
* **Terminal palettes.** The terminal is no longer derived from the interface
  tokens. `lib/terminal/theme.ts` ships eleven canonical palettes; Dracula is
  the default and the ten others are chosen in Preferences, stored as
  `terminal.theme`. A deterministic legibility pass moves only offending ANSI
  colours toward the palette's own light or dark pole in 1 % steps: text holds
  at least 4.5:1 on the background, the cursor at least 3:1, the selection at
  least 1.05:1, and the foreground at least 4.5:1 on the selection. Adding a
  palette means adding its canonical colours; the pass and the tests derive
  and check the rest.
* **Android is frozen.** `:root[data-shell='android']` keeps a complete
  snapshot of the Obsidian values, and `resolveTerminalTheme` returns the
  shipped Obsidian dark/light palettes on Android, ignoring `terminal.theme`.
  A desktop token change therefore cannot drift the mobile shell: the Android
  block is a snapshot, not an override.
* **Persistence.** `terminal.theme` is a bounded string (1–64 characters, no
  control characters) in `termru-core`. The frontend owns the registry and
  normalizes an unknown id to Dracula, so an older or newer record is safe.

## Consequences

The desktop has one place to change colour, geometry, type and motion, and the
tests enforce the contrast floors of every text pair and every terminal
palette. A new palette is data plus tests, not a new branch in a component.
The trade-offs are deliberate: the denser geometry gives the terminal more
room at the cost of smaller hit targets, and the Android snapshot duplicates
values so the mobile shell stays as shipped until it gets a redesign of its
own. ADR 0001 (the stack) and ADR 0011 (the terminal registry) are unchanged.
