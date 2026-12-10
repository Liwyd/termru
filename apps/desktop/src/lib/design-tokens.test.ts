import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LEGACY_DARK_TERMINAL_THEME,
  LEGACY_LIGHT_TERMINAL_THEME,
  TERMINAL_THEMES,
  resolveTerminalTheme,
  terminalThemeById,
} from './terminal/theme';

/**
 * Design tokens ("Nocturne & Iris": colour, geometry, type, terminal).
 *
 * `app.css` is the only place UI colour lives, so the test reads it: a drift
 * in a hex value, a token that disappears from one theme or a foreground /
 * background pair that falls under the 4.5:1 floor fails here instead of
 * shipping. Dark is the default (`:root`); the light set is
 * `:root[data-theme='light']` and, for "System" on a light operating system,
 * the same slots under `prefers-color-scheme: light`.
 *
 * Android keeps the shipped "Obsidian Mobile" values in a complete snapshot
 * (`:root[data-shell='android']`): the test holds that block frozen, so the
 * desktop redesign cannot leak into the touch shell.
 */

const CSS = readFileSync(fileURLToPath(new URL('../app.css', import.meta.url)), 'utf8')
  // Comments would glue themselves onto the following declaration name.
  .replace(/\/\*[\s\S]*?\*\//g, '');

/** The `:root`/`[data-…]` blocks, keyed by their selector. */
function blocks(): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of CSS.matchAll(re)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!selector.includes(':root')) continue;
    const declarations: Record<string, string> = {};
    for (const line of match[2].split(';')) {
      const [name, ...rest] = line.split(':');
      if (!name || rest.length === 0) continue;
      const key = name.trim();
      if (!key.startsWith('--')) continue;
      // Whitespace is not a value: a long shadow may wrap, indented differently per block.
      declarations[key] = rest.join(':').trim().replace(/\s+/g, ' ');
    }
    if (Object.keys(declarations).length > 0) out.set(selector, declarations);
  }
  return out;
}

const ALL_BLOCKS = blocks();

function block(selector: string): Record<string, string> {
  for (const [key, value] of ALL_BLOCKS) {
    if (key === selector || key.endsWith(selector)) return value;
  }
  throw new Error(`missing token block: ${selector}`);
}

/** Dark is the default theme: the first `:root` block. */
const DARK = block(':root');
const LIGHT = block(":root[data-theme='light']");
const LIGHT_MEDIA = block(":root:not([data-theme='dark'])");
const ANDROID = block(":root[data-shell='android']");
const ANDROID_LIGHT = block(":root[data-shell='android'][data-theme='light']");
const ANDROID_LIGHT_MEDIA = block(":root[data-shell='android']:not([data-theme='dark'])");

function resolve(name: string, scope: Record<string, string>): string {
  const value = scope[name] ?? DARK[name];
  if (value === undefined) throw new Error(`unknown token ${name}`);
  const ref = /^var\((--[a-z0-9-]+)\)$/i.exec(value);
  return ref ? resolve(ref[1], scope) : value;
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function rgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join('') : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [first, second] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (first + 0.05) / (second + 0.05);
}

