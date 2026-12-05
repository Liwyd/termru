export interface TerminalModifiers {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export const noTerminalModifiers: TerminalModifiers = { ctrl: false, alt: false, shift: false };

export type TerminalKey =
  | 'Escape'
  | 'Tab'
  | 'Enter'
  | 'ArrowLeft'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowRight'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown';

const cursorKeys = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
  Home: 'H',
  End: 'F',
} as const;

const shiftedSymbols: Record<string, string> = {
  '`': '~',
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
  '-': '_',
  '=': '+',
  '[': '{',
  ']': '}',
  '\\': '|',
  ';': ':',
  "'": '"',
  ',': '<',
  '.': '>',
  '/': '?',
};

/** Apply one-shot modifiers to a printable character emitted by the IME. */
export function withModifiers(data: string, { ctrl, alt, shift }: TerminalModifiers): string {
  if (!/^[\x20-\x7e]$/u.test(data)) return data;
  let key = shift ? (shiftedSymbols[data] ?? data.toUpperCase()) : data;
  if (ctrl) {
    if (key === ' ') key = '\x00';
    else if (key === '?') key = '\x7f';
    else if (/^[A-Z@[\\\]^_]$/u.test(key.toUpperCase())) {
      key = String.fromCharCode(key.toUpperCase().charCodeAt(0) & 0x1f);
    }
  }
  return alt ? `\x1b${key}` : key;
}

/** Encode toolbar keys as an xterm keyboard would in the current cursor mode. */
export function encodeTerminalKey(
  key: TerminalKey,
  { ctrl, alt, shift }: TerminalModifiers,
  applicationCursor: boolean,
): string {
  if (key === 'Escape' || key === 'Tab' || key === 'Enter') {
    const character = key === 'Escape' ? '\x1b' : key === 'Enter' ? '\r' : shift ? '\x1b[Z' : '\t';
    return alt ? `\x1b${character}` : character;
  }
  const mode = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  if (key === 'PageUp' || key === 'PageDown') {
    const page = key === 'PageUp' ? '5' : '6';
    return mode === 1 ? `\x1b[${page}~` : `\x1b[${page};${mode}~`;
  }
  const suffix = cursorKeys[key];
  if (mode !== 1) return `\x1b[1;${mode}${suffix}`;
  return `\x1b${applicationCursor ? 'O' : '['}${suffix}`;
}
