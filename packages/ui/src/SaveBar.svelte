<script lang="ts">
  // The save bar of the edit shell (lanes, routing rules, classification, settings). It
  // appears only while there is something to save ("3 changes · Discard · Save"), sits in
  // the page flow at the end of the content and sticks to the bottom of the scroll area, so
  // it never floats over rows. After a successful save it shows a short "Saved" note, then
  // goes away. A failed save keeps the bar open with the error next to the buttons.
  //
  // The page owns the copy of what is saved and the count of differences (see changes.ts);
  // the labels are passed in already translated so the component stays app-agnostic.
  let {
    count,
    saving = false,
    saved = false,
    error = null,
    hint = null,
    canSave = true,
    onsave,
    ondiscard,
    labels,
    savedTestid,
  }: {
    /** Number of unsaved changes; the bar is hidden at 0 (unless saving or just saved). */
    count: number;
    saving?: boolean;
    /** The last save succeeded; shown for a few seconds. */
    saved?: boolean;
    /** The last save failed; shown with the buttons. */
    error?: string | null;
    /** Why Save is blocked (a field is invalid), when `canSave` is false. */
    hint?: string | null;
    canSave?: boolean;
    onsave: () => void;
    ondiscard: () => void;
    labels: {
      /** e.g. "3 changes" */
      changes: string;
      discard: string;
      save: string;
      saving: string;
      saved: string;
    };
    /** Test id of the "Saved" note. */
    savedTestid?: string;
  } = $props();

  const SAVED_NOTE_MS = 4000;
  let savedNote = $state(false);
  $effect(() => {
    if (!saved) {
      savedNote = false;
      return;
    }
    savedNote = true;
    const timer = setTimeout(() => (savedNote = false), SAVED_NOTE_MS);
    return () => clearTimeout(timer);
  });

  const showSavedOnly = $derived(savedNote && count === 0 && !saving);
  const visible = $derived(count > 0 || saving || showSavedOnly);
</script>

{#if visible}
  <div class="save-bar" data-testid="save-bar">
    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
      {#if showSavedOnly}
        <span class="badge-ok" role="status" data-testid={savedTestid}>{labels.saved}</span>
      {:else}
        <span class="text-body font-medium tabular-nums text-ink" data-testid="save-bar-count"
          >{labels.changes}</span
        >
        {#if error}
          <p class="min-w-0 text-body text-danger-fg" role="alert">{error}</p>
        {:else if !canSave && hint}
          <p class="min-w-0 text-body text-warning-fg">{hint}</p>
        {/if}
      {/if}
    </div>
    {#if !showSavedOnly}
      <div class="flex shrink-0 items-center gap-2">
        <button type="button" class="btn-secondary" disabled={saving} onclick={ondiscard}
          >{labels.discard}</button
        >
        <button type="button" class="btn-primary" disabled={saving || !canSave} onclick={onsave}
          >{saving ? labels.saving : labels.save}</button
        >
      </div>
    {/if}
  </div>
{/if}
