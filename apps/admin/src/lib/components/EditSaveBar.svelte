<script lang="ts">
  import { SaveBar } from '@helm/ui';
  import UnsavedGuard from '$lib/components/UnsavedGuard.svelte';
  import { t } from '$lib/i18n';

  // The edit shell's bottom bar for the four config pages (lanes, routing rules,
  // classification, settings): the shared @helm/ui save bar with this app's wording, plus
  // the leave-without-saving guard. The page passes how many changes are unsaved and what
  // Save / Discard do; the page's own API call and payload are not touched here.
  let {
    count,
    saving = false,
    saved = false,
    error = null,
    hint = null,
    canSave = true,
    onsave,
    ondiscard,
    savedTestid,
  }: {
    count: number;
    saving?: boolean;
    saved?: boolean;
    error?: string | null;
    hint?: string | null;
    canSave?: boolean;
    onsave: () => void;
    ondiscard: () => void;
    savedTestid?: string;
  } = $props();

  const changes = $derived(
    count === 1 ? $t('1 unsaved change') : $t('{count} unsaved changes', { count }),
  );
</script>

<SaveBar
  {count}
  {saving}
  {saved}
  {error}
  {hint}
  {canSave}
  {onsave}
  {ondiscard}
  {savedTestid}
  labels={{
    changes,
    discard: $t('Discard'),
    save: $t('Save'),
    saving: $t('Saving…'),
    saved: $t('Saved'),
  }}
/>
<UnsavedGuard dirty={count > 0} />
