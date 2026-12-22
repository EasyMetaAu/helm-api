<script lang="ts">
  import { errorText } from '$lib/errors';
  import { MemoryFactForm, type MemoryFactValues } from '@helm/ui';
  import { type Fact, type FactPatch, updateFact } from '$lib/api/memory.js';
  import Modal from '$lib/components/Modal.svelte';
  import { t } from '$lib/i18n';
  import { memoryFactFormLabels } from '$lib/memory-labels.js';

  // Edit-fact dialog (docs/13): edits a fact's text, importance and status through the shared
  // `MemoryFactForm`. The subject (the supersede identity) is shown read-only. Editing the
  // text recomputes content_hash server-side, which can 409 against a sibling row carrying
  // identical text; that message is surfaced inline so the operator can reword. The updated
  // row bubbles up via `onsaved`.
  let {
    fact,
    onsaved,
    onclose,
  }: {
    fact: Fact;
    onsaved: (fact: Fact) => void;
    onclose: () => void;
  } = $props();

  let error = $state<string | null>(null);
  let saving = $state<boolean>(false);

  async function handleSave(values: MemoryFactValues): Promise<void> {
    error = null;
    saving = true;
    // Only the editable fields are sent. The importance is the original number until the
    // user picks another word.
    const patch: FactPatch = {
      expectedRevision: fact.revision,
      factText: values.text,
      importance: values.importance,
      status: values.status,
    };
    try {
      const updated = await updateFact(fact.id, patch);
      onsaved(updated);
    } catch (e) {
      error = errorText(e, $t('Failed to update fact'));
    } finally {
      saving = false;
    }
  }
</script>

<Modal label={$t('Edit fact')} {onclose}>
  <h2 class="section-header mb-4">{$t('Edit fact')}</h2>
  <MemoryFactForm
    mode="edit"
    initial={{
      subject: fact.subjectKey,
      text: fact.factText,
      importance: fact.importance,
      status: fact.status,
    }}
    labels={memoryFactFormLabels($t)}
    {saving}
    {error}
    onsubmit={(values) => void handleSave(values)}
    oncancel={onclose}
  />
</Modal>
