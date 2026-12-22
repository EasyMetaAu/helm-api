<script lang="ts">
  import { BrandIcon } from '@helm/ui';
  import type { Snippet } from 'svelte';
  import { t } from '$lib/i18n';

  // One model of a lane, drawn like a candidate row of the routing stage on a request's page:
  // a rounded row with the position, the provider's logo, the provider and its model, and the
  // row's tags on the right. The first (primary) row is marked like every selected item: the soft
  // grey surface, the filled position disc and the word "Primary" (no ink border).
  // An entry that names another lane (a chain may hand over to one) wears a "Lane" chip and
  // the monogram of that lane instead of a provider. Purely presentational: the lane editor
  // supplies the drag handle (`lead`) and the badges / remove button (`trail`).
  let {
    entry,
    position,
    primary = false,
    lane = false,
    lead,
    trail,
    testid,
    innerTestid,
    dragging = false,
    ondragover,
    ondrop,
  }: {
    /** `provider/model`, or the name of another lane. */
    entry: string;
    /** 1-based place in the chain; shown in the leading disc. */
    position: number;
    primary?: boolean;
    /** The entry names another lane, not a model. */
    lane?: boolean;
    lead?: Snippet;
    trail?: Snippet;
    /** On the row itself. */
    testid?: string;
    /** On the content of the row (what a drag handle and a remove button live in). */
    innerTestid?: string;
    dragging?: boolean;
    ondragover?: (event: DragEvent) => void;
    ondrop?: (event: DragEvent) => void;
  } = $props();

  const slash = $derived(entry.indexOf('/'));
  const provider = $derived(!lane && slash > 0 ? entry.slice(0, slash) : '');
  const model = $derived(!lane && slash > 0 ? entry.slice(slash + 1) : entry);
</script>

<li
  data-testid={testid}
  data-primary={primary ? 'true' : undefined}
  class="list-none rounded-node border border-border-frame text-body {primary
    ? 'bg-neutral-soft'
    : 'bg-surface'} {dragging ? 'opacity-60' : ''}"
  {ondragover}
  {ondrop}
>
  <div data-testid={innerTestid} class="flex min-h-11 items-center gap-2.5 px-3 py-1.5">
    {#if lead}{@render lead()}{/if}
    <span
      class="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums {primary
        ? 'bg-ink text-white'
        : 'border border-border-control text-ink-muted'}"
      data-testid="candidate-position"
    >
      {position}
    </span>
    <BrandIcon kind="provider" name={lane ? entry : provider || entry} size="sm" />
    <span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
      {#if provider}<span class="font-medium text-ink">{provider}</span>{/if}
      <span class="stage-chip break-all font-mono" data-testid="candidate-model">{model}</span>
      {#if lane}<span class="badge-neutral">{$t('Lane')}</span>{/if}
    </span>
    {#if primary}<span class="shrink-0 text-label text-ink-muted">{$t('Primary')}</span>{/if}
    {#if trail}{@render trail()}{/if}
  </div>
</li>
