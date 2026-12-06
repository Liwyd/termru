import { formatModified, formatSize } from '../files/format';
import { isFolder } from '../files/paths';
import type { FileEntry } from '../types';
import type { MobileIconName } from './MobileIcon.svelte';

/**
 * What a row of the Files page shows for an entry: a typed icon and the mono
 * meta lines (date, size, where a link points). Pure, so the rules are
 * testable without a DOM.
 */

const ARCHIVE = /\.(tar|tgz|gz|bz2|xz|zst|zip|7z|rar|deb|rpm|apk|jar|iso)$/iu;
const CODE =
  /\.(sh|bash|zsh|fish|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|c|h|cpp|hpp|java|kt|php|pl|lua|sql|json|ya?ml|toml|xml|html|css|conf|ini|service|timer)$/iu;
const TEXT = /\.(txt|md|log|csv|out|err|rst|cfg|env\.example)$/iu;
const SECRET =
  /(^\.env(\..*)?$)|(\.(pem|key|crt|cer|p12|pfx|gpg|asc|kdbx)$)|(^id_[a-z0-9_]+$)|(^authorized_keys$)/iu;

/** The icon of an entry. A link says it is a link; a folder is a folder. */
export function entryIcon(entry: FileEntry): MobileIconName {
  if (isFolder(entry)) return entry.kind === 'symlink' ? 'link' : 'folder';
  if (entry.kind === 'symlink') return 'link';
  if (entry.kind === 'other') return 'file';
  if (SECRET.test(entry.name)) return 'lock';
  if (ARCHIVE.test(entry.name)) return 'archive';
  if (CODE.test(entry.name)) return 'code';
  if (TEXT.test(entry.name) || !entry.name.includes('.')) return 'file-text';
  return 'file';
}

/** The first meta line: the date, or where a link goes. */
export function entryMeta(entry: FileEntry, now = Date.now()): string {
  if (entry.kind === 'symlink') {
    return entry.link_target ? `symlink → ${entry.link_target}` : 'broken link';
  }
  return formatModified(entry.modified, now);
}

/** The size at the end of a row: files only (a folder has none worth showing). */
export function entrySize(entry: FileEntry): string {
  return entry.kind === 'file' ? formatSize(entry.size) : '';
}

/** `9 items`, `1 item`: the line over the list. */
export function itemsText(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}
