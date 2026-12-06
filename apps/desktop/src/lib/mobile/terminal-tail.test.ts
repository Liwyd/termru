import { describe, expect, it } from 'vitest';
import { promptSegments, tailLines, type BufferLike } from './terminal-tail';

function buffer(lines: string[], cursorY = lines.length - 1): BufferLike {
  return {
    baseY: 0,
    cursorY,
    length: lines.length,
    getLine: (y) => (lines[y] === undefined ? undefined : { translateToString: () => lines[y] }),
  };
}

describe('the terminal preview', () => {
  it('takes the last lines that have text, up to the cursor', () => {
    const screen = buffer(['one', '', 'two', '   ', 'three', 'four', '', ''], 4);
    expect(tailLines(screen, 2)).toEqual(['two', 'three']);
    expect(tailLines(screen, 9)).toEqual(['one', 'two', 'three']);
    expect(tailLines(buffer([]), 3)).toEqual([]);
  });

  it('colours the prompt: user@host, the path, the mark', () => {
    expect(promptSegments('ops@atlas /srv/atlas $ git log')).toEqual([
      { text: 'ops@atlas', tone: 'user' },
      { text: ' /srv/atlas', tone: 'path' },
      { text: ' $', tone: 'mark' },
      { text: ' git log' },
    ]);
    expect(promptSegments('ops@relay ~ $')).toEqual([
      { text: 'ops@relay', tone: 'user' },
      { text: ' ~', tone: 'path' },
      { text: ' $', tone: 'mark' },
    ]);
    expect(promptSegments('a6b8d21 fix: handle empty job queue')).toEqual([
      { text: 'a6b8d21 fix: handle empty job queue' },
    ]);
  });
});
