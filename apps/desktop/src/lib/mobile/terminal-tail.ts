/**
 * The last lines of a terminal, for the preview on a session card: a cheap
 * snapshot of what xterm holds (no rendering, nothing copied but a few lines).
 */

/** The part of xterm's buffer the snapshot reads. */
export interface BufferLike {
  baseY: number;
  cursorY: number;
  length: number;
  getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
}

/** How far up the buffer the search for lines with text goes. */
const SCAN = 200;

/** The last `count` lines that have text, oldest first, up to the line of the cursor. */
export function tailLines(buffer: BufferLike, count = 3): string[] {
  const out: string[] = [];
  const last = Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY);
  for (let y = last; y >= 0 && y > last - SCAN && out.length < count; y--) {
    const text = (buffer.getLine(y)?.translateToString(true) ?? '').trimEnd();
    if (text.trim() !== '') out.unshift(text);
  }
  return out;
}

export type PromptTone = 'user' | 'path' | 'mark';
export interface Segment {
  text: string;
  tone?: PromptTone;
}

const PROMPT = /^([\w.-]+@[\w.-]+)((?::|\s)[~/.\w-]*)?(\s?[$#%>])(\s.*)?$/u;

/** A line split so that the shell prompt in it can be coloured (user@host jade, the path quiet). */
export function promptSegments(line: string): Segment[] {
  const found = PROMPT.exec(line);
  if (!found) return [{ text: line }];
  const [, who, where, mark, rest] = found;
  const out: Segment[] = [{ text: who, tone: 'user' }];
  if (where) out.push({ text: where, tone: 'path' });
  out.push({ text: mark, tone: 'mark' });
  if (rest) out.push({ text: rest });
  return out;
}
