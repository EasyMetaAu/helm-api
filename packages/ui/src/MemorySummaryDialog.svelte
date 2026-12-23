<script lang="ts">
  import { untrack } from 'svelte';
  import Modal from './Modal.svelte';

  // Edit the summary text of a memory space, the same in the admin and the portal. A
  // fixed-height dialog: the title stays on top, the buttons at the bottom, and the text area
  // takes all the room in between (no resize grip). The page does the saving.
  let {
    initial,
    labels,
    saving = false,
    error = null,
    onsubmit,
    onclose,
  }: {
    initial: string;
    labels: {
      title: string;
      /** Accessible name of the text area. */
      field: string;
      help: string;
      cancel: string;
      save: string;
      close: string;
    };
    saving?: boolean;
    error?: string | null;
    onsubmit: (text: string) => void;
    onclose: () => void;
  } = $props();

  let text = $state(untrack(() => initial));
  let box = $state<HTMLTextAreaElement | null>(null);

  function save(): void {
    if (saving) return;
    const value = text.trim();
    if (value === '') return box?.focus();
    onsubmit(value);
  }
</script>

{#snippet header()}
  <h2 class="section-header">{labels.title}</h2>
  {#if error}
    <p class="alert-error mt-2" role="alert">{error}</p>
  {/if}
{/snippet}

{#snippet footer()}
  <div class="flex justify-end gap-2">
    <button type="button" class="btn-secondary" onclick={onclose}>{labels.cancel}</button>
    <button type="button" class="btn-primary" disabled={saving} onclick={save}
      >{labels.save}</button
    >
  </div>
{/snippet}

<Modal label={labels.title} closeLabel={labels.close} {onclose} wide {header} {footer}>
  <div class="flex h-full min-h-[14rem] flex-col gap-1 py-1">
    <textarea
      class="input min-h-0 flex-1 resize-none"
      aria-label={labels.field}
      bind:this={box}
      bind:value={text}
    ></textarea>
    <p class="field-help">{labels.help}</p>
  </div>
</Modal>
