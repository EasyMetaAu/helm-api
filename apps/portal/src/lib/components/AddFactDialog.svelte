<script lang="ts">
  import { errorText } from "$lib/errors";
  import { MemoryFactForm, type MemoryFactValues } from "@helm/ui";
  import { createFact, type FactCreateResult } from "$lib/api/memory.js";
  import Modal from "$lib/components/Modal.svelte";
  import { t } from "$lib/i18n";
  import { memoryFactFormLabels } from "$lib/memory-labels.js";

  // Add a fact by hand. The fields are the shared `MemoryFactForm`, the same as the admin's.
  let {
    onsaved,
    onclose,
  }: {
    onsaved: (result: FactCreateResult) => void;
    onclose: () => void;
  } = $props();

  let error = $state<string | null>(null);
  let saving = $state(false);

  async function handleSave(values: MemoryFactValues): Promise<void> {
    error = null;
    saving = true;
    try {
      onsaved(await createFact(values.subject, values.text, values.importance));
    } catch (e) {
      error = errorText(e, $t("Failed to create fact"));
    } finally {
      saving = false;
    }
  }
</script>

<Modal label={$t("Add fact")} {onclose}>
  <h2 class="section-header mb-4">{$t("Add fact")}</h2>
  <MemoryFactForm
    mode="add"
    labels={memoryFactFormLabels($t)}
    {saving}
    {error}
    onsubmit={(values) => void handleSave(values)}
    oncancel={onclose}
  />
</Modal>
