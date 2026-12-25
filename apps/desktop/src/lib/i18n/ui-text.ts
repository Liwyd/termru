import fa from './fa.json';

const dictionary: Record<string, string> = fa;

/** Translate app-authored UI copy. Callers must pass fixed interface text, not user data. */
export function uiText(english: string): string {
  return import.meta.env.VITE_TERMRU_DISTRIBUTION === 'myket'
    ? (dictionary[english] ?? english)
    : english;
}

export function isPersianUi(): boolean {
  return import.meta.env.VITE_TERMRU_DISTRIBUTION === 'myket';
}

export function uiCount(count: number, singular: string, plural = `${singular}s`): string {
  if (isPersianUi()) {
    const number = new Intl.NumberFormat('fa-IR').format(count);
    return `${number} ${uiText(singular)}`;
  }
  return `${count} ${count === 1 ? singular : plural}`;
}
