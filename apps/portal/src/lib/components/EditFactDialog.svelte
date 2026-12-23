<script lang="ts">
  import { errorText } from "$lib/errors";
  import { MemoryFactDialog, type MemoryFactValues } from "@helm/ui";
  import { type Fact, updateFact } from "$lib/api/memory.js";
  import { t } from "$lib/i18n";
  import { memoryFactDialogLabels } from "$lib/memory-labels.js";

  // Edit a fact's text, importance and status through the shared `MemoryFactDialog`. The
  // subject (what a newer fact replaces) is shown as text. Delete leads to the page's own
  // confirmation (`ondelete`).
  let {
    fact,
    onsaved,
    ondelete,
    onclose,
  }: {
    fact: Fact;
    onsaved: (fact: Fact) => void;
    ondelete: () => void;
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

<MemoryFactDialog
  mode="edit"
  initial={{
    subject: fact.subjectKey,
    text: fact.factText,
    importance: fact.importance,
    status: fact.status,
  }}
  labels={memoryFactDialogLabels($t)}
  {saving}
  {error}
  onsubmit={(values) => void handleSave(values)}
  {ondelete}
  {onclose}
/>
