/**
 * The questions of the file pane: "delete this?" and "replace it?".
 *
 * They are asked from places that are not components (a transfer that finds
 * the target taken, a delete that finds a folder with things in it), so they
 * are promises: the caller awaits the answer, `FilePrompts.svelte` shows the
 * one at the front of the line and answers it. Several questions queue up; a
 * page that goes away answers all of them with the safe choice.
 */

/** What the user decided about a file that is already there. */
export type ConflictAnswer = 'replace' | 'skip' | 'stop';

export interface ConfirmQuestion {
  kind: 'confirm';
  title: string;
  body: string;
  confirmLabel: string;
}

export interface ConflictQuestion {
  kind: 'conflict';
  /** The file that is in the way. */
  name: string;
  /** Where it is (a folder path). */
  place: string;
  /** What is being done, for the words of the question. */
  action: 'upload' | 'rename';
  /** More questions of the same batch may follow: `stop` ends the batch. */
  batch: boolean;
}

export type Question = ConfirmQuestion | ConflictQuestion;

interface Pending {
  id: number;
  question: Question;
  answer: (value: boolean | ConflictAnswer) => void;
}

class FilePrompts {
  /** The question on screen, or null. */
  current = $state.raw<{ id: number; question: Question } | null>(null);
  #queue: Pending[] = [];
  #front: Pending | null = null;
  #next = 1;

  /** Asks to confirm; resolves to whether the user did. */
  confirm(question: Omit<ConfirmQuestion, 'kind'>): Promise<boolean> {
    return new Promise((resolve) =>
      this.#enqueue({ kind: 'confirm', ...question }, (value) => resolve(value === true)),
    );
  }

  /** Asks what to do about a file that is in the way. */
  conflict(question: Omit<ConflictQuestion, 'kind'>): Promise<ConflictAnswer> {
    return new Promise((resolve) =>
      this.#enqueue({ kind: 'conflict', ...question }, (value) =>
        resolve(typeof value === 'string' ? value : 'skip'),
      ),
    );
  }

  /** The answer of the dialog to the question on screen. */
  answer(value: boolean | ConflictAnswer): void {
    const front = this.#front;
    if (!front) return;
    this.#front = null;
    this.current = null;
    front.answer(value);
    this.#advance();
  }

  /** Every question gets the safe answer (no, skip): the page is leaving. */
  cancelAll(): void {
    const all = [...(this.#front ? [this.#front] : []), ...this.#queue];
    this.#front = null;
    this.#queue = [];
    this.current = null;
    for (const pending of all) pending.answer(pending.question.kind === 'confirm' ? false : 'stop');
  }

  /** How many questions wait behind the one on screen. */
  get waiting(): number {
    return this.#queue.length;
  }

  #enqueue(question: Question, answer: (value: boolean | ConflictAnswer) => void): void {
    this.#queue.push({ id: this.#next++, question, answer });
    if (!this.#front) this.#advance();
  }

  #advance(): void {
    const next = this.#queue.shift();
    if (!next) return;
    this.#front = next;
    this.current = { id: next.id, question: next.question };
  }
}

export const filePrompts = new FilePrompts();
