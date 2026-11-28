/**
 * How the file pane (and the notices about transfers) write numbers and
 * dates. Pure functions: the same input gives the same text, in every
 * locale, so a size column lines up and a test can read it.
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** 1 023 → `1023 B`, 1 536 → `1.5 KB`, 12 345 678 → `11.8 MB`. Binary steps, decimal-looking names. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  // Three significant digits at most: 9.87 MB, 98.7 MB, 987 MB.
  const text = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  const clean = text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  return `${clean} ${UNITS[unit]}`;
}

/** The share of a transfer that is done, 0 to 100 (an unknown total is 0). */
export function percent(done: number, total: number): number {
  if (!(total > 0)) return 0;
  return Math.min(100, Math.max(0, Math.floor((done / total) * 100)));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const two = (value: number): string => String(value).padStart(2, '0');

/**
 * A modification time (seconds since the epoch) for a list row: `Nov 27 14:05`
 * within the last six months, `Nov 27  2024` beyond, like `ls -l`. Local time.
 */
export function formatModified(seconds: number | null | undefined, now = Date.now()): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const date = new Date(seconds * 1000);
  const ageDays = (now - date.getTime()) / 86_400_000;
  const day = String(date.getDate()).padStart(2, ' ');
  if (ageDays > 182 || ageDays < -1) {
    return `${MONTHS[date.getMonth()]} ${day}  ${date.getFullYear()}`;
  }
  return `${MONTHS[date.getMonth()]} ${day} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** A full timestamp for a tooltip: `2026-11-27 14:05:09`. */
export function formatFullTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '';
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** `0o755` → `rwxr-xr-x`; `null` → an empty string. Setuid, setgid and sticky bits show as `s`/`t`. */
export function formatMode(mode: number | null | undefined): string {
  if (mode === null || mode === undefined) return '';
  const bit = (mask: number, letter: string): string => ((mode & mask) !== 0 ? letter : '-');
  const exec = (mask: number, special: number, on: string, off: string): string => {
    const x = (mode & mask) !== 0;
    if ((mode & special) === 0) return x ? 'x' : '-';
    return x ? on : off;
  };
  return (
    bit(0o400, 'r') +
    bit(0o200, 'w') +
    exec(0o100, 0o4000, 's', 'S') +
    bit(0o040, 'r') +
    bit(0o020, 'w') +
    exec(0o010, 0o2000, 's', 'S') +
    bit(0o004, 'r') +
    bit(0o002, 'w') +
    exec(0o001, 0o1000, 't', 'T')
  );
}
