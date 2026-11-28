/**
 * DEV ONLY: the fake remote file system of the mock backend (`?mock`).
 *
 * A small tree under `/home/ops`: folders, files of every size, a symlink to
 * a folder, a symlink to a file, a broken symlink, a folder that may not be
 * read, and an empty one. It answers like the real backend does: the same
 * canonical paths, the same failures with the same `code`s (`exists`,
 * `not_found`, `permission_denied`, `not_empty`, ...), so every state of the
 * file pane can be seen without a server.
 */

import type { EntryKind, FileEntry, FileListing } from '../types';

export interface MockNode {
  kind: EntryKind;
  size: number;
  /** Seconds since the epoch. */
  modified: number;
  mode: number;
  /** Where a symlink points. */
  target?: string;
  /** Listing this folder is refused (permission denied). */
  denied?: boolean;
}

/** What a failure of the mock carries: the `CommandError` of the backend. */
export class MockFileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const HOME = '/home/ops';

const hoursAgo = (hours: number): number => Math.floor(Date.now() / 1000 - hours * 3600);

const KB = 1024;
const MB = 1024 * KB;

/** The names a path has: `/a/b` → `['a', 'b']` (`..` and `.` resolved). */
function segments(path: string): string[] {
  const out: string[] = [];
  for (const piece of path.split('/')) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') out.pop();
    else out.push(piece);
  }
  return out;
}

function parentOf(path: string): string {
  const parts = segments(path);
  parts.pop();
  return `/${parts.join('/')}`;
}

function nameOf(path: string): string {
  return segments(path).pop() ?? '';
}

export class MockFs {
  readonly nodes = new Map<string, MockNode>();

  constructor(options: { many?: boolean } = {}) {
    const dir = (
      path: string,
      hours: number,
      mode = 0o755,
      extra: Partial<MockNode> = {},
    ): void => {
      this.nodes.set(path, { kind: 'dir', size: 4096, modified: hoursAgo(hours), mode, ...extra });
    };
    const file = (path: string, size: number, hours: number, mode = 0o644): void => {
      this.nodes.set(path, { kind: 'file', size, modified: hoursAgo(hours), mode });
    };
    const link = (path: string, target: string, hours: number): void => {
      this.nodes.set(path, {
        kind: 'symlink',
        size: target.length,
        modified: hoursAgo(hours),
        mode: 0o777,
        target,
      });
    };

    dir('/', 24 * 90);
    for (const top of ['home', 'etc', 'var', 'srv', 'tmp']) dir(`/${top}`, 24 * 60);
    dir('/home/ops', 2, 0o750);
    dir('/var/log', 6);
    file('/var/log/syslog', 4 * MB, 0.1, 0o640);
    file('/var/log/auth.log', 280 * KB, 0.4, 0o640);
    file('/etc/hostname', 9, 24 * 70);
    file('/etc/os-release', 386, 24 * 70);

    // The home folder.
    dir('/home/ops/projects', 3);
    dir('/home/ops/projects/atlas', 3);
    file('/home/ops/projects/atlas/README.md', 1432, 30);
    file('/home/ops/projects/atlas/deploy.sh', 2210, 5, 0o755);
    file('/home/ops/projects/atlas/config.yaml', 824, 20);
    dir('/home/ops/projects/atlas/src', 20);
    file('/home/ops/projects/atlas/src/main.rs', 18_420, 20);
    file('/home/ops/projects/notes.txt', 3_912, 52);
    dir('/home/ops/logs', 0.2);
    file('/home/ops/logs/app.log', 3_312_000, 0.1);
    file('/home/ops/logs/app.log.1', 12_480_000, 26);
    file('/home/ops/logs/app.log.2.gz', 2_104_000, 50);
    file('/home/ops/logs/access.log', 48_930_000, 0.3);
    dir('/home/ops/backups', 24 * 8);
    dir('/home/ops/private', 24 * 40, 0o700, { denied: true });
    dir('/home/ops/.ssh', 24 * 90, 0o700);
    file('/home/ops/.ssh/authorized_keys', 742, 24 * 90, 0o600);
    file('/home/ops/.ssh/known_hosts', 1_906, 24 * 12, 0o600);
    file('/home/ops/.bashrc', 3_771, 24 * 120);
    file('/home/ops/.profile', 807, 24 * 120);
    file('/home/ops/report-q3.pdf', 1_884_000, 24 * 6);
    file('/home/ops/data.csv', 482_000, 24 * 2);
    file('/home/ops/archive.tar.gz', 52_300_000, 24 * 14);
    file('/home/ops/deploy-notes.md', 4_208, 9);
    link('/home/ops/current', 'projects/atlas', 24 * 3);
    link('/home/ops/latest.log', 'logs/app.log', 24 * 3);
    link('/home/ops/stale', '/var/old-release', 24 * 40);

    if (options.many) {
      dir('/home/ops/shards', 1);
      for (let n = 0; n < 600; n += 1) {
        file(`/home/ops/shards/part-${String(n).padStart(4, '0')}.dat`, 2048 + n * 37, n / 4);
      }
    }
  }

  /** The canonical path of what the user typed (`` and `~` are home). */
  canonical(path: string): string {
    if (path === '' || path === '.' || path === '~') return HOME;
    if (path.startsWith('~/')) return `/${segments(`${HOME}/${path.slice(2)}`).join('/')}`;
    return `/${segments(path.startsWith('/') ? path : `${HOME}/${path}`).join('/')}`;
  }

  get(path: string): MockNode | undefined {
    return this.nodes.get(path === '' ? '/' : path);
  }

