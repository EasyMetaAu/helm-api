<script lang="ts" module>
  export type MemoryFactValues = {
    subject: string;
    text: string;
    importance: number;
    status: 'active' | 'archived' | 'pruned';
  };
  export type MemoryFactDialogLabels = {
    addTitle: string;
    editTitle: string;
    subject: string;
    subjectPlaceholder: string;
    subjectHelp: string;
    subjectFixedHelp: string;
    /** Under the subject when the form is sent without one. */
    subjectRequired: string;
    text: string;
    textPlaceholder: string;
    /** Under the fact when the form is sent without it. */
    textRequired: string;
    importance: string;
    importanceWords: { low: string; normal: string; high: string };
    status: string;
    statusWords: { active: string; archived: string; pruned: string };
    cancel: string;
    add: string;
    save: string;
    delete: string;
    /** Accessible name of the scrim button. */
    close: string;
  };
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Modal from './Modal.svelte';
  import Segmented from './Segmented.svelte';
  import { IMPORTANCE_VALUES, importanceLevel, type ImportanceLevel } from './memory.js';

  // The add / edit fact dialog, the same in the admin and the portal: a fixed header (title
  // and any error), ONE scroll area with the fields, and a footer with Cancel and the primary
  // button at the right (and, when editing, a quiet Delete at the left that leads to the
  // page's own confirmation). The page does the saving.
  //
  // Importance is three words, not a number field; an old fact whose number matches none of
  // them preselects the nearest word and keeps its own number until the user picks another.
  // The subject is how a newer fact finds the one it replaces, so an existing fact shows it as
  // text. The status can be Active or Archived; Deleted is shown only on a fact that already
  // is, so it can be restored. The add button is never greyed out: sending it with a missing
  // field says which one, under the field, and moves focus there.
  let {
    mode,
    initial,
    labels,
    saving = false,
    error = null,
    onsubmit,
    ondelete,
    onclose,
  }: {
    mode: 'add' | 'edit';
    initial?: MemoryFactValues;
    labels: MemoryFactDialogLabels;
    saving?: boolean;
    error?: string | null;
    onsubmit: (values: MemoryFactValues) => void;
    /** Edit only: leads to the delete confirmation. */
    ondelete?: () => void;
    onclose: () => void;
  } = $props();

  const start = untrack(
    (): MemoryFactValues =>
      initial ?? { subject: '', text: '', importance: IMPORTANCE_VALUES.normal, status: 'active' },
  );
  let subject = $state(start.subject);
  let text = $state(start.text);
  let level = $state<ImportanceLevel>(importanceLevel(start.importance));
  let status = $state<MemoryFactValues['status']>(start.status);
  let touched = false;
  let subjectMissing = $state(false);
  let textMissing = $state(false);
  let subjectInput = $state<HTMLInputElement | null>(null);
  let textInput = $state<HTMLTextAreaElement | null>(null);

  const uid = $props.id();
  const formId = `fact-form-${uid}`;
  const title = $derived(mode === 'add' ? labels.addTitle : labels.editTitle);

  const statusOptions = $derived([
    { value: 'active' as const, label: labels.statusWords.active },
    { value: 'archived' as const, label: labels.statusWords.archived },
    ...(start.status === 'pruned'
      ? [{ value: 'pruned' as const, label: labels.statusWords.pruned }]
      : []),
  ]);

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (saving) return;
    subjectMissing = mode === 'add' && subject.trim().length === 0;
    textMissing = text.trim().length === 0;
    if (subjectMissing) return subjectInput?.focus();
    if (textMissing) return textInput?.focus();
    onsubmit({
      subject: subject.trim(),
      text: text.trim(),
      importance: touched ? IMPORTANCE_VALUES[level] : start.importance,
      status,
    });
  }
</script>

{#snippet header()}
  <h2 class="section-header">{title}</h2>
  {#if error}
    <p class="alert-error mt-2" role="alert">{error}</p>
  {/if}
{/snippet}

{#snippet footer()}
  <div class="flex items-center gap-2">
    {#if mode === 'edit' && ondelete}
      <button type="button" class="btn-quiet-danger mr-auto" onclick={ondelete}
        >{labels.delete}</button
      >
    {/if}
    <button type="button" class="btn-secondary ml-auto" onclick={onclose}>{labels.cancel}</button>
    <button type="submit" form={formId} class="btn-primary" disabled={saving}
      >{mode === 'add' ? labels.add : labels.save}</button
    >
  </div>
{/snippet}

<Modal label={title} closeLabel={labels.close} {onclose} fit {header} {footer}>
  <form id={formId} class="flex flex-col gap-4 py-1" onsubmit={submit} novalidate>
    {#if mode === 'add'}
      <label class="flex flex-col gap-1 text-body">
        <span class="field-label">{labels.subject}</span>
        <input
          type="text"
          class="input"
          aria-label={labels.subject}
          aria-invalid={subjectMissing ? 'true' : undefined}
          placeholder={labels.subjectPlaceholder}
          bind:this={subjectInput}
          bind:value={subject}
          oninput={() => (subjectMissing = false)}
        />
        {#if subjectMissing}
          <span class="field-error" role="alert">{labels.subjectRequired}</span>
        {:else}
          <span class="field-help">{labels.subjectHelp}</span>
        {/if}
      </label>
    {:else}
      <div class="flex flex-col gap-1 text-body">
        <span class="field-label">{labels.subject}</span>
        <p
          class="font-medium text-ink [overflow-wrap:anywhere]"
          data-testid="fact-subject-readonly"
        >
          {subject}
        </p>
        <span class="field-help">{labels.subjectFixedHelp}</span>
      </div>
    {/if}

    <label class="flex flex-col gap-1 text-body">
      <span class="field-label">{labels.text}</span>
      <textarea
        class="input min-h-[calc(4lh+0.75rem)] max-h-[calc(12lh+0.75rem)] resize-none [field-sizing:content]"
        aria-label={labels.text}
        aria-invalid={textMissing ? 'true' : undefined}
        placeholder={mode === 'add' ? labels.textPlaceholder : undefined}
        bind:this={textInput}
        bind:value={text}
        oninput={() => (textMissing = false)}
      ></textarea>
      {#if textMissing}
        <span class="field-error" role="alert">{labels.textRequired}</span>
      {/if}
    </label>

    <div class="flex flex-col gap-1 text-body">
      <span class="field-label">{labels.importance}</span>
      <div>
        <Segmented
          label={labels.importance}
          bind:value={level}
          onchange={() => (touched = true)}
          options={[
            { value: 'low', label: labels.importanceWords.low },
            { value: 'normal', label: labels.importanceWords.normal },
            { value: 'high', label: labels.importanceWords.high },
          ]}
        />
      </div>
    </div>

    {#if mode === 'edit'}
      <div class="flex flex-col gap-1 text-body">
        <span class="field-label">{labels.status}</span>
        <div>
          <Segmented label={labels.status} bind:value={status} options={statusOptions} />
        </div>
      </div>
    {/if}
  </form>
</Modal>
