import type { ITheme } from '@xterm/xterm';
import { isAndroidShell } from '../platform';

/**
 * The terminal palettes.
 *
 * Desktop ships a curated set of eleven well-known themes; Dracula is the
 * default and the ten others are one select away in Preferences. Each palette
 * is canonical, then run through one deterministic legibility pass:
 *
 * - every ANSI colour that is read as text holds at least 4.5:1 on the
 *   palette's background (the `black` slot is the reverse-video background
 *   and is kept canonical; the light palettes ship it dark enough to read);
 * - the cursor holds at least 3:1, so it is visible without relying on blink;
 * - the selection background stands off the background (1.05:1), and the
 *   foreground reads on it at 4.5:1 (the foreground moves only if it must).
 *
 * The pass only ever moves a colour toward the palette's own light or dark
 * pole, in 1 % steps, so it is reproducible: the same canonical palette always
 * produces the same tuned one. `design-tokens.test.ts` checks every result.
 *
 * Android is frozen on the shipped "Obsidian Mobile" palettes below; it
 * ignores the `terminal.theme` preference entirely (see `resolveTerminalTheme`).
 */

export interface TerminalThemeDefinition {
  /** The stable id stored in `terminal.theme`. */
  id: string;
  label: string;
  /** The palette is light (its background is light): find decorations follow it. */
  dark: boolean;
  colors: ITheme;
}

type AnsiSlot =
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite';

type Palette = ITheme &
  Record<AnsiSlot, string> & {
    background: string;
    foreground: string;
    cursor: string;
    selectionBackground: string;
  };

/** The minimum contrast of text on a terminal background. */
const READABLE = 4.5;
/** A cursor is a shape, not text: 3:1 is the graphical-object floor. */
const VISIBLE = 3;
/** A selection is a surface: it must stand off the background to be seen. */
const VISIBLE_SURFACE = 1.05;

function rgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function hex(parts: [number, number, number]): string {
  return `#${parts
    .map((part) =>
      Math.max(0, Math.min(255, Math.round(part)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();
}

/** Blends `from` toward `to`; `amount` 0 keeps `from`, 1 gives `to`. */
function mix(from: string, to: string, amount: number): string {
  const [r1, g1, b1] = rgb(from);
  const [r2, g2, b2] = rgb(to);
  return hex([r1 + (r2 - r1) * amount, g1 + (g2 - g1) * amount, b1 + (b2 - b1) * amount]);
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(colour: string): number {
  const [r, g, b] = rgb(colour);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [first, second] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (first + 0.05) / (second + 0.05);
}

/**
 * Moves `colour` toward the background's opposite pole until it reads at
 * `minimum`. A dark palette lightens, a light palette darkens: the hue is
 * kept, only its value moves.
 */
function ensure(colour: string, background: string, minimum: number): string {
  if (contrast(colour, background) >= minimum) return colour.toUpperCase();
  const pole = luminance(background) < 0.5 ? '#FFFFFF' : '#000000';
  for (let step = 1; step <= 100; step += 1) {
    const candidate = mix(colour, pole, step / 100);
    if (contrast(candidate, background) >= minimum) return candidate;
  }
  return pole;
}

/** The selection surface: visible against the background and legible under the text. */
function legibleSelection(
  selection: string,
  foreground: string,
  background: string,
): { selection: string; foreground: string } {
  let surface = selection.toUpperCase();
  // A selection that is nearly the background cannot be seen. Move it away
  // from the background, in 1 % steps, until the two are distinct.
  if (contrast(surface, background) < VISIBLE_SURFACE) {
    const pole = luminance(background) < 0.5 ? '#FFFFFF' : '#000000';
    for (let step = 1; step <= 100; step += 1) {
      const candidate = mix(surface, pole, step / 100);
      if (contrast(candidate, background) >= VISIBLE_SURFACE) {
        surface = candidate;
        break;
      }
    }
  }
  // Then the foreground has to read on the selection. Moving it away from the
  // selection also moves it away from the background (the two are on the same
  // side), so the text stays readable on both.
  let ink = foreground;
  if (contrast(ink, surface) < READABLE) {
    const pole = luminance(surface) < 0.5 ? '#FFFFFF' : '#000000';
    for (let step = 1; step <= 100; step += 1) {
      const candidate = mix(ink, pole, step / 100);
      if (contrast(candidate, surface) >= READABLE) {
        ink = candidate;
        break;
      }
    }
  }
  return { selection: surface, foreground: ink };
}

const READABLE_SLOTS: AnsiSlot[] = [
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
];

/**
 * The canonical palette plus the legibility pass. `black` is kept as the
 * reverse-video background; every other slot that carries text is tuned.
 */
function legible(colours: Palette): ITheme {
  const background = colours.background.toUpperCase();
  let foreground = ensure(colours.foreground, background, READABLE);
  const selection = legibleSelection(colours.selectionBackground, foreground, background);
  foreground = selection.foreground;
  const tuned: Record<string, string> = {
    background,
    foreground,
    cursor: ensure(colours.cursor, background, VISIBLE),
    cursorAccent: background,
    selectionBackground: selection.selection,
    selectionForeground: foreground,
    black: colours.black.toUpperCase(),
  };
  for (const slot of READABLE_SLOTS) tuned[slot] = ensure(colours[slot], background, READABLE);
  return tuned as ITheme;
}

const DRACULA: Palette = {
  background: '#282A36',
  foreground: '#F8F8F2',
  cursor: '#F8F8F2',
  cursorAccent: '#282A36',
  selectionBackground: '#44475A',
  black: '#21222C',
  red: '#FF5555',
  green: '#50FA7B',
  yellow: '#F1FA8C',
  blue: '#BD93F9',
  magenta: '#FF79C6',
  cyan: '#8BE9FD',
  white: '#F8F8F2',
  brightBlack: '#6272A4',
  brightRed: '#FF6E6E',
  brightGreen: '#69FF94',
  brightYellow: '#FFFFA5',
  brightBlue: '#D6ACFF',
  brightMagenta: '#FF92DF',
  brightCyan: '#A4FFFF',
  brightWhite: '#FFFFFF',
};

const ONE_DARK: Palette = {
  background: '#282C34',
  foreground: '#ABB2BF',
  cursor: '#528BFF',
  cursorAccent: '#282C34',
  selectionBackground: '#3E4451',
  black: '#282C34',
  red: '#E06C75',
  green: '#98C379',
  yellow: '#E5C07B',
  blue: '#61AFEF',
  magenta: '#C678DD',
  cyan: '#56B6C2',
  white: '#ABB2BF',
  brightBlack: '#5C6370',
  brightRed: '#E06C75',
  brightGreen: '#98C379',
  brightYellow: '#E5C07B',
  brightBlue: '#61AFEF',
  brightMagenta: '#C678DD',
  brightCyan: '#56B6C2',
  brightWhite: '#FFFFFF',
};

const NORD: Palette = {
  background: '#2E3440',
  foreground: '#D8DEE9',
  cursor: '#D8DEE9',
  cursorAccent: '#2E3440',
  selectionBackground: '#434C5E',
  black: '#3B4252',
  red: '#BF616A',
  green: '#A3BE8C',
  yellow: '#EBCB8B',
  blue: '#81A1C1',
  magenta: '#B48EAD',
  cyan: '#88C0D0',
  white: '#E5E9F0',
  brightBlack: '#4C566A',
  brightRed: '#BF616A',
  brightGreen: '#A3BE8C',
  brightYellow: '#EBCB8B',
  brightBlue: '#81A1C1',
  brightMagenta: '#B48EAD',
  brightCyan: '#8FBCBB',
  brightWhite: '#ECEFF4',
};

const GRUVBOX_DARK: Palette = {
  background: '#282828',
  foreground: '#EBDBB2',
  cursor: '#EBDBB2',
  cursorAccent: '#282828',
  selectionBackground: '#504945',
  black: '#282828',
  red: '#CC241D',
  green: '#98971A',
  yellow: '#D79921',
  blue: '#458588',
  magenta: '#B16286',
  cyan: '#689D6A',
  white: '#A89984',
  brightBlack: '#928374',
  brightRed: '#FB4934',
  brightGreen: '#B8BB26',
  brightYellow: '#FABD2F',
  brightBlue: '#83A598',
  brightMagenta: '#D3869B',
  brightCyan: '#8EC07C',
  brightWhite: '#EBDBB2',
};

const TOKYO_NIGHT: Palette = {
  background: '#1A1B26',
  foreground: '#C0CAF5',
  cursor: '#C0CAF5',
  cursorAccent: '#1A1B26',
  selectionBackground: '#33467C',
  black: '#15161E',
  red: '#F7768E',
  green: '#9ECE6A',
  yellow: '#E0AF68',
  blue: '#7AA2F7',
  magenta: '#BB9AF7',
  cyan: '#7DCFFF',
  white: '#A9B1D6',
  brightBlack: '#414868',
  brightRed: '#F7768E',
  brightGreen: '#9ECE6A',
  brightYellow: '#E0AF68',
  brightBlue: '#7AA2F7',
  brightMagenta: '#BB9AF7',
  brightCyan: '#7DCFFF',
  brightWhite: '#C0CAF5',
};

const CATPPUCCIN_MOCHA: Palette = {
  background: '#1E1E2E',
  foreground: '#CDD6F4',
  cursor: '#F5E0DC',
  cursorAccent: '#1E1E2E',
  selectionBackground: '#585B70',
  black: '#45475A',
  red: '#F38BA8',
  green: '#A6E3A1',
  yellow: '#F9E2AF',
  blue: '#89B4FA',
  magenta: '#F5C2E7',
  cyan: '#94E2D5',
  white: '#BAC2DE',
  brightBlack: '#585B70',
  brightRed: '#F38BA8',
  brightGreen: '#A6E3A1',
  brightYellow: '#F9E2AF',
  brightBlue: '#89B4FA',
  brightMagenta: '#F5C2E7',
  brightCyan: '#94E2D5',
  brightWhite: '#A6ADC8',
};

const ROSE_PINE: Palette = {
  background: '#191724',
  foreground: '#E0DEF4',
  cursor: '#524F67',
  cursorAccent: '#191724',
  selectionBackground: '#403D52',
  black: '#26233A',
  red: '#EB6F92',
  green: '#31748F',
  yellow: '#F6C177',
  blue: '#9CCFD8',
  magenta: '#C4A7E7',
  cyan: '#EBBCBA',
  white: '#E0DEF4',
  brightBlack: '#6E6A86',
  brightRed: '#EB6F92',
  brightGreen: '#31748F',
  brightYellow: '#F6C177',
  brightBlue: '#9CCFD8',
  brightMagenta: '#C4A7E7',
  brightCyan: '#EBBCBA',
  brightWhite: '#E0DEF4',
};

const KANAGAWA: Palette = {
  background: '#1F1F28',
  foreground: '#DCD7BA',
  cursor: '#C8C093',
  cursorAccent: '#1F1F28',
  selectionBackground: '#2D4F67',
  black: '#16161D',
  red: '#C34043',
  green: '#76946A',
  yellow: '#C0A36E',
  blue: '#7E9CD8',
  magenta: '#957FB8',
  cyan: '#6A9589',
  white: '#C8C093',
  brightBlack: '#727169',
  brightRed: '#E82424',
  brightGreen: '#98BB6C',
  brightYellow: '#E6C384',
  brightBlue: '#7FB4CA',
  brightMagenta: '#938AA9',
  brightCyan: '#7AA89F',
  brightWhite: '#DCD7BA',
};

const SOLARIZED_DARK: Palette = {
  background: '#002B36',
  foreground: '#839496',
  cursor: '#93A1A1',
  cursorAccent: '#002B36',
  selectionBackground: '#073642',
  black: '#073642',
  red: '#DC322F',
  green: '#859900',
  yellow: '#B58900',
  blue: '#268BD2',
  magenta: '#D33682',
  cyan: '#2AA198',
  white: '#EEE8D5',
  brightBlack: '#586E75',
  brightRed: '#CB4B16',
  brightGreen: '#586E75',
  brightYellow: '#657B83',
  brightBlue: '#839496',
  brightMagenta: '#6C71C4',
  brightCyan: '#93A1A1',
  brightWhite: '#FDF6E3',
};

const ALUCARD: Palette = {
  background: '#FFFBEB',
  foreground: '#1F1F1F',
  cursor: '#6C664B',
  cursorAccent: '#FFFBEB',
  selectionBackground: '#EDE5C8',
  black: '#1F1F1F',
  red: '#CB3A2A',
  green: '#14710A',
  yellow: '#846E15',
  blue: '#1F6FBF',
  magenta: '#A31485',
  cyan: '#1A7A78',
  white: '#6C664B',
  brightBlack: '#6C664B',
  brightRed: '#A62A1C',
  brightGreen: '#0F5A08',
  brightYellow: '#6B5910',
  brightBlue: '#185CA0',
  brightMagenta: '#85106C',
  brightCyan: '#146462',
  brightWhite: '#1F1F1F',
};

const SOLARIZED_LIGHT: Palette = {
  background: '#FDF6E3',
  foreground: '#657B83',
  cursor: '#586E75',
  cursorAccent: '#FDF6E3',
  selectionBackground: '#EEE8D5',
  black: '#073642',
  red: '#DC322F',
  green: '#859900',
  yellow: '#B58900',
  blue: '#268BD2',
  magenta: '#D33682',
  cyan: '#2AA198',
  white: '#EEE8D5',
  brightBlack: '#93A1A1',
  brightRed: '#CB4B16',
  brightGreen: '#586E75',
  brightYellow: '#657B83',
  brightBlue: '#839496',
  brightMagenta: '#6C71C4',
  brightCyan: '#93A1A1',
  brightWhite: '#586E75',
};

function define(
  id: string,
  label: string,
  dark: boolean,
  palette: Palette,
): TerminalThemeDefinition {
  return { id, label, dark, colors: legible(palette) };
}

/**
 * The eleven desktop themes, in the order of the picker. Dracula first: it is
 * the default, and the iris accent of the interface is drawn from it.
 */
export const TERMINAL_THEMES: readonly TerminalThemeDefinition[] = [
  define('dracula', 'Dracula', true, DRACULA),
  define('one-dark', 'One Dark', true, ONE_DARK),
  define('nord', 'Nord', true, NORD),
  define('gruvbox-dark', 'Gruvbox Dark', true, GRUVBOX_DARK),
  define('tokyo-night', 'Tokyo Night', true, TOKYO_NIGHT),
  define('catppuccin-mocha', 'Catppuccin Mocha', true, CATPPUCCIN_MOCHA),
  define('rose-pine', 'Rosé Pine', true, ROSE_PINE),
  define('kanagawa', 'Kanagawa', true, KANAGAWA),
  define('solarized-dark', 'Solarized Dark', true, SOLARIZED_DARK),
  define('alucard', 'Alucard', false, ALUCARD),
  define('solarized-light', 'Solarized Light', false, SOLARIZED_LIGHT),
];

export const DEFAULT_TERMINAL_THEME_ID = 'dracula';

/** The theme of an id; an unknown id (an older or newer record) is Dracula. */
export function terminalThemeById(id: string | null | undefined): TerminalThemeDefinition {
  return (
    TERMINAL_THEMES.find((theme) => theme.id === id) ??
    (TERMINAL_THEMES[0] as TerminalThemeDefinition)
  );
}

/**
 * Android keeps the palettes it shipped with: the terminal follows the
 * interface's dark/light choice, not `terminal.theme`.
 */
export const LEGACY_DARK_TERMINAL_THEME = {
  background: '#0B0C0D',
  foreground: '#ECEBE7',
  cursor: '#CBB68C',
  cursorAccent: '#0B0C0D',
  selectionBackground: '#3A3424',
  black: '#2A2B30',
  red: '#E7796F',
  green: '#8FD6A8',
  yellow: '#E2B46C',
  blue: '#8FB5E6',
  magenta: '#C3A2E6',
  cyan: '#84CFD0',
  white: '#A3A199',
  brightBlack: '#7D7C76',
  brightRed: '#F19088',
  brightGreen: '#A6E3BB',
  brightYellow: '#EFC787',
  brightBlue: '#A8C8EE',
  brightMagenta: '#D3B8EE',
  brightCyan: '#A0DFE0',
  brightWhite: '#ECEBE7',
} as const satisfies ITheme;

export const LEGACY_LIGHT_TERMINAL_THEME = {
  background: '#FCFBF8',
  foreground: '#17161A',
  cursor: '#8A7142',
  cursorAccent: '#FCFBF8',
  selectionBackground: '#E6DCC4',
  black: '#17161A',
  red: '#C4473D',
  green: '#2D8052',
  yellow: '#9A6A14',
  blue: '#2F63A8',
  magenta: '#7A4FB0',
  cyan: '#1C7474',
  white: '#5F5D57',
  brightBlack: '#68665F',
  brightRed: '#C4473D',
  brightGreen: '#2D8052',
  brightYellow: '#9A6A14',
  brightBlue: '#2F63A8',
  brightMagenta: '#7A4FB0',
  brightCyan: '#1C7474',
  brightWhite: '#17161A',
} as const satisfies ITheme;

const LEGACY_DARK = {
  id: 'legacy-dark',
  label: 'Obsidian Dark',
  dark: true,
  colors: LEGACY_DARK_TERMINAL_THEME,
} as const satisfies TerminalThemeDefinition;

const LEGACY_LIGHT = {
  id: 'legacy-light',
  label: 'Obsidian Light',
  dark: false,
  colors: LEGACY_LIGHT_TERMINAL_THEME,
} as const satisfies TerminalThemeDefinition;

/**
 * The palette the running shell uses. Android resolves the shipped palettes
 * from the interface theme; the desktop resolves the chosen theme id.
 */
export function resolveTerminalTheme(
  themeId: string | null | undefined,
  interfaceDark: boolean,
): TerminalThemeDefinition {
  if (isAndroidShell()) return interfaceDark ? LEGACY_DARK : LEGACY_LIGHT;
  return terminalThemeById(themeId);
}

/**
 * The colours of find-in-terminal matches (`#RRGGBB`, as the search addon
 * requires). Warm yellow reads as "found" on both backgrounds without
 * borrowing the accent or the selection colour.
 */
export function searchDecorations(dark: boolean) {
  return dark
    ? {
        matchBackground: '#4D4220',
        matchBorder: '#6B5A2A',
        matchOverviewRuler: '#D9A552',
        activeMatchBackground: '#8F6F1C',
        activeMatchBorder: '#D9A552',
        activeMatchColorOverviewRuler: '#F2C94C',
      }
    : {
        matchBackground: '#EBDDAA',
        matchBorder: '#D8C27A',
        matchOverviewRuler: '#C9A64A',
        activeMatchBackground: '#E3B341',
        activeMatchBorder: '#B8892B',
        activeMatchColorOverviewRuler: '#B8892B',
      };
}
