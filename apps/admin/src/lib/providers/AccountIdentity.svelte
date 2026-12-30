<script lang="ts">
  // The account cell of a table row: the vendor's logo, the account's name, then one muted line
  // with its status (a dot when it is fine, a word in colour when it is not), its kind or plan
  // and where it connects, and an optional last line with why it stopped. Used by the main
  // account list and by the upstream-usage card, so an account reads the same in both.
  import { BrandIcon } from '@helm/ui';
  import { tooltip } from '$lib/tooltip';

  type Tone = 'ok' | 'warning' | 'error' | 'neutral';

  let {
    label,
    title = '',
    brand,
    status = null,
    typeLabel = '',
    detail = '',
    note = '',
    noteTitle = '',
    extra = '',
  }: {
    /** The account's name. */
    label: string;
    /** Secondary facts, shown on hover over the name. */
    title?: string;
    /** The name the logo is looked up by. */
    brand: string;
    status?: { tone: Tone; label: string; title?: string } | null;
    /** Kind or plan ("API Key", "Subscription · Max"). */
    typeLabel?: string;
    /** Where it connects (an endpoint, a masked key); cut with an ellipsis when long. */
    detail?: string;
    /** Why it stopped and when it is tried again, in plain words. */
    note?: string;
    /** The provider's own words for `note`, on hover. */
    noteTitle?: string;
    /** One more muted line (for example "Configuration file"). */
    extra?: string;
  } = $props();

  const toneClass: Record<Tone, string> = {
    ok: 'badge-ok',
    warning: 'badge-warning',
    error: 'badge-error',
    neutral: 'badge-neutral',
  };
</script>

<span
  class="relative inline-block max-w-full min-w-0 align-top"
  data-testid="provider-account-cell"
  data-row-identity
>
  <span
    class="block max-w-72 truncate pl-7 font-medium text-ink-body @min-[96rem]/ui-table:max-w-[32rem]"
    use:tooltip={title || label}>{label}</span
  >
  <!-- The vendor's logo sits in the gutter the name leaves (the name stays the first child). -->
  <span class="absolute top-px left-0">
    <BrandIcon kind="provider" name={brand} size="sm" />
  </span>
  <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-7 text-caption">
    {#if status}
      {#if status.tone === 'ok'}
        <span
          class="inline-flex items-center gap-1.5 whitespace-nowrap text-ink-muted"
          data-testid="provider-status-cell"
          use:tooltip={status.title || status.label}
          ><span class="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true"
          ></span>{status.label}</span
        >
      {:else}
        <span
          class="whitespace-nowrap {toneClass[status.tone]}"
          data-testid="provider-status-cell"
          use:tooltip={status.title || status.label}>{status.label}</span
        >
      {/if}
    {/if}
    {#if typeLabel}
      <span class="shrink-0 whitespace-nowrap text-ink-muted" data-testid="provider-type-cell"
        >{typeLabel}</span
      >
    {/if}
    {#if detail}
      <span class="min-w-0 truncate text-ink-muted" use:tooltip={detail}>{detail}</span>
    {/if}
  </span>
  {#if note}
    <!-- Third line, always in this order: why it stopped, in plain words, then when it is tried
         again. The provider's own words are in the tooltip. -->
    <span
      class="mt-0.5 block pl-7 text-caption text-ink-muted [overflow-wrap:anywhere]"
      data-testid="provider-reason"
      use:tooltip={noteTitle}>{note}</span
    >
  {/if}
  {#if extra}
    <span class="mt-0.5 block pl-7 text-caption text-ink-muted">{extra}</span>
  {/if}
</span>
