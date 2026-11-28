// @vitest-environment jsdom
/**
 * The fake remote file system of the mock backend: it must answer like the
 * real one (the same canonical paths, the same failures), because every
 * state of the file pane is drawn from it.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { MockFileError, MockFs, mockLocalSize } from './mock-files';
import { onFileDrag } from './mock-ipc';

let fs: MockFs;
beforeEach(() => {
  fs = new MockFs();
});

const code = (run: () => unknown): string | null => {
  try {
    run();
  } catch (error) {
    return error instanceof MockFileError ? error.code : 'other';
  }
  return null;
};

describe('the fake file system', () => {
  it('resolves what a person types the way a server does', () => {
    expect(fs.canonical('')).toBe('/home/ops');
    expect(fs.canonical('~')).toBe('/home/ops');
    expect(fs.canonical('~/projects/../logs')).toBe('/home/ops/logs');
    expect(fs.canonical('/home/ops/./projects//atlas')).toBe('/home/ops/projects/atlas');
    expect(fs.canonical('/../..')).toBe('/');
    expect(fs.canonical('projects')).toBe('/home/ops/projects');
  });

  it('lists the root and a folder with its symlinks resolved', () => {
    expect(fs.list('/').entries.map((entry) => entry.name)).toEqual([
      'etc',
      'home',
      'srv',
      'tmp',
      'var',
    ]);
    const home = fs.list('');
    expect(home.entries.every((entry) => entry.path.startsWith('/home/ops/'))).toBe(true);
    expect(home.entries.find((entry) => entry.name === 'current')?.link_kind).toBe('dir');
    expect(home.entries.find((entry) => entry.name === 'latest.log')?.link_kind).toBe('file');
    expect(home.entries.find((entry) => entry.name === 'stale')?.link_kind).toBeUndefined();
  });

  it('fails like the backend: no access, no such folder, not a folder', () => {
    expect(code(() => fs.list('/home/ops/private'))).toBe('permission_denied');
    expect(code(() => fs.list('/home/ops/ghost'))).toBe('not_found');
    expect(code(() => fs.list('/home/ops/data.csv'))).toBe('remote');
  });

  it('makes, renames and deletes, and says why it cannot', () => {
    fs.mkdir('/home/ops/new');
    expect(code(() => fs.mkdir('/home/ops/new'))).toBe('exists_dir');
    expect(code(() => fs.mkdir('/home/ops/a/b/c'))).toBe('not_found');
    expect(code(() => fs.mkdir('/home/ops/bad/name'))).toBe('not_found');
    expect(code(() => fs.rename('/home/ops/data.csv', '/home/ops/new', true))).toBe('exists_dir');
    expect(code(() => fs.rename('/home/ops/data.csv', '/home/ops/report-q3.pdf', false))).toBe(
      'exists',
    );
    fs.rename('/home/ops/projects', '/home/ops/work', false);
    expect(fs.get('/home/ops/work/atlas/README.md')).toBeDefined();
    expect(fs.get('/home/ops/projects')).toBeUndefined();
    expect(code(() => fs.remove('/home/ops/work', false))).toBe('not_empty');
    expect(fs.remove('/home/ops/work', true)).toBeGreaterThan(3);
    expect(code(() => fs.remove('/', true))).toBe('invalid_path');
  });

  it('holds 600 files in the folder of the `many` state', () => {
    expect(new MockFs({ many: true }).list('/home/ops/shards').entries).toHaveLength(600);
  });

  it('gives a local file a stable size', () => {
    expect(mockLocalSize('/a/b.txt')).toBe(mockLocalSize('/a/b.txt'));
    expect(mockLocalSize('/a/site-backup.zip')).toBeGreaterThan(mockLocalSize('/a/b.txt'));
  });
});

describe('the mock drop', () => {
  it('goes to the listener until it stops listening', async () => {
    const drops: { paths: string[]; x: number; y: number }[] = [];
    const stop = await onFileDrag({ hover: () => {}, leave: () => {}, drop: (d) => drops.push(d) });
    window.dispatchEvent(
      new CustomEvent('termru-mock-drop', { detail: { paths: ['/a/b.txt'], x: 5, y: 6 } }),
    );
    expect(drops).toEqual([{ paths: ['/a/b.txt'], x: 5, y: 6 }]);
    stop();
    window.dispatchEvent(
      new CustomEvent('termru-mock-drop', { detail: { paths: [], x: 0, y: 0 } }),
    );
    expect(drops).toHaveLength(1);
  });
});
