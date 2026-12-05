import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Motion tokens (Doc B).
 *
 * One duration per class of change, one easing, and a reduced-motion path
 * that collapses to instant (structure changes keep at most 80 ms). The
 * tokens live in `app.css`; this test pins their values and scans the
 * sources for the patterns the specification forbids: `transition: all`,
 * bounce/spring/elastic easings, blur/filter chrome and an entrance
 * cascade.
 */

const SOURCE_ROOT = new URL('..', import.meta.url).pathname;
const CSS = readFileSync(fileURLToPath(new URL('../app.css', import.meta.url)), 'utf8')
  // Comments would glue themselves onto the following declaration name.
  .replace(/\/\*[\s\S]*?\*\//g, '');

/** The first rule whose selector ends with the given fragment. */
function declarationsOf(selectorFragment: string): Record<string, string> {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of CSS.matchAll(re)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (selector !== selectorFragment && !selector.endsWith(selectorFragment)) continue;
    const out: Record<string, string> = {};
    for (const line of match[2].split(';')) {
      const [name, ...rest] = line.split(':');
      if (!name || rest.length === 0) continue;
      const key = name.trim();
      if (!key.startsWith('--')) continue;
      out[key] = rest.join(':').trim();
    }
    return out;
  }
  throw new Error(`missing rule for ${selectorFragment}`);
}

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|svelte|js|css)$/.test(entry) && !entry.endsWith('.test.ts')) {
      out.push(path);
    }
  }
  return out;
}

function durationMs(value: string): number {
  if (value.endsWith('ms')) return Number.parseFloat(value);
  if (value.endsWith('s')) return Number.parseFloat(value) * 1000;
  throw new Error(`not a duration: ${value}`);
}

