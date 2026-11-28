import { afterEach, describe, expect, it } from 'vitest';
import { filePrompts } from './file-prompts.svelte';

afterEach(() => filePrompts.cancelAll());

describe('the questions of the file pane', () => {
  it('asks one question at a time, in the order they were asked', async () => {
    const first = filePrompts.confirm({ title: 'A', body: '', confirmLabel: 'Yes' });
    const second = filePrompts.conflict({ name: 'b', place: '/', action: 'upload', batch: true });
    expect(filePrompts.current?.question).toMatchObject({ kind: 'confirm', title: 'A' });
    expect(filePrompts.waiting).toBe(1);
    filePrompts.answer(true);
    await expect(first).resolves.toBe(true);
    expect(filePrompts.current?.question).toMatchObject({ kind: 'conflict', name: 'b' });
    expect(filePrompts.waiting).toBe(0);
    filePrompts.answer('replace');
    await expect(second).resolves.toBe('replace');
    expect(filePrompts.current).toBeNull();
  });

  it('turns a wrong kind of answer into the safe one', async () => {
    const confirm = filePrompts.confirm({ title: 'A', body: '', confirmLabel: 'Yes' });
    filePrompts.answer('replace');
    await expect(confirm).resolves.toBe(false);
    const conflict = filePrompts.conflict({
      name: 'b',
      place: '/',
      action: 'rename',
      batch: false,
    });
    filePrompts.answer(true);
    await expect(conflict).resolves.toBe('skip');
  });

  it('answers everything with the safe choice when the page goes away', async () => {
    const confirm = filePrompts.confirm({ title: 'A', body: '', confirmLabel: 'Yes' });
    const conflict = filePrompts.conflict({ name: 'b', place: '/', action: 'upload', batch: true });
    filePrompts.cancelAll();
    await expect(confirm).resolves.toBe(false);
    // A batch that loses its page stops: it must not go on replacing files.
    await expect(conflict).resolves.toBe('stop');
    expect(filePrompts.current).toBeNull();
  });

  it('ignores an answer when nothing is asked', () => {
    expect(() => filePrompts.answer(true)).not.toThrow();
  });
});