/** A token as a hex colour; an `rgba()` fill is composited over `under`. */
function solid(name: string, scope: Record<string, string>, under?: string): string {
  const value = resolve(name, scope);
  const match = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (!match) return value;
  if (!under) throw new Error(`${name} is translucent: say what it sits on`);
  const alpha = Number(match[4]);
  const base = rgb(under);
  const mixed = [Number(match[1]), Number(match[2]), Number(match[3])].map((part, i) =>
    Math.round(part * alpha + base[i] * (1 - alpha)),
  );
  return `#${mixed.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

/** Ink that carries text, and the surfaces it sits on. */
const INK = [
  '--termru-text',
  '--termru-text-2',
  '--termru-text-3',
  '--termru-accent-text',
  '--termru-live-text',
  '--termru-warn-text',
  '--termru-err-text',
];
const SURFACES = [
  '--termru-base',
  '--termru-side',
  '--termru-raised',
  '--termru-raised-2',
  '--termru-overlay',
];

/** Soft fills and the ink that is set on them (the fill sits on a surface). */
const SOFT: [string, string][] = [
  ['--termru-accent-text', '--termru-accent-soft'],
  ['--termru-live-text', '--termru-live-soft'],
  ['--termru-warn-text', '--termru-warn-soft'],
  ['--termru-err-text', '--termru-err-soft'],
];

/** Every colour slot of the interface (not the terminal, which owns a palette). */
const COLOUR_SLOTS = [
  '--termru-base',
  '--termru-side',
  '--termru-raised',
  '--termru-raised-2',
  '--termru-overlay',
  '--termru-text',
  '--termru-text-2',
  '--termru-text-3',
  '--termru-line',
  '--termru-border',
  '--termru-control-border',
  '--termru-accent',
  '--termru-accent-strong',
  '--termru-accent-text',
  '--termru-accent-ink',
  '--termru-accent-soft',
  '--termru-primary-fill',
  '--termru-primary-fill-hover',
  '--termru-primary-edge',
  '--termru-live',
  '--termru-live-text',
  '--termru-live-soft',
  '--termru-warn',
  '--termru-warn-text',
  '--termru-warn-soft',
  '--termru-err',
  '--termru-err-text',
  '--termru-err-soft',
  '--termru-on-err',
  '--termru-shadow-float',
  '--termru-scrim',
  '--termru-shadow-sheet',
];

/** The geometry the Android snapshot must keep (the desktop may never leak in). */
const ANDROID_GEOMETRY = [
  '--termru-radius-xs',
  '--termru-radius-sm',
  '--termru-radius-input',
  '--termru-radius-button',
  '--termru-radius',
  '--termru-radius-row',
  '--termru-radius-pane',
  '--termru-radius-preview',
  '--termru-radius-lg',
  '--termru-border-w',
  '--termru-focus-w',
  '--termru-focus-offset',
  '--termru-control-h',
  '--termru-input-h',
  '--termru-row-h',
  '--termru-header-h',
  '--termru-sidebar-w',
  '--termru-rail-w',
  '--termru-inspector-w',
  '--termru-status-h',
  '--termru-titlebar-h',
  '--termru-page-inset-x',
  '--termru-page-inset-top',
  '--termru-tabstrip-h',
  '--termru-tab-h',
  '--termru-tool-size',
  '--termru-pane-gap',
  '--termru-divider-w',
  '--termru-pane-head-h',
  '--termru-pane-foot-h',
];

describe('design tokens', () => {
  it('keeps the approved dark palette (the default theme)', () => {
    const spec: Record<string, string> = {
      '--termru-base': '#1d1d24',
      '--termru-side': '#222229',
      '--termru-raised': '#27272d',
      '--termru-raised-2': '#2b2b32',
      '--termru-overlay': '#2d2d34',
      '--termru-text': '#d0d0d6',
      '--termru-text-2': '#a2a3a9',
      '--termru-text-3': '#96969e',
      '--termru-accent': '#9f87ca',
      '--termru-accent-text': '#b7a3dc',
      '--termru-accent-ink': '#1a1820',
      '--termru-live': '#69ba7c',
      '--termru-warn': '#e3b667',
      '--termru-err': '#e2726b',
    };
    for (const [name, hex] of Object.entries(spec)) {
      expect(resolve(name, DARK).toLowerCase(), name).toBe(hex);
    }
    expect(DARK['--termru-line']).toBe('#303035');
    expect(DARK['--termru-accent-soft']).toBe('rgba(159, 135, 202, 0.12)');
  });

  it('keeps the approved light palette', () => {
    const spec: Record<string, string> = {
      '--termru-base': '#f8f5f1',
      '--termru-side': '#f3f0ea',
      '--termru-raised': '#ede9e2',
      '--termru-raised-2': '#e6e2da',
      '--termru-overlay': '#fdfbf7',
      '--termru-text': '#39352f',
      '--termru-text-2': '#5a5651',
      '--termru-text-3': '#625e59',
      '--termru-accent': '#714ca6',
      '--termru-accent-text': '#603b93',
      '--termru-live': '#007834',
      '--termru-warn': '#a06200',
      '--termru-err': '#ba2b2e',
    };
    for (const [name, hex] of Object.entries(spec)) {
      expect(resolve(name, LIGHT).toLowerCase(), name).toBe(hex);
    }
    expect(LIGHT['--termru-line']).toBe('#e3ded7');
    expect(LIGHT['--termru-accent-soft']).toBe('rgba(113, 76, 166, 0.1)');
  });

  it('defines every colour slot in both themes, and the same set for "System"', () => {
    for (const name of COLOUR_SLOTS) {
      expect(DARK[name], `dark token ${name}`).toBeDefined();
      expect(LIGHT[name], `light token ${name}`).toBeDefined();
    }
    // The media-query set and the explicit override must not drift apart.
    expect(LIGHT_MEDIA).toEqual(LIGHT);
  });

  it('keeps every text pair at 4.5:1 or better, on every surface (dark + light)', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      for (const ink of INK) {
        for (const surface of SURFACES) {
          const ratio = contrast(solid(ink, scope), solid(surface, scope));
          expect(
            ratio,
            `${ink} on ${surface} = ${ratio.toFixed(2)}:1 in ${label}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      // The key caps: text, secondary text and the tertiary labels.
      for (const ink of ['--termru-text', '--termru-text-2', '--termru-text-3']) {
        const ratio = contrast(solid(ink, scope), solid('--termru-raised-2', scope));
        expect(
          ratio,
          `${ink} on --termru-raised-2 = ${ratio.toFixed(2)}:1 in ${label}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps the tertiary ink (11 px labels, counts, addresses) at 5:1', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      // The 5:1 floor is for the three surfaces tertiary labels actually sit
      // on. Raised-2 (key caps, hover fills) and overlay (menus, dialogs) are
      // held to the general 4.5:1 floor above; they are small islands, not
      // pages, and pushing text-3 up to 5:1 on them would flatten the scale.
      for (const surface of ['--termru-base', '--termru-side', '--termru-raised']) {
        const ratio = contrast(solid('--termru-text-3', scope), solid(surface, scope));
        expect(
          ratio,
          `--termru-text-3 on ${surface} = ${ratio.toFixed(2)}:1 in ${label}`,
        ).toBeGreaterThanOrEqual(5);
      }
      // Hierarchy: each step is a visible step further back, on every surface.
      for (const surface of SURFACES) {
        const bg = solid(surface, scope);
        const [first, second, third] = ['--termru-text', '--termru-text-2', '--termru-text-3'].map(
          (ink) => contrast(solid(ink, scope), bg),
        );
        expect(first, `text over text-2 on ${surface} in ${label}`).toBeGreaterThan(second + 1);
        expect(second, `text-2 over text-3 on ${surface} in ${label}`).toBeGreaterThan(third + 0.5);
      }
    }
  });

  it('keeps the ink on every soft fill, over every surface, at 4.5:1 or better', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      for (const [ink, fill] of SOFT) {
        for (const surface of SURFACES) {
          const under = solid(surface, scope);
          const ratio = contrast(solid(ink, scope), solid(fill, scope, under));
          expect(
            ratio,
            `${ink} on ${fill} over ${surface} = ${ratio.toFixed(2)}:1 in ${label}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('keeps the text on a filled control at 4.5:1 or better', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      for (const [ink, fill] of [
        ['--termru-accent-ink', '--termru-accent'],
        ['--termru-on-err', '--termru-err'],
      ]) {
        const ratio = contrast(solid(ink, scope), solid(fill, scope));
        expect(
          ratio,
          `${ink} on ${fill} = ${ratio.toFixed(2)}:1 in ${label}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('gives the primary button one flat iris fill in both themes', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
      ['light media', LIGHT_MEDIA],
    ] as const) {
      expect(scope['--termru-primary-fill'], `fill in ${label}`).toBe('var(--termru-accent)');
      expect(scope['--termru-primary-fill-hover'], `hover in ${label}`).toBe(
        'var(--termru-accent-strong)',
      );
      expect(scope['--termru-primary-edge'], `edge in ${label}`).toBe('none');
    }
  });

  it('makes the control edge visible, the panel edge quiet, and the hairline fainter', () => {
    for (const [label, scope] of [
      ['dark', DARK],
      ['light', LIGHT],
    ] as const) {
      const under = solid('--termru-base', scope);
      const control = contrast(solid('--termru-control-border', scope), under);
      const edge = contrast(solid('--termru-border', scope), under);
      const hairline = contrast(solid('--termru-line', scope), under);
      expect(control, `control edge in ${label}`).toBeGreaterThanOrEqual(3);
      expect(edge, `panel edge in ${label}`).toBeGreaterThanOrEqual(1.4);
      expect(hairline, `hairline in ${label}`).toBeLessThan(edge);
    }
  });

  it('carries the geometry and type scale of the brief', () => {
    // Radii: tags 2, controls 4, panels 6, overlays 8, live panes 0.
    expect(DARK['--termru-radius-xs']).toBe('2px');
    expect(DARK['--termru-radius-sm']).toBe('4px');
    expect(DARK['--termru-radius-button']).toBe('4px');
    expect(DARK['--termru-radius-input']).toBe('4px');
    expect(DARK['--termru-radius-row']).toBe('4px');
    expect(DARK['--termru-radius']).toBe('6px');
    expect(DARK['--termru-radius-lg']).toBe('8px');
    expect(DARK['--termru-radius-pane']).toBe('0px');
    // Spacing: 4 / 6 / 8 / 10 / 12 / 16 / 20 / 24 / 28.
    for (const step of [4, 6, 8, 10, 12, 16, 20, 24, 28]) {
      expect(DARK[`--termru-space-${step}`], `space ${step}`).toBe(`${step}px`);
    }
    // The frame of the app.
    expect(DARK['--termru-sidebar-w']).toBe('232px');
    expect(DARK['--termru-rail-w']).toBe('52px');
    expect(DARK['--termru-inspector-w']).toBe('320px');
    expect(DARK['--termru-header-h']).toBe('44px');
    expect(DARK['--termru-row-h']).toBe('44px');
    expect(DARK['--termru-status-h']).toBe('24px');
    expect(DARK['--termru-titlebar-h']).toBe('36px');
    expect(DARK['--termru-control-h']).toBe('28px');
    expect(DARK['--termru-input-h']).toBe('32px');
    // The Sessions page: one 40 px strip, panes edge to edge (a 1 px divider),
    // a 28 px split header and a 28 px status banner.
    expect(DARK['--termru-tabstrip-h']).toBe('40px');
    expect(DARK['--termru-tab-h']).toBe('32px');
    expect(DARK['--termru-tool-size']).toBe('28px');
    expect(DARK['--termru-pane-gap']).toBe('1px');
    expect(DARK['--termru-divider-w']).toBe('var(--termru-pane-gap)');
    expect(DARK['--termru-pane-head-h']).toBe('28px');
    expect(DARK['--termru-pane-foot-h']).toBe('28px');
    expect(DARK['--termru-border-w']).toBe('1px');
    expect(DARK['--termru-focus-w']).toBe('2px');
    // Type: Geist 13/20, 12 secondary, 11 labels, page title 15/600,
    // inspector title 17/600, Geist Mono 12, terminal 13/20.
    expect(DARK['--termru-font-ui']).toMatch(/^'Geist',/);
    expect(DARK['--termru-font-mono']).toMatch(/^'Geist Mono',/);
    expect(DARK['--termru-text-body-size']).toBe('13px');
    expect(DARK['--termru-text-body-lh']).toBe('20px');
    expect(DARK['--termru-text-secondary-size']).toBe('12px');
    expect(DARK['--termru-text-meta-size']).toBe('11px');
    expect(DARK['--termru-text-meta-weight']).toBe('500');
    expect(DARK['--termru-text-title-size']).toBe('15px');
    expect(DARK['--termru-text-title-weight']).toBe('600');
    expect(DARK['--termru-text-heading-size']).toBe('17px');
    expect(DARK['--termru-text-heading-weight']).toBe('600');
    expect(DARK['--termru-text-mono-size']).toBe('12px');
    expect(DARK['--termru-text-terminal-size']).toBe('13px');
    expect(DARK['--termru-text-terminal-lh']).toBe('20px');
  });
});

describe('the Android shell snapshot', () => {
  it('freezes every colour and geometry of the shipped touch shell', () => {
    for (const name of [...COLOUR_SLOTS, '--termru-terminal', ...ANDROID_GEOMETRY]) {
      expect(ANDROID[name], `android token ${name}`).toBeDefined();
    }
    expect(ANDROID['--termru-base']).toBe('#0e0f11');
    expect(ANDROID['--termru-text']).toBe('#ecebe7');
    expect(ANDROID['--termru-accent']).toBe('#cbb68c');
    expect(ANDROID['--termru-terminal']).toBe('#0b0c0d');
    expect(ANDROID['--termru-pane-gap']).toBe('6px');
    expect(ANDROID['--termru-pane-head-h']).toBe('34px');
    expect(ANDROID['--termru-radius-pane']).toBe('12px');
    expect(ANDROID['--termru-header-h']).toBe('56px');
    expect(ANDROID['--termru-sidebar-w']).toBe('236px');
    // The explicit light override and the operating-system one are one set.
    expect(ANDROID_LIGHT_MEDIA).toEqual(ANDROID_LIGHT);
    expect(ANDROID_LIGHT['--termru-base']).toBe('#f8f7f4');
    expect(ANDROID_LIGHT['--termru-terminal']).toBe('#fcfbf8');
  });
});

const ANSI_SLOTS = [
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

const ALL_SLOTS = ['black', ...ANSI_SLOTS] as const;

describe('terminal themes', () => {
  it('ships the eleven curated palettes with Dracula as the default', () => {
    expect(TERMINAL_THEMES).toHaveLength(11);
    expect(new Set(TERMINAL_THEMES.map((theme) => theme.id)).size).toBe(11);
    expect(TERMINAL_THEMES.map((theme) => theme.label)).toEqual([
      'Dracula',
      'One Dark',
      'Nord',
      'Gruvbox Dark',
      'Tokyo Night',
      'Catppuccin Mocha',
      'Rosé Pine',
      'Kanagawa',
      'Solarized Dark',
      'Alucard',
      'Solarized Light',
    ]);
    expect(TERMINAL_THEMES[0].id).toBe('dracula');
    expect(terminalThemeById('dracula')).toBe(TERMINAL_THEMES[0]);
    expect(terminalThemeById('does-not-exist')).toBe(TERMINAL_THEMES[0]);
    expect(terminalThemeById(undefined)).toBe(TERMINAL_THEMES[0]);
  });

  it('resolves the desktop by id, and Android by the interface theme only', () => {
    expect(resolveTerminalTheme('nord', true).id).toBe('nord');
    expect(resolveTerminalTheme('nord', false).id).toBe('nord');
    // The test runs the desktop shell (no Tauri Android platform).
    expect(resolveTerminalTheme('solarized-light', true).id).toBe('solarized-light');
    // The shipped Android pair is frozen.
    expect(LEGACY_DARK_TERMINAL_THEME.background).toBe('#0B0C0D');
    expect(LEGACY_DARK_TERMINAL_THEME.cursor).toBe('#CBB68C');
    expect(LEGACY_LIGHT_TERMINAL_THEME.background).toBe('#FCFBF8');
    expect(LEGACY_LIGHT_TERMINAL_THEME.red).toBe('#C4473D');
  });

  it('fills the 16 ANSI slots in every palette', () => {
    for (const theme of TERMINAL_THEMES) {
      for (const slot of ALL_SLOTS) {
        expect((theme.colors as Record<string, string>)[slot], `${theme.id} ${slot}`).toMatch(
          /^#[0-9A-F]{6}$/,
        );
      }
      expect(theme.colors.background).toMatch(/^#[0-9A-F]{6}$/);
      expect(theme.colors.foreground).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('keeps every readable ANSI colour at 4.5:1 on its own background', () => {
    for (const theme of TERMINAL_THEMES) {
      const background = theme.colors.background as string;
      for (const slot of ANSI_SLOTS) {
        const colour = (theme.colors as Record<string, string>)[slot];
        expect(
          contrast(colour, background),
          `${theme.id} ${slot} ${colour}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      const foreground = theme.colors.foreground as string;
      expect(contrast(foreground, background), `${theme.id} foreground`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it('keeps the cursor visible and the foreground readable on the selection', () => {
    for (const theme of TERMINAL_THEMES) {
      const background = theme.colors.background as string;
      const foreground = theme.colors.foreground as string;
      const cursor = theme.colors.cursor as string;
      const selection = theme.colors.selectionBackground as string;
      expect(contrast(cursor, background), `${theme.id} cursor`).toBeGreaterThanOrEqual(3);
      expect(contrast(foreground, selection), `${theme.id} selection`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(selection, background), `${theme.id} selection surface`).toBeGreaterThan(
        1.05,
      );
      expect(theme.colors.cursorAccent).toBe(background);
    }
  });

  it('tunes the canonical Dracula bright black until it reads', () => {
    const dracula = terminalThemeById('dracula');
    expect(dracula.colors.background).toBe('#282A36');
    expect(dracula.colors.foreground).toBe('#F8F8F2');
    expect(dracula.colors.red).toBe('#FF5555');
    // The canonical #6272A4 is about 3:1 on #282A36; the pass lifts it.
    expect(dracula.colors.brightBlack).not.toBe('#6272A4');
    expect(contrast(dracula.colors.brightBlack as string, '#282A36')).toBeGreaterThanOrEqual(4.5);
  });

  it('marks each palette light or dark by its own background', () => {
    for (const theme of TERMINAL_THEMES) {
      expect(luminance(theme.colors.background as string) < 0.5, theme.id).toBe(theme.dark);
    }
    expect(terminalThemeById('alucard').dark).toBe(false);
    expect(terminalThemeById('solarized-light').dark).toBe(false);
  });
});
