import { describe, expect, it } from 'vitest';
import { encodeTerminalKey, noTerminalModifiers, withModifiers } from './terminal-keys';

describe('Android terminal keys', () => {
  const none = noTerminalModifiers;
  const both = { ...none, ctrl: true, alt: true };

  it('encodes control and alt with printable IME input', () => {
    expect(withModifiers('c', both)).toBe('\x1b\x03');
    expect(withModifiers(' ', { ...none, ctrl: true })).toBe('\x00');
    expect(withModifiers('[', { ...none, ctrl: true })).toBe('\x1b');
    expect(withModifiers('?', { ...none, ctrl: true })).toBe('\x7f');
    expect(withModifiers('مرحبا', both)).toBe('مرحبا');
    expect(withModifiers('\x1b[A', both)).toBe('\x1b[A');
  });

  it('honors the active cursor mode and xterm modifier encoding', () => {
    expect(encodeTerminalKey('ArrowUp', none, false)).toBe('\x1b[A');
    expect(encodeTerminalKey('ArrowUp', none, true)).toBe('\x1bOA');
    expect(encodeTerminalKey('ArrowLeft', both, true)).toBe('\x1b[1;7D');
    expect(encodeTerminalKey('Tab', { ...none, alt: true }, false)).toBe('\x1b\t');
  });
  it('encodes Shift, Enter, and page navigation', () => {
    const shift = { ...none, shift: true };
    expect(withModifiers('a', shift)).toBe('A');
    expect(withModifiers('2', shift)).toBe('@');
    expect(encodeTerminalKey('Tab', shift, false)).toBe('\x1b[Z');
    expect(encodeTerminalKey('Enter', none, false)).toBe('\r');
    expect(encodeTerminalKey('ArrowRight', { ...both, shift: true }, true)).toBe('\x1b[1;8C');
    expect(encodeTerminalKey('PageDown', shift, false)).toBe('\x1b[6;2~');
  });
});
