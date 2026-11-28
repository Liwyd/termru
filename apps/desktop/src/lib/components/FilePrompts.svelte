<script lang="ts">
  import { filePrompts, type Question } from '../stores/file-prompts.svelte';
  import SessionDialog from './SessionDialog.svelte';

  /**
   * The questions of the file pane, one at a time: "delete this?" and "a file
   * with this name is already there, replace it?". The questions live in
   * `file-prompts.svelte.ts`; this only shows the one at the front. The safe
   * answer (Cancel, Skip) is the primary button and has the focus, the risky
   * one is outlined in the error colour and says what it does.
   */
  const current = $derived(filePrompts.current);

  // The dialog plays its exit after the question is gone: it keeps its words.
  let last = $state.raw<Question | null>(null);
  $effect(() => {
    if (current) last = current.question;
  });
  const shown = $derived(current?.question ?? last);

  const copy = $derived.by(() => {
    if (!shown) return { title: '', body: '' };
    if (shown.kind === 'confirm') return { title: shown.title, body: shown.body };
    return {
      title: `“${shown.name}” already exists`,
      body:
        shown.action === 'upload'
          ? `A file with this name is in ${shown.place}. Replace it with the one you are sending?`
          : `A file with this name is in ${shown.place}. Replace it with the one you are renaming?`,
    };
  });
</script>

<SessionDialog
  open={current !== null}
  title={copy.title}
  description={copy.body}
  onclose={() => filePrompts.answer(shown?.kind === 'confirm' ? false : 'skip')}
>
  {#snippet actions()}
    {#if shown?.kind === 'confirm'}
      <button
        type="button"
        class="primary sx-press"
        data-autofocus
        onclick={() => filePrompts.answer(false)}
      >
        Cancel
      </button>
      <button
        type="button"
        class="danger-outline sx-press"
        onclick={() => filePrompts.answer(true)}
      >
        {shown.confirmLabel}
      </button>
    {:else if shown?.kind === 'conflict'}
      {#if shown.batch}
        <button type="button" class="ghost sx-press" onclick={() => filePrompts.answer('stop')}>
          Stop
        </button>
      {/if}
      <button
        type="button"
        class="primary sx-press"
        data-autofocus
        onclick={() => filePrompts.answer('skip')}
      >
        {shown.batch ? 'Skip' : 'Cancel'}
      </button>
      <button
        type="button"
        class="danger-outline sx-press"
        onclick={() => filePrompts.answer('replace')}
      >
        Replace
      </button>
    {/if}
  {/snippet}
</SessionDialog>
