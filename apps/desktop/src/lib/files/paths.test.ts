import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../types';
import {
  baseName,
  breadcrumbs,
  freeName,
  isFolder,
  joinPath,
  kindLabel,
  localBaseName,
  localParent,
  nameProblem,
  parentPath,
  resolveTyped,
  sortEntries,
} from './paths';

function entry(
  name: string,
  kind: FileEntry['kind'] = 'file',
  over: Partial<FileEntry> = {},
): FileEntry {
  return { name, path: `/d/${name}`, kind, size: 0, modified: null, mode: null, ...over };
}

describe('joining and splitting remote paths', () => {
  it('joins a folder and a name', () => {
    expect(joinPath('/', 'etc')).toBe('/etc');
    expect(joinPath('/home/ops', 'a.txt')).toBe('/home/ops/a.txt');
    expect(joinPath('/home/ops/', 'a.txt')).toBe('/home/ops/a.txt');
    expect(joinPath('', 'a.txt')).toBe('a.txt');
  });

  it('finds the parent and the base name', () => {
    expect(parentPath('/home/ops/a.txt')).toBe('/home/ops');
    expect(parentPath('/home')).toBe('/');
    expect(parentPath('/')).toBe('/');
    expect(parentPath('/home/ops/')).toBe('/home');
    expect(parentPath('a')).toBe('');
    expect(baseName('/home/ops/a.txt')).toBe('a.txt');
    expect(baseName('/home/ops/')).toBe('ops');
    expect(baseName('/')).toBe('');
  });

  it('makes breadcrumbs that go to their own folder', () => {
    expect(breadcrumbs('/home/ops/logs')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'ops', path: '/home/ops' },
      { label: 'logs', path: '/home/ops/logs' },
    ]);
    expect(breadcrumbs('/')).toEqual([{ label: '/', path: '/' }]);
    expect(breadcrumbs('')).toEqual([]);
  });
});

describe('what is typed in the path bar', () => {
  it('keeps the home shortcuts for the server to resolve', () => {
    expect(resolveTyped('~', '/srv')).toBe('~');
    expect(resolveTyped('~/logs', '/srv')).toBe('~/logs');
  });

  it('takes an absolute path as it is and a relative one from the folder shown', () => {
    expect(resolveTyped('/var/log', '/home/ops')).toBe('/var/log');
    expect(resolveTyped('logs', '/home/ops')).toBe('/home/ops/logs');
    expect(resolveTyped('  /etc/ ', '/home/ops')).toBe('/etc');
  });

  it('resolves dots and doubled slashes the way a shell does', () => {
    expect(resolveTyped('../x', '/home/ops')).toBe('/home/x');
    expect(resolveTyped('/a//b/./c/..', '/')).toBe('/a/b');
    expect(resolveTyped('/../../..', '/home')).toBe('/');
  });

  it('keeps the current folder for an empty entry', () => {
    expect(resolveTyped('   ', '/home/ops')).toBe('/home/ops');
  });
});

describe('names', () => {
  it('accepts what a file can be called', () => {
    for (const ok of ['report.pdf', '.bashrc', 'naïve file.txt', '..hidden', 'a'.repeat(255)]) {
      expect(nameProblem(ok)).toBeNull();
    }
  });

  it('says what is wrong with a name that cannot be used', () => {
    expect(nameProblem('')).toMatch(/type a name/i);
    expect(nameProblem('   ')).toMatch(/type a name/i);
    expect(nameProblem('.')).toMatch(/not a usable name/);
    expect(nameProblem('..')).toMatch(/not a usable name/);
    expect(nameProblem('a/b')).toMatch(/slash/);
    expect(nameProblem('a\0b')).toMatch(/NUL/);
    expect(nameProblem('é'.repeat(200))).toMatch(/255 bytes/);
  });

  it('finds a free name next to the taken ones', () => {
    expect(freeName('a.txt', new Set())).toBe('a.txt');
    expect(freeName('a.txt', new Set(['a.txt']))).toBe('a (2).txt');
    expect(freeName('a.txt', new Set(['a.txt', 'a (2).txt']))).toBe('a (3).txt');
    expect(freeName('.env', new Set(['.env']))).toBe('.env (2)');
    expect(freeName('Makefile', new Set(['Makefile']))).toBe('Makefile (2)');
  });
});

describe('the order of a folder', () => {
  it('puts folders (and links to folders) first, then names in natural order, case aside', () => {
    const sorted = sortEntries([
      entry('file10.txt'),
      entry('File2.txt'),
      entry('zeta', 'dir'),
      entry('Alpha', 'dir'),
      entry('to-dir', 'symlink', { link_kind: 'dir' }),
      entry('to-file', 'symlink', { link_kind: 'file' }),
      entry('broken', 'symlink'),
    ]);
    expect(sorted.map((e) => e.name)).toEqual([
      'Alpha',
      'to-dir',
      'zeta',
      'broken',
      'File2.txt',
      'file10.txt',
      'to-file',
    ]);
  });

  it('does not change the list it was given', () => {
    const list = [entry('b'), entry('a')];
    sortEntries(list);
    expect(list.map((e) => e.name)).toEqual(['b', 'a']);
  });

  it('knows which entries open as folders, and says what each is', () => {
    expect(isFolder(entry('d', 'dir'))).toBe(true);
    expect(isFolder(entry('l', 'symlink', { link_kind: 'dir' }))).toBe(true);
    expect(isFolder(entry('l', 'symlink', { link_kind: 'file' }))).toBe(false);
    expect(isFolder(entry('f'))).toBe(false);
    expect(kindLabel(entry('d', 'dir'))).toBe('Folder');
    expect(kindLabel(entry('l', 'symlink', { link_kind: 'dir' }))).toBe('Link to a folder');
    expect(kindLabel(entry('l', 'symlink'))).toBe('Broken link');
    expect(kindLabel(entry('s', 'other'))).toBe('Special file');
  });
});

describe('local paths', () => {
  it('reads either kind of separator', () => {
    expect(localBaseName('/home/me/a.txt')).toBe('a.txt');
    expect(localBaseName('C:\\Users\\me\\a.txt')).toBe('a.txt');
    expect(localBaseName('/home/me/')).toBe('me');
    expect(localParent('/home/me/a.txt')).toBe('/home/me');
    expect(localParent('C:\\Users\\me\\a.txt')).toBe('C:\\Users\\me');
    expect(localParent('/a.txt')).toBe('/');
    expect(localParent('a.txt')).toBe('');
  });
});
