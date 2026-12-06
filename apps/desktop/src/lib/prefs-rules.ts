/**
 * The rules of the terminal preferences that have a typed value: the fonts the
 * list offers and what a size, a line height, a scrollback and a font list may
 * be. The desktop page keeps its own copy of these messages (they must read the
 * same); the Android settings pages share this module. Pure: no store, no IPC.
 */
/** The marker of "Other…" in the font list. */
export const CUSTOM_FONT = '__custom__';

/** Fonts a terminal can use. Geist Mono (the default) and IBM Plex Mono are bundled. */
export const FONTS: { value: string; label: string }[] = [
  { value: 'Geist Mono, monospace', label: 'Geist Mono' },
  { value: 'IBM Plex Mono, monospace', label: 'IBM Plex Mono' },
  {
    value: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    label: 'System monospace',
  },
  { value: 'JetBrains Mono, monospace', label: 'JetBrains Mono' },
  { value: 'Fira Code, monospace', label: 'Fira Code' },
  { value: 'Cascadia Code, monospace', label: 'Cascadia Code' },
  { value: 'DejaVu Sans Mono, monospace', label: 'DejaVu Sans Mono' },
  { value: 'Menlo, monospace', label: 'Menlo' },
  { value: 'Consolas, monospace', label: 'Consolas' },
];

export const FONT_SIZE = { min: 6, max: 72 } as const;
export const LINE_HEIGHT = { min: 1, max: 3, step: 0.05 } as const;
export const SCROLLBACK = { min: 1000, max: 1_000_000 } as const;

export type Parsed = { ok: true; value: number } | { ok: false; error: string };

/** 10000 reads as 10,000. */
export function grouped(value: number): string {
  return value.toLocaleString('en-US');
}

/** The name of a font as the list shows it (the family text when it is a custom one). */
export function fontLabel(family: string): string {
  return FONTS.find((font) => font.value === family)?.label ?? family;
}

export function parseFontSize(text: string): Parsed {
  const value = Number(text);
  if (
    text.trim() === '' ||
    !Number.isInteger(value) ||
    value < FONT_SIZE.min ||
    value > FONT_SIZE.max
  ) {
    return { ok: false, error: 'Size is a whole number from 6 to 72.' };
  }
  return { ok: true, value };
}

export function parseLineHeight(text: string): Parsed {
  const value = Number(text);
  if (
    text.trim() === '' ||
    !Number.isFinite(value) ||
    value < LINE_HEIGHT.min ||
    value > LINE_HEIGHT.max
  ) {
    return { ok: false, error: 'Line height is a number from 1.0 to 3.0.' };
  }
  // Two decimals are what a row height can show.
  return { ok: true, value: Math.round(value * 100) / 100 };
}

export function parseScrollback(text: string): Parsed {
  const plain = text.replace(/[,\s]/g, '');
  const value = Number(plain);
  if (plain === '' || !/^\d+$/.test(plain) || value < SCROLLBACK.min || value > SCROLLBACK.max) {
    return { ok: false, error: 'Scrollback is a whole number from 1,000 to 1,000,000 lines.' };
  }
  return { ok: true, value };
}

/** The reason a custom font list is refused, or `null` (an empty one means the default). */
export function fontFamilyError(text: string): string | null {
  if ([...text.trim()].length > 128) return 'Font family must be at most 128 characters.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    return 'Font family must not contain control characters.';
  }
  return null;
}
