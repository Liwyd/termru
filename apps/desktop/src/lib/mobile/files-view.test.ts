import { describe, expect, it } from 'vitest';
import type { FileEntry } from '../types';
import { entryIcon, entryMeta, entrySize, itemsText } from './files-view';

const file = (name: string, over: Partial<FileEntry> = {}): FileEntry => ({
  name,
  path: `/home/ops/${name}`,
  kind: 'file',
  size: 2048,
  modified: Date.parse('2026-12-04T10:00:00Z') / 1000,
  mode: null,
  ...over,
});

describe('the Files page rows', () => {
  it('picks a typed icon for every entry', () => {
    expect(entryIcon(file('logs', { kind: 'dir' }))).toBe('folder');
    expect(entryIcon(file('current', { kind: 'symlink' }))).toBe('link');
    expect(entryIcon(file('archive.tar.gz'))).toBe('archive');
    expect(entryIcon(file('deploy.sh'))).toBe('code');
    expect(entryIcon(file('deploy-notes.md'))).toBe('file-text');
    expect(entryIcon(file('id_ed25519'))).toBe('lock');
    expect(entryIcon(file('.env'))).toBe('lock');
    expect(entryIcon(file('photo.jpg'))).toBe('file');
  });

  it('writes the meta line: where a link goes, else the date', () => {
    const now = Date.parse('2026-12-06T10:00:00Z');
    expect(
      entryMeta(file('current', { kind: 'symlink', link_target: 'projects/atlas' }), now),
    ).toBe('symlink → projects/atlas');
    expect(entryMeta(file('current', { kind: 'symlink' }), now)).toBe('broken link');
    expect(entryMeta(file('data.csv'), now)).toMatch(/^Dec\s+4\s/u);
  });

  it('shows a size for files only, and counts items', () => {
    expect(entrySize(file('data.csv', { size: 471_000 }))).not.toBe('');
    expect(entrySize(file('logs', { kind: 'dir' }))).toBe('');
    expect(itemsText(1)).toBe('1 item');
    expect(itemsText(14)).toBe('14 items');
  });
});
