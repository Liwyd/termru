import { describe, expect, it } from 'vitest';
import { formatFullTime, formatMode, formatModified, formatSize, percent } from './format';

describe('sizes', () => {
  it('writes bytes whole and everything else with three digits at most', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(1023)).toBe('1023 B');
    expect(formatSize(1024)).toBe('1 KB');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(12_345_678)).toBe('11.8 MB');
    expect(formatSize(104_857_600)).toBe('100 MB');
    expect(formatSize(5 * 1024 ** 3)).toBe('5 GB');
    expect(formatSize(3 * 1024 ** 5)).toBe('3072 TB');
  });

  it('shows a dash for what is not a size', () => {
    expect(formatSize(-1)).toBe('—');
    expect(formatSize(Number.NaN)).toBe('—');
  });
});

describe('progress', () => {
  it('is a whole number of percent, kept in range, and zero without a total', () => {
    expect(percent(0, 100)).toBe(0);
    expect(percent(50, 200)).toBe(25);
    expect(percent(99.9, 100)).toBe(99);
    expect(percent(150, 100)).toBe(100);
    expect(percent(10, 0)).toBe(0);
    expect(percent(-5, 100)).toBe(0);
  });
});

describe('times', () => {
  const now = new Date(2026, 10, 28, 12, 0, 0).getTime();
  const at = (y: number, m: number, d: number, h = 0, min = 0) =>
    new Date(y, m - 1, d, h, min).getTime() / 1000;

  it('shows the time for a recent file and the year for an old one', () => {
    expect(formatModified(at(2026, 11, 27, 9, 5), now)).toBe('Nov 27 09:05');
    expect(formatModified(at(2026, 6, 3, 14, 30), now)).toBe('Jun  3 14:30');
    expect(formatModified(at(2024, 2, 9, 8, 0), now)).toBe('Feb  9  2024');
  });

  it('shows a dash when the server did not say', () => {
    expect(formatModified(null, now)).toBe('—');
    expect(formatModified(undefined, now)).toBe('—');
    expect(formatFullTime(null)).toBe('');
  });

  it('writes the full time of the tooltip', () => {
    expect(formatFullTime(at(2026, 11, 27, 9, 5))).toBe('2026-11-27 09:05:00');
  });
});

describe('permissions', () => {
  it('writes the mode like ls', () => {
    expect(formatMode(0o755)).toBe('rwxr-xr-x');
    expect(formatMode(0o644)).toBe('rw-r--r--');
    expect(formatMode(0o600)).toBe('rw-------');
    expect(formatMode(0o000)).toBe('---------');
  });

  it('shows setuid, setgid and the sticky bit', () => {
    expect(formatMode(0o4755)).toBe('rwsr-xr-x');
    expect(formatMode(0o4644)).toBe('rwSr--r--');
    expect(formatMode(0o2755)).toBe('rwxr-sr-x');
    expect(formatMode(0o1777)).toBe('rwxrwxrwt');
    expect(formatMode(0o1666)).toBe('rw-rw-rwT');
  });

  it('says nothing when the server did not', () => {
    expect(formatMode(null)).toBe('');
  });
});
