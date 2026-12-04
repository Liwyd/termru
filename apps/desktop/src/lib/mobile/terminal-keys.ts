export interface TerminalModifiers {
  ctrl: boolean;
  alt: boolean;
}

export type TerminalKey = 'Escape' | 'Tab' | 'ArrowLeft' | 'ArrowUp' | 'ArrowDown' | 'ArrowRight';

const cursorKeys: Record<Exclude<TerminalKey, 'Escape' | 'Tab'>, string> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
};

/** Apply sticky modifiers to the next character emitted by the IME. */
export function withModifiers(data: string, { ctrl, alt }: TerminalModifiers): string {
  // An IME may commit several characters at once. Leave such text intact.
  if (!/^[\x20-\x7e]$/u.test(data)) return data;
  let key = data;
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
  modifiers: TerminalModifiers,
  applicationCursor: boolean,
): string {
  if (key === 'Escape' || key === 'Tab') {
    const character = key === 'Escape' ? '\x1b' : '\t';
    return modifiers.alt ? `\x1b${character}` : character;
  }
  const suffix = cursorKeys[key];
  const mode = 1 + (modifiers.alt ? 2 : 0) + (modifiers.ctrl ? 4 : 0);
  if (mode !== 1) return `\x1b[1;${mode}${suffix}`;
  return `\x1b${applicationCursor ? 'O' : '['}${suffix}`;
}
