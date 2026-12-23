<script lang="ts">
  import Modal from './Modal.svelte';

  // The confirmation before a fact or a summary is deleted, the same in the admin and the
  // portal: the title says WHAT is deleted, the fact is quoted (3 lines at most) or, for a
  // summary, the title names the memory space, and one sentence says what the deletion
  // really does. The page does the deleting.
  let {
    title,
    quote,
    body,
    labels,
    busy = false,
    error = null,
    onconfirm,
    onclose,
  }: {
    title: string;
    /** The fact being deleted, quoted. Leave out for a summary. */
    quote?: string;
    /** One sentence: what happens, and what stays. */
    body: string;
    labels: { cancel: string; confirm: string; close: string };
    busy?: boolean;
    error?: string | null;
    onconfirm: () => void;
    onclose: () => void;
  } = $props();
</script>

{#snippet header()}
  <h2 class="section-header">{title}</h2>
  {#if error}
    <p class="alert-error mt-2" role="alert">{error}</p>
  {/if}
{/snippet}

{#snippet footer()}
  <div class="flex justify-end gap-2">
    <button type="button" class="btn-secondary" onclick={onclose}>{labels.cancel}</button>
    <button type="button" class="btn-danger" disabled={busy} onclick={onconfirm}
      >{labels.confirm}</button
    >
  </div>
{/snippet}

<Modal label={title} closeLabel={labels.close} {onclose} fit {header} {footer}>
  <div class="flex flex-col gap-3 py-1">
    {#if quote}
      <div class="rounded bg-canvas px-3 py-2" data-testid="delete-quote">
        <!-- No padding on the clamped text: it would show the top of the 4th line under the
             "…" line. The box around it carries the padding. -->
        <p
          class="line-clamp-3 text-body text-ink-body [overflow-wrap:anywhere]"
          data-testid="delete-quote-text"
        >
          {quote}
        </p>
      </div>
    {/if}
    <p class="text-body text-ink-muted">{body}</p>
  </div>
</Modal>