  /** The entries of a folder, as the backend lists them (folders first, by name). */
  list(requested: string): FileListing {
    const path = this.canonical(requested);
    const node = this.get(path);
    if (!node) throw new MockFileError('not_found', `No such file or directory: ${path}`);
    if (node.kind !== 'dir')
      throw new MockFileError('remote', `The server said: ${nameOf(path)} is not a folder`);
    if (node.denied) throw new MockFileError('permission_denied', `Permission denied: ${path}`);
    const entries = this.children(path).map(([child, childNode]) => this.entry(child, childNode));
    entries.sort((a, b) => {
      const folder = (e: FileEntry): number => (e.kind === 'dir' || e.link_kind === 'dir' ? 0 : 1);
      return folder(a) - folder(b) || a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
    return { path, entries, truncated: false, total: entries.length };
  }

  stat(path: string): FileEntry {
    const canonical = this.canonical(path);
    const node = this.get(canonical);
    if (!node) throw new MockFileError('not_found', `No such file or directory: ${canonical}`);
    return this.entry(canonical, node);
  }

  mkdir(path: string): void {
    const full = this.canonical(path);
    this.assertName(nameOf(full));
    if (this.get(full)) {
      throw new MockFileError(
        this.get(full)?.kind === 'dir' ? 'exists_dir' : 'exists',
        `${full} already exists`,
      );
    }
    this.requireFolder(parentOf(full));
    this.nodes.set(full, { kind: 'dir', size: 4096, modified: hoursAgo(0), mode: 0o755 });
  }

  rename(from: string, to: string, overwrite: boolean): void {
    const source = this.canonical(from);
    const target = this.canonical(to);
    const node = this.get(source);
    if (!node) throw new MockFileError('not_found', `No such file or directory: ${source}`);
    this.assertName(nameOf(target));
    if (source === target) return;
    const existing = this.get(target);
    if (existing && (existing.kind === 'dir' || !overwrite)) {
      throw new MockFileError(
        existing.kind === 'dir' ? 'exists_dir' : 'exists',
        `${target} already exists`,
      );
    }
    this.requireFolder(parentOf(target));
    // A folder takes everything under it along.
    for (const [path, child] of [...this.nodes]) {
      if (path === source || path.startsWith(`${source}/`)) {
        this.nodes.delete(path);
        this.nodes.set(target + path.slice(source.length), child);
      }
    }
  }

  remove(path: string, recursive: boolean): number {
    const full = this.canonical(path);
    if (full === '/') throw new MockFileError('invalid_path', 'The root folder cannot be deleted');
    const node = this.get(full);
    if (!node) throw new MockFileError('not_found', `No such file or directory: ${full}`);
    const inside = [...this.nodes.keys()].filter((candidate) => candidate.startsWith(`${full}/`));
    if (node.kind === 'dir' && inside.length > 0 && !recursive) {
      throw new MockFileError('not_empty', `The folder is not empty: ${full}`);
    }
    for (const candidate of inside) this.nodes.delete(candidate);
    this.nodes.delete(full);
    return inside.length + 1;
  }

  /** A file arrived (an upload finished). */
  put(path: string, size: number): void {
    this.nodes.set(path, { kind: 'file', size, modified: hoursAgo(0), mode: 0o644 });
  }

  /** Throws when an upload to `path` would replace something it may not. */
  checkUploadTarget(path: string, overwrite: boolean): void {
    this.assertName(nameOf(path));
    this.requireFolder(parentOf(path));
    const existing = this.get(path);
    if (existing && (existing.kind === 'dir' || !overwrite)) {
      throw new MockFileError(
        existing.kind === 'dir' ? 'exists_dir' : 'exists',
        `${path} already exists`,
      );
    }
  }

  private children(path: string): [string, MockNode][] {
    const prefix = path === '/' ? '/' : `${path}/`;
    return [...this.nodes].filter(
      ([candidate]) =>
        candidate !== path &&
        candidate.startsWith(prefix) &&
        !candidate.slice(prefix.length).includes('/'),
    );
  }

  private entry(path: string, node: MockNode): FileEntry {
    const entry: FileEntry = {
      name: nameOf(path) || '/',
      path,
      kind: node.kind,
      size: node.kind === 'dir' ? 4096 : node.size,
      modified: node.modified,
      mode: node.mode,
    };
    if (node.kind === 'symlink' && node.target !== undefined) {
      entry.link_target = node.target;
      const resolved = this.get(
        node.target.startsWith('/')
          ? node.target
          : `${parentOf(path)}/${node.target}`.replace('//', '/'),
      );
      const canonicalTarget =
        resolved ?? this.get(this.canonical(`${parentOf(path)}/${node.target}`));
      if (canonicalTarget) entry.link_kind = canonicalTarget.kind;
    }
    return entry;
  }

  private requireFolder(path: string): void {
    const node = this.get(path);
    if (!node) throw new MockFileError('not_found', `No such file or directory: ${path}`);
    if (node.kind !== 'dir')
      throw new MockFileError('remote', `The server said: ${nameOf(path)} is not a folder`);
  }

  private assertName(name: string): void {
    if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
      throw new MockFileError('invalid_path', `“${name}” is not a usable name`);
    }
  }
}

/** The size of a local file the mock "uploads": from its name, so it is stable. */
export function mockLocalSize(path: string): number {
  if (/site-backup/.test(path)) return 64 * MB;
  if (/\.(zip|tar|gz)$/i.test(path)) return 18 * MB;
  let hash = 7;
  for (const char of path) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 40 * KB + (hash % 900) * KB;
}

/** The local paths the mock picker and the mock drop hand out. */
export const MOCK_PICKED_FILES = [
  '/home/demo/Documents/site-backup.zip',
  '/home/demo/Documents/notes.md',
];

/** How fast the mock moves bytes (bytes per second): slow enough to be seen. */
export const MOCK_RATE = 4 * MB;