describe('motion tokens (Doc B)', () => {
  const root = declarationsOf(':root');

  it('defines the four motion tokens of the specification', () => {
    // Fast (100-140 ms), one ease-out curve.
    expect(root['--motion-fast']).toBe('100ms');
    expect(root['--motion-context']).toBe('120ms');
    expect(root['--motion-structure']).toBe('140ms');
    expect(root['--ease-out']).toBe('cubic-bezier(0.23, 1, 0.32, 1)');
    // A press gives by 2 %, a popover and a dialog start at 97 and 98 %.
    expect(root['--press-scale']).toBe('0.98');
    expect(root['--pop-scale']).toBe('0.97');
    expect(root['--dialog-scale']).toBe('0.98');
  });

  it('collapses the tokens under prefers-reduced-motion', () => {
    const reduced = declarationsOf(":root:not([data-reduced-motion='off'])");
    expect(Object.keys(reduced).length).toBeGreaterThan(0);
    expect(durationMs(reduced['--motion-fast'])).toBe(0);
    expect(durationMs(reduced['--motion-context'])).toBe(0);
    expect(durationMs(reduced['--motion-structure'])).toBeLessThanOrEqual(80);
  });

  it('lets the preference force the same collapse', () => {
    const forced = declarationsOf(":root[data-reduced-motion='on']");
    expect(durationMs(forced['--motion-fast'])).toBe(0);
    expect(durationMs(forced['--motion-context'])).toBe(0);
    expect(durationMs(forced['--motion-structure'])).toBeLessThanOrEqual(80);
  });

  it('widens the focus ring for the high-visibility preference', () => {
    const focus = declarationsOf(":root[data-focus-visibility='on']");
    expect(focus['--termru-focus-w']).toBe('3px');
    expect(focus['--termru-focus-offset']).toBe('3px');
  });

  it('never animates with `transition: all`, blur or a bounce easing', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SOURCE_ROOT)) {
      const content = readFileSync(file, 'utf8');
      const rules = [
        /transition\s*:\s*all\b/,
        /backdrop-filter\s*:/,
        /filter\s*:\s*blur\(/,
        /cubic-bezier\(\s*0\.68\s*,/,
        /cubic-bezier\(\s*0\.175\s*,/,
        /cubic-bezier\(\s*0\.34\s*,\s*1\.56/,
        /\b(animation|transition)[^;]*\b(bounce|elastic|spring|back)\b/i,
      ];
      if (rules.some((rule) => rule.test(content))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe('what arrives and what is pressed (4d)', () => {
  it('moves an arriving block by opacity and transform only, 120 ms ease-out, 4 px', () => {
    const rule = /\.appear\.appear-in\s*\{([^{}]*)\}/.exec(CSS)?.[1] ?? '';
    expect(rule).toMatch(/opacity var\(--appear-duration\) var\(--ease-out\)/);
    expect(rule).toMatch(/transform var\(--appear-duration\) var\(--ease-out\)/);
    // Nothing else is transitioned.
    expect(rule.match(/(^|\s)(width|height|margin|padding|top|left)\b/)).toBeNull();
    const shift = /--appear-shift:\s*4px/.exec(CSS);
    expect(shift).not.toBeNull();
    expect(/--appear-duration:\s*var\(--motion-context\)/.test(CSS)).toBe(true);
  });

  it('takes the shift away and keeps an 80 ms fade under reduced motion (system and preference)', () => {
    const reduced =
      /prefers-reduced-motion: reduce\)\s*\{\s*:root:not\(\[data-reduced-motion='off'\]\)\s*\{[^{}]*--appear-shift:\s*0px;[^{}]*--appear-duration:\s*80ms/;
    expect(reduced.test(CSS)).toBe(true);
    const forced =
      /:root\[data-reduced-motion='on'\]\s*\{[^{}]*--appear-shift:\s*0px;[^{}]*--appear-duration:\s*80ms/;
    expect(forced.test(CSS)).toBe(true);
  });

  it('presses every button by 2 % in 100 ms, menu entries excepted, at specificity zero', () => {
    expect(CSS).toMatch(
      /:where\(button:not\(\[role='menuitem'\]\):active:not\(:disabled\):not\(\[aria-disabled='true'\]\)\)\s*\{\s*transform:\s*scale\(var\(--press-scale, 0\.98\)\)/,
    );
    expect(CSS).toMatch(
      /:where\(button:not\(\[role='menuitem'\]\)\)\s*\{\s*transition:\s*transform var\(--motion-fast\) var\(--ease-out\)/,
    );
  });

  it('puts every global hover behind a pointer that can hover', () => {
    // Strip the (nested) media blocks that gate hover, then look for the rest.
    let rest = CSS;
    const media = /@media \(hover: hover\) and \(pointer: fine\)\s*\{/g;
    for (let match = media.exec(rest); match; match = media.exec(rest)) {
      let depth = 1;
      let end = match.index + match[0].length;
      while (depth > 0 && end < rest.length) {
        if (rest[end] === '{') depth += 1;
        else if (rest[end] === '}') depth -= 1;
        end += 1;
      }
      rest = rest.slice(0, match.index) + rest.slice(end);
      media.lastIndex = match.index;
    }
    expect(rest.match(/[^{}]*:hover[^{}]*\{/g)).toBeNull();
  });

  it('changes the state of a tab, a switch, a sidebar item and a sort chip at once (they are keyboard targets)', () => {
    const read = (path: string) =>
      readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    // The tab name: no transition and no press.
    expect(read('./components/TabBar.svelte')).toMatch(
      /\.label \{[^}]*transition: none;[^}]*\}\s*\.label:active \{\s*transform: none;/,
    );
    // The switch: only the press moves.
    expect(read('./components/Toggle.svelte')).toMatch(
      /\.toggle \{[^}]*transition: transform var\(--motion-fast\) var\(--ease-out\);[^}]*\}/,
    );
    // The sidebar item and the sort chip: the base rule moves the press only; the colour
    // fade is declared for the items that are not on, under the hover gate.
    for (const [path, selector, on] of [
      ['./components/Sidebar.svelte', '\\.item', 'on'],
      ['./pages/HostsPage.svelte', '\\.chip', 'on'],
    ] as const) {
      const source = read(path);
      expect(source).toMatch(
        new RegExp(
          `${selector} \\{[^}]*transition:\\s*transform var\\(--motion-fast\\) var\\(--ease-out\\);[^}]*\\}`,
        ),
      );
      expect(source).toMatch(
        new RegExp(
          `@media \\(hover: hover\\) and \\(pointer: fine\\) \\{\\s*${selector}:not\\(\\.${on}\\) \\{\\s*transition:[^}]*color var\\(--motion-fast\\) ease`,
        ),
      );
    }
  });
});

describe('the Sessions page and the overlays (O2)', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const style = (source: string) =>
    source.slice(source.indexOf('<style>')).replace(/\/\*[\s\S]*?\*\//g, '');

  const OVERLAYS = [
    './components/PopMenu.svelte',
    './components/SessionDock.svelte',
    './components/SessionDialog.svelte',
    './components/Toasts.svelte',
    './components/TerminalSearch.svelte',
    './components/ForwardsIndicator.svelte',
    './components/SessionToolbar.svelte',
    './components/TabBar.svelte',
    './components/PaneView.svelte',
    './components/SplitView.svelte',
    './pages/SessionsPage.svelte',
  ];

  it('takes every duration from the motion tokens', () => {
    for (const path of OVERLAYS) {
      for (const match of style(read(path)).matchAll(/(?:transition|animation)\s*:([^;]*);/g)) {
        const value = match[1];
        if (value.trim() === 'none') continue;
        // No literal times (`120ms`, `0.2s`): `var(--motion-*)` only.
        const literal = value.replace(/var\([^)]*\)/g, '').match(/\b\d*\.?\d+m?s\b/);
        expect(literal, `${path}: ${match[0]}`).toBeNull();
      }
    }
  });

  it('animates docking feedback without moving a live terminal', () => {
    const dock = style(read('./components/SessionDock.svelte'));
    expect(dock).toMatch(/animation: dock-land var\(--motion-dock\) var\(--ease-out\) both/);
    expect(dock).toMatch(/\.dock-landing \{[^}]*pointer-events: none/);
    // One preview glides between zones on the transform and the size, and fades
    // with the context duration; the chip rises with the dock duration.
    const preview = dock.match(/\.dock-preview \{[^}]*\}/)?.[0] ?? '';
    for (const property of ['transform', 'width', 'height']) {
      expect(preview).toContain(`${property} var(--motion-dock) var(--ease-out)`);
    }
    expect(preview).toContain('opacity var(--motion-context) var(--ease-out)');
    expect(dock).toMatch(/\.chip \{[^}]*transform var\(--motion-dock\) var\(--ease-out\)/);
    const tokens = read('../app.css');
    expect(tokens).toMatch(/--motion-dock:\s*180ms/);
    expect(tokens.match(/--motion-dock:\s*0ms/g)).toHaveLength(2);
  });

  it('scales a menu in from 97 % and a dialog from 98 %, 120 ms in and 100 ms out', () => {
    const menu = style(read('./components/PopMenu.svelte'));
    expect(menu).toMatch(/\.menu \{[^}]*transform: scale\(var\(--pop-scale\)\)/);
    expect(menu).toMatch(/\.menu \{[^}]*transform var\(--motion-fast\) var\(--ease-out\)/);
    expect(menu).toMatch(
      /\.menu\.shown \{[^}]*transform var\(--motion-context\) var\(--ease-out\)/,
    );
    const dialog = style(read('./components/SessionDialog.svelte'));
    expect(dialog).toMatch(/\.dialog \{[^}]*transform: scale\(var\(--dialog-scale\)\)/);
    expect(dialog).toMatch(/\.backdrop\.shown \.dialog \{[^}]*var\(--motion-context\)/);
  });

  it('starts a notice above its place and moves it by the notice shift', () => {
    const notices = style(read('./components/Toasts.svelte'));
    expect(notices).toMatch(/\.notice \{[^}]*transform: translateY\(var\(--notice-shift\)\)/);
  });

  it('never animates a pane: focus, the divider while it is held and the terminal stay put', () => {
    const pane = style(read('./components/PaneView.svelte'));
    // The pane, its focus line and its header carry no transition; the only
    // moving parts are the small buttons (press, hover) and the dimming of the
    // pane that is being dragged.
    expect(/\.pane(?!\.lifted)[^{]*\{[^}]*transition/.test(pane)).toBe(false);
    expect(/\.head[^{]*\{[^}]*transition/.test(pane)).toBe(false);
    expect(pane).toMatch(/\.pane\.lifted \{[^}]*transition: opacity var\(--motion-fast\)/);
    const split = style(read('./components/SplitView.svelte'));
    // The divider's line fades in under a pointer that can hover, nowhere else;
    // the panes follow the pointer directly while it is dragged.
    expect(split.match(/transition/g)).toHaveLength(1);
    expect(split).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.divider::after \{\s*transition: opacity var\(--motion-fast\)/,
    );
    expect(/\.side[^{]*\{[^}]*transition/.test(split)).toBe(false);
    // The terminal wrapper: the connecting spinner is the only animation.
    const terminal = style(read('./components/Terminal.svelte'));
    expect(terminal.match(/animation\s*:/g)).toHaveLength(1);
    expect(/\.terminal(-wrap)? \{[^}]*transition/.test(terminal)).toBe(false);
  });

  it('keeps a tab, its close button and a pane tool from moving the layout', () => {
    // Switching tabs is a key as often as a click: no transition on the tab,
    // except the dimming of the one that is being dragged.
    const tab = style(read('./components/TabBar.svelte'));
    expect(/\.tab(?!\.lifted)[^{]*\{[^}]*transition/.test(tab)).toBe(false);
    expect(tab).toMatch(/\.tab\.lifted \{[^}]*transition: opacity var\(--motion-fast\)/);
  });
});

describe('the work pages (O3): the editor, Folders, Identities, Sync, Preferences', () => {
  const read = (path: string) =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  const style = (source: string) =>
    source.slice(source.indexOf('<style>')).replace(/\/\*[\s\S]*?\*\//g, '');

  const PAGES = [
    './components/EditorSection.svelte',
    './components/HostEditor.svelte',
    './components/InspectorPanel.svelte',
    './components/SectionIndex.svelte',
    './components/SplitBody.svelte',
    './pages/FoldersPage.svelte',
    './pages/IdentitiesPage.svelte',
    './pages/PreferencesPage.svelte',
    './pages/SyncPage.svelte',
  ];

  it('takes every duration from the motion tokens', () => {
    for (const path of PAGES) {
      for (const match of style(read(path)).matchAll(/(?:transition|animation)\s*:([^;]*);/g)) {
        const value = match[1];
        if (value.trim() === 'none') continue;
        const literal = value.replace(/var\([^)]*\)/g, '').match(/\b\d*\.?\d+m?s\b/);
        expect(literal, `${path}: ${match[0]}`).toBeNull();
      }
    }
  });

  it('writes no uppercase eyebrow, no numbered mono label, no `wp-label`', () => {
    for (const path of PAGES) {
      const source = read(path);
      expect(source, path).not.toMatch(/text-transform:\s*uppercase/);
      expect(source, path).not.toMatch(/\.toUpperCase\(\)/);
      expect(source, path).not.toMatch(/class="[^"]*\b(wp-label|section-label|step)\b/);
      // `01 / CONNECTION`
      expect(source, path).not.toMatch(/>\s*\d\d\s*\/\s*[A-Z]{3,}/);
    }
  });

  it('cross-fades the content of an inspector in 120 ms, and only when a click chose it', () => {
    const panel = read('./components/InspectorPanel.svelte');
    expect(style(panel)).toMatch(
      /\.content\.fade \{[^}]*animation: inspector-in var\(--motion-context\) var\(--ease-out\)/,
    );
    expect(panel).toContain('class:fade={animate}');
    // The pages say "a click" by the detail of the event: a key's click has none.
    for (const path of ['./pages/FoldersPage.svelte', './pages/IdentitiesPage.svelte']) {
      expect(read(path), path).toMatch(/event\.detail > 0/);
      expect(read(path), path).toContain('animate={via ===');
    }
  });

  it('changes the current item of an index, a tree and a list at once (they are keyboard targets)', () => {
    // The base rule moves the press only; the colour fade belongs to the items that
    // are not current, under the hover gate.
    for (const [path, selector, on] of [
      ['./components/SectionIndex.svelte', '\\.item', 'on'],
      ['./pages/FoldersPage.svelte', '\\.item', 'active'],
    ] as const) {
      const source = read(path);
      expect(source).toMatch(
        new RegExp(
          `${selector} \\{[^}]*transition:\\s*transform var\\(--motion-fast\\) var\\(--ease-out\\);[^}]*\\}`,
        ),
      );
      expect(source).toMatch(
        new RegExp(
          `@media \\(hover: hover\\) and \\(pointer: fine\\) \\{\\s*${selector}:not\\(\\.${on}\\) \\{\\s*transition:[^}]*color var\\(--motion-fast\\) ease`,
        ),
      );
    }
    // A row of identities and the radio choices fade nothing on a key either.
    expect(style(read('./pages/IdentitiesPage.svelte'))).toMatch(
      /\.item \{[^}]*transition: transform var\(--motion-fast\) var\(--ease-out\);/,
    );
  });

  it('shows the unsaved marker at once: it appears while you type, and a key never moves anything', () => {
    expect(style(read('./components/HostEditor.svelte'))).not.toMatch(/@starting-style/);
    expect(style(read('./components/HostEditor.svelte'))).not.toMatch(
      /\.pill[^{]*\{[^}]*transition/,
    );
  });

  it('jumps to a section at once: no smooth scrolling', () => {
    for (const path of PAGES) {
      expect(read(path), path).not.toMatch(/behavior:\s*['"]smooth['"]|scroll-behavior:\s*smooth/);
    }
  });
});
