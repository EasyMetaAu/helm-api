<script lang="ts">
  import { MemorySummaryDialog } from "@helm/ui";
  import { errorText } from "$lib/errors";
  import { type Reflection, updateReflection } from "$lib/api/memory.js";
  import { t } from "$lib/i18n";
  import { memorySummaryDialogLabels } from "$lib/memory-labels.js";

  // Edit the summary text through the shared `MemorySummaryDialog`, the same as the admin's.
  let {
    reflection,
    onsaved,
    onclose,
  }: {
    reflection: Reflection;
    onsaved: (reflection: Reflection) => void;
    onclose: () => void;
  } = $props();

  let error = $state<string | null>(null);
  let saving = $state(false);

  async function handleSave(text: string): Promise<void> {
    error = null;
    saving = true;
    try {
      onsaved(await updateReflection(reflection.id, text));
    } catch (e) {
      error = errorText(e, $t("Failed to update summary"));
    } finally {
      saving = false;
    }
  }
</script>

<MemorySummaryDialog
  initial={reflection.reflectionText}
  labels={memorySummaryDialogLabels($t)}
  {saving}
  {error}
  onsubmit={(text) => void handleSave(text)}
  {onclose}
/>
