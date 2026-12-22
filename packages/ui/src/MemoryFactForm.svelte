<script lang="ts" module>
  export type MemoryFactValues = {
    subject: string;
    text: string;
    importance: number;
    status: 'active' | 'archived' | 'pruned';
  };
  export type MemoryFactFormLabels = {
    subject: string;
    subjectPlaceholder: string;
    subjectHelp: string;
    subjectFixedHelp: string;
    text: string;
    textPlaceholder: string;
    importance: string;
    importanceWords: { low: string; normal: string; high: string };
    status: string;
    statusWords: { active: string; archived: string; pruned: string };
    cancel: string;
    add: string;
    save: string;
  };
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import Segmented from './Segmented.svelte';
  import { IMPORTANCE_VALUES, importanceLevel, type ImportanceLevel } from './memory.js';

  // The body of the add / edit fact dialog, the same in the admin and the portal. The app
  // wraps it in its own `Modal` and does the saving. Importance is three words, not a number
  // field; an old fact whose number matches none of them preselects the nearest word and
  // keeps its own number until the user picks another. The subject cannot change on an
  // existing fact (it is how a newer fact finds the one it replaces).
  let {
    mode,
    initial,
    labels,
    saving = false,
    error = null,
    onsubmit,
    oncancel,
  }: {
    mode: 'add' | 'edit';
    initial?: MemoryFactValues;
    labels: MemoryFactFormLabels;
    saving?: boolean;
    error?: string | null;
    onsubmit: (values: MemoryFactValues) => void;
    oncancel: () => void;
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

  const canSave = $derived(
    mode === 'edit' ? !saving : !saving && subject.trim().length > 0 && text.trim().length > 0,
  );

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!canSave) return;
    onsubmit({
      subject: subject.trim(),
      text: text.trim(),
      importance: touched ? IMPORTANCE_VALUES[level] : start.importance,
      status,
    });
  }
</script>

<form class="flex flex-col gap-4" onsubmit={submit}>
  {#if error}
    <p class="alert-error" role="alert">{error}</p>
  {/if}

  <label class="flex flex-col gap-1 text-body">
    <span class="field-label">{labels.subject}</span>
    <input
      type="text"
      class="input"
      aria-label={labels.subject}
      placeholder={mode === 'add' ? labels.subjectPlaceholder : undefined}
      readonly={mode === 'edit'}
      bind:value={subject}
    />
    <span class="field-help">{mode === 'edit' ? labels.subjectFixedHelp : labels.subjectHelp}</span>
  </label>

  <label class="flex flex-col gap-1 text-body">
    <span class="field-label">{labels.text}</span>
    <textarea
      class="input"
      rows="4"
      aria-label={labels.text}
      placeholder={mode === 'add' ? labels.textPlaceholder : undefined}
      bind:value={text}
    ></textarea>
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
        <Segmented
          label={labels.status}
          bind:value={status}
          options={[
            { value: 'active', label: labels.statusWords.active },
            { value: 'archived', label: labels.statusWords.archived },
            { value: 'pruned', label: labels.statusWords.pruned },
          ]}
        />
      </div>
    </div>
  {/if}

  <div class="flex justify-end gap-2 pt-1">
    <button type="button" class="btn-secondary" onclick={oncancel}>{labels.cancel}</button>
    <button type="submit" class="btn-primary" disabled={!canSave}
      >{mode === 'add' ? labels.add : labels.save}</button
    >
  </div>
</form>
