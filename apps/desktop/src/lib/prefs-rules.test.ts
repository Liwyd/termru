import { describe, expect, it } from 'vitest';
import {
  FONTS,
  fontFamilyError,
  fontLabel,
  grouped,
  parseFontSize,
  parseLineHeight,
  parseScrollback,
} from './prefs-rules';

describe('the rules of the typed terminal preferences', () => {
  it('accepts a font size from 6 to 72 and nothing else', () => {
    expect(parseFontSize('13')).toEqual({ ok: true, value: 13 });
    expect(parseFontSize('6')).toEqual({ ok: true, value: 6 });
    expect(parseFontSize('72')).toEqual({ ok: true, value: 72 });
    for (const bad of ['', ' ', '5', '73', '13.5', 'abc']) {
      expect(parseFontSize(bad)).toEqual({
        ok: false,
        error: 'Size is a whole number from 6 to 72.',
      });
    }
  });

  it('accepts a line height from 1.0 to 3.0, rounded to two decimals', () => {
    expect(parseLineHeight('1.3')).toEqual({ ok: true, value: 1.3 });
    expect(parseLineHeight('1.333')).toEqual({ ok: true, value: 1.33 });
    expect(parseLineHeight('3')).toEqual({ ok: true, value: 3 });
    for (const bad of ['', '0.9', '3.01', 'x']) {
      expect(parseLineHeight(bad).ok).toBe(false);
    }
  });

  it('reads a scrollback with or without separators, from 1,000 to 1,000,000', () => {
    expect(parseScrollback('10,000')).toEqual({ ok: true, value: 10_000 });
    expect(parseScrollback('10 000')).toEqual({ ok: true, value: 10_000 });
    expect(parseScrollback('1000000')).toEqual({ ok: true, value: 1_000_000 });
    for (const bad of ['', '999', '1000001', '1e4', '12.5', '-5000']) {
      expect(parseScrollback(bad)).toEqual({
        ok: false,
        error: 'Scrollback is a whole number from 1,000 to 1,000,000 lines.',
      });
    }
  });

  it('groups digits and names fonts', () => {
    expect(grouped(10000)).toBe('10,000');
    expect(fontLabel(FONTS[0].value)).toBe('Geist Mono');
    expect(fontLabel('Iosevka, monospace')).toBe('Iosevka, monospace');
  });

  it('refuses a font list that is too long or has control characters', () => {
    expect(fontFamilyError('Iosevka, monospace')).toBeNull();
    expect(fontFamilyError('')).toBeNull();
    expect(fontFamilyError('a'.repeat(129))).toBe('Font family must be at most 128 characters.');
    expect(fontFamilyError('Iosevka\u0007')).toBe(
      'Font family must not contain control characters.',
    );
  });
});
