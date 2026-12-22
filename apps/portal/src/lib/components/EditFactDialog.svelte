<script lang="ts">
  import { errorText } from "$lib/errors";
  import { MemoryFactForm, type MemoryFactValues } from "@helm/ui";
  import { type Fact, updateFact } from "$lib/api/memory.js";
  import Modal from "$lib/components/Modal.svelte";
  import { t } from "$lib/i18n";
  import { memoryFactFormLabels } from "$lib/memory-labels.js";

  // Edit a fact's text, importance and status through the shared `MemoryFactForm`. The
  // subject (what a newer fact replaces) is shown read-only.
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
  let saving = $state(false);

  async function handleSave(values: MemoryFactValues): Promise<void> {
    error = null;
    saving = true;
    try {
      onsaved(
        await updateFact(fact.id, {
          expectedRevision: fact.revision,
          text: values.text,
          importance: values.importance,
          status: values.status,
        }),
      );
    } catch (e) {
      error = errorText(e, $t("Failed to update fact"));
    } finally {
      saving = false;
    }
  }
</script>

<Modal label={$t("Edit fact")} {onclose}>
  <h2 class="section-header mb-4">{$t("Edit fact")}</h2>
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
