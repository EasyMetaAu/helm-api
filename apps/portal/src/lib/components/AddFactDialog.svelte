<script lang="ts">
  import { errorText } from "$lib/errors";
  import { MemoryFactDialog, type MemoryFactValues } from "@helm/ui";
  import { createFact, type FactCreateResult } from "$lib/api/memory.js";
  import { t } from "$lib/i18n";
  import { memoryFactDialogLabels } from "$lib/memory-labels.js";

  // Add a fact by hand. The dialog is the shared `MemoryFactDialog`, the same as the admin's.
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

<MemoryFactDialog
  mode="add"
  labels={memoryFactDialogLabels($t)}
  {saving}
  {error}
  onsubmit={(values) => void handleSave(values)}
  {onclose}
/>
