<script lang="ts">
  import { Modal } from '@helm/ui';
  import { errorText } from '$lib/errors';
  import { untrack } from 'svelte';
  import { type Reflection, updateReflection } from '$lib/api/memory.js';
  import { t } from '$lib/i18n';

  // Edit-reflection dialog (docs/13): edits the reflection text IN PLACE. The
  // server recomputes the token estimate + stamps updatedAt but does NOT bump
  // `version` (that stays the machine-merge counter). The updated row bubbles up
  // via `onsaved`.
  let {
    reflection,
    onsaved,
    onclose,
  }: {
    reflection: Reflection;
    onsaved: (reflection: Reflection) => void;
    onclose: () => void;
  } = $props();

  // Captured once at mount (remounted per edit — see EditFactDialog).
  let reflectionText = $state(untrack(() => reflection.reflectionText));

  let error = $state<string | null>(null);
  let saving = $state<boolean>(false);

  async function handleSave(): Promise<void> {
    error = null;
    saving = true;
    try {
      const updated = await updateReflection(reflection.id, {
        reflectionText: reflectionText.trim(),
      });
      onsaved(updated);
    } catch (e) {
      error = errorText(e, $t('Failed to update summary'));
    } finally {
      saving = false;
    }
  }
</script>

<Modal closeLabel={$t('Close')} label={$t('Edit summary')} {onclose} wide>
  <h2 class="section-header">{$t('Edit summary')}</h2>

  {#if error}
    <p class="alert-error mt-2" role="alert">{error}</p>
  {/if}

  <div class="mt-3 flex flex-col gap-3">
    <label class="flex flex-col gap-1 text-body">
      <span class="field-label">{$t('Summary text')}</span>
      <textarea class="input" rows="10" aria-label={$t('Summary text')} bind:value={reflectionText}
      ></textarea>
      <span class="field-help">{$t('Separate paragraphs with a blank line.')}</span>
    </label>
  </div>

  <div class="mt-4 flex justify-end gap-2">
    <button type="button" class="btn-secondary" onclick={onclose}>{$t('Cancel')}</button>
    <button type="button" class="btn-primary" disabled={saving} onclick={handleSave}
      >{$t('Save changes')}</button
    >
  </div>
</Modal>
