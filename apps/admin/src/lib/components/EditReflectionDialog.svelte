<script lang="ts">
  import { MemorySummaryDialog } from '@helm/ui';
  import { errorText } from '$lib/errors';
  import { type Reflection, updateReflection } from '$lib/api/memory.js';
  import { t } from '$lib/i18n';
  import { memorySummaryDialogLabels } from '$lib/memory-labels.js';

  // Edit-summary dialog (docs/13): edits the reflection text IN PLACE through the shared
  // `MemorySummaryDialog`. The server recomputes the token estimate + stamps updatedAt but
  // does NOT bump `version` (that stays the machine-merge counter). The updated row bubbles
  // up via `onsaved`.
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
  let saving = $state<boolean>(false);

  async function handleSave(text: string): Promise<void> {
    error = null;
    saving = true;
    try {
      const updated = await updateReflection(reflection.id, { reflectionText: text });
      onsaved(updated);
    } catch (e) {
      error = errorText(e, $t('Failed to update summary'));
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
