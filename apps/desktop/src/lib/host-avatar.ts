/**
 * The avatar tile of a host: two initials on a soft hue taken from the name,
 * so a host keeps its colour everywhere (the list, a sheet, the connect
 * dialog) without anyone choosing one.
 */

/** Two letters for a name: `atlas-prod` is AP, `db-replica-2` DR, `archive` AR. */
export function hostInitials(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return '?';
  const letters =
    words.length > 1
      ? Array.from(words[0])[0] + Array.from(words[1])[0]
      : Array.from(words[0]).slice(0, 2).join('');
  return letters.toUpperCase();
}

/** A hue (0-359) for a name: the same name always gives the same one (FNV-1a). */
export function hostHue(name: string): number {
  let hash = 0x811c9dc5;
  for (const char of name.trim().toLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 360;
}
