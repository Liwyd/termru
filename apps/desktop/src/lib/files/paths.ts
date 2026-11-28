/**
 * Remote paths and names, as the file pane handles them. Remote paths are
 * POSIX (`/`-separated) whatever this computer is; nothing here touches the
 * local file system. The backend checks the same rules again: these exist so
 * the pane can say what is wrong before it asks.
 */

import type { FileEntry } from '../types';

export const MAX_NAME_BYTES = 255;

/** `dir` and `name` as one path (`/` + `x` = `/x`, `/a/` + `x` = `/a/x`). */
export function joinPath(dir: string, name: string): string {
  if (dir === '') return name;
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}

/** The folder that holds `path` (`/a/b` → `/a`, `/a` → `/`, `/` → `/`). */
export function parentPath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  if (trimmed === '') return path.startsWith('/') ? '/' : '';
  const slash = trimmed.lastIndexOf('/');
  if (slash === -1) return '';
  return slash === 0 ? '/' : trimmed.slice(0, slash);
}

/** The last component (`/a/b` → `b`; `/` → ``). */
export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** One step of a breadcrumb: its label and the path it goes to. */
export interface Crumb {
  label: string;
  path: string;
}

/** `/home/ops/logs` → `/`, `home`, `ops`, `logs`, each with its own path. */
export function breadcrumbs(path: string): Crumb[] {
  if (!path.startsWith('/')) return path === '' ? [] : [{ label: path, path }];
  const crumbs: Crumb[] = [{ label: '/', path: '/' }];
  let current = '';
  for (const part of path.split('/').filter((piece) => piece.length > 0)) {
    current = `${current}/${part}`;
    crumbs.push({ label: part, path: current });
  }
  return crumbs;
}

/**
 * What a path typed in the path bar means: `~` and `~/x` stay for the server
 * to resolve (the home folder is the server's to know), a relative path is
 * taken from the folder being shown, an absolute one as it is. Repeated and
 * trailing slashes go; `.` and `..` are resolved here, as the shell would
 * before it calls `cd`.
 */
export function resolveTyped(typed: string, current: string): string {
  const text = typed.trim();
  if (text === '') return current;
  if (text === '~' || text.startsWith('~/')) return text;
  const base = text.startsWith('/') ? '' : current;
  const parts: string[] = [];
  for (const piece of `${base}/${text}`.split('/')) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') parts.pop();
    else parts.push(piece);
  }
  return `/${parts.join('/')}`;
}

/** Why `name` cannot be the name of a file or folder, or `null` when it can. */
export function nameProblem(name: string): string | null {
  if (name.trim() === '') return 'Type a name';
  if (name === '.' || name === '..') return `“${name}” is not a usable name`;
  if (name.includes('/')) return 'A name cannot contain a slash';
  if (name.includes('\0')) return 'A name cannot contain a NUL character';
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) {
    return `A name can be at most ${MAX_NAME_BYTES} bytes`;
  }
  return null;
}

/** True for an entry that opens as a folder: a folder, or a link to one. */
export function isFolder(entry: FileEntry): boolean {
  return entry.kind === 'dir' || (entry.kind === 'symlink' && entry.link_kind === 'dir');
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then names in natural order (`file2` before `file10`), case aside. */
export function sortEntries(entries: readonly FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    const folders = Number(isFolder(b)) - Number(isFolder(a));
    return folders !== 0
      ? folders
      : collator.compare(a.name, b.name) || a.name.localeCompare(b.name);
  });
}

/** What an entry is, in words (for the screen reader and the tooltip). */
export function kindLabel(entry: FileEntry): string {
  switch (entry.kind) {
    case 'dir':
      return 'Folder';
    case 'file':
      return 'File';
    case 'symlink':
      if (entry.link_kind === 'dir') return 'Link to a folder';
      if (entry.link_kind === undefined) return 'Broken link';
      return 'Link';
    default:
      return 'Special file';
  }
}

/**
 * A free name for a copy-like action: `report.pdf` taken → `report (2).pdf`.
 * Not used to overwrite anything: the file pane asks first.
 */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return name;
}

/** The last component of a local path, for either kind of separator. */
export function localBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
}

/** The folder of a local path (either kind of separator), for a notice: `/home/me/f.txt` → `/home/me`. */
export function localParent(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (cut < 0) return '';
  return cut === 0 ? trimmed.slice(0, 1) : trimmed.slice(0, cut);
}
