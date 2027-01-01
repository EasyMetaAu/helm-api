<script lang="ts">
  // The one scheduling decision that changes for the whole subscription pool, as a single
  // muted line under the list toolbar: "Subscription account usage: [Avoid waste ▾] a plain
  // sentence ⓘ". No frame, no fill. The info button holds the longer explanation.
  import { Select } from '@helm/ui';
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';

  let {
    value,
    options,
    summary,
    description,
    saving,
    onchange,
  }: {
    value: string;
    options: Array<{ value: string; label: string }>;
    /** One short sentence, always visible. */
    summary: string;
    /** The longer explanation, shown in a tooltip. */
    description: string;
    saving: boolean;
    onchange: (value: string) => void;
  } = $props();
</script>

<div
  class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-body text-ink-muted"
  data-testid="strategy-block"
>
  <label class="flex items-center gap-2">
    <span class="shrink-0">{$t('Subscription account usage')}</span>
    <Select
      class="w-44"
      aria-label={$t('Account usage strategy')}
      {value}
      {options}
      disabled={saving}
      onchange={(next) => onchange(next)}
    />
  </label>
  <p class="min-w-0 text-caption text-ink-muted" data-testid="strategy-description">{summary}</p>
  <button
    type="button"
    class="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-canvas hover:text-ink-body focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
    aria-label={$t('Details')}
    use:tooltip={description}
  >
    <svg
      class="h-4 w-4"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="1.8"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z"
      />
    </svg>
  </button>
</div>
