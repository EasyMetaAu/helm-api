<script lang="ts">
  // One line that answers "is the fleet healthy?": how many accounts there are and how
  // many are normal / need attention / paused. Each count is a chip that filters the
  // list (the filter lives in the URL). The subscription allocation strategy — the one
  // scheduling decision that changes for the whole pool — sits on the right with a plain
  // sentence about what the chosen strategy does.
  import { Select } from '@helm/ui';
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';
  import type { StatusCounts } from '../../routes/providers/account-list';

  type Status = 'all' | 'ok' | 'attention' | 'paused';

  let {
    counts,
    status,
    onstatus,
    strategy,
  }: {
    counts: StatusCounts;
    status: Status;
    onstatus: (next: Status) => void;
    /** Omitted while there are no subscription accounts to schedule. */
    strategy?: {
      value: string;
      options: Array<{ value: string; label: string }>;
      /** One short sentence, always visible. */
      summary: string;
      /** The longer explanation, shown in a tooltip. */
      description: string;
      saving: boolean;
      onchange: (value: string) => void;
    };
  } = $props();

  const chips = $derived([
    { id: 'all' as const, dot: '', label: $t('{n} accounts', { n: counts.all }) },
    { id: 'ok' as const, dot: 'bg-emerald-500', label: $t('Normal'), n: counts.ok },
    {
      id: 'attention' as const,
      dot: 'bg-amber-500',
      label: $t('Needs attention'),
      n: counts.attention,
    },
    { id: 'paused' as const, dot: 'bg-slate-400', label: $t('Paused'), n: counts.paused },
  ]);
</script>

<div
  class="flex flex-col gap-3 rounded-lg border border-border-hair bg-surface px-4 py-3 min-[112rem]:flex-row min-[112rem]:flex-wrap min-[112rem]:items-center min-[112rem]:gap-x-10"
  data-testid="provider-summary"
>
  <div class="flex flex-wrap items-center gap-2" role="group" aria-label={$t('Account status')}>
    {#each chips as chip (chip.id)}
      {@const active = status === chip.id}
      <button
        type="button"
        class="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-8 {active
          ? 'border-slate-700 bg-slate-700 text-white'
          : 'border-border-hair text-ink-body hover:bg-canvas'}"
        aria-pressed={active}
        data-testid="status-chip-{chip.id}"
        onclick={() => onstatus(active && chip.id !== 'all' ? 'all' : chip.id)}
      >
        {#if chip.dot}<span class="h-2 w-2 rounded-full {chip.dot}" aria-hidden="true"></span>{/if}
        {#if 'n' in chip}<span class="font-medium tabular-nums">{chip.n}</span>{/if}
        <span>{chip.label}</span>
      </button>
    {/each}
  </div>
  {#if strategy}
    <!-- One left-aligned block: label, select, one short sentence, and an info button
         that holds the longer explanation. -->
    <div
      class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-hair pt-3 min-[112rem]:border-l min-[112rem]:border-t-0 min-[112rem]:pl-10 min-[112rem]:pt-0"
      data-testid="strategy-block"
    >
      <label class="flex items-center gap-2 text-sm text-ink-muted">
        <span class="shrink-0">{$t('Subscription account usage')}</span>
        <Select
          class="w-44"
          aria-label={$t('Account usage strategy')}
          value={strategy.value}
          options={strategy.options}
          disabled={strategy.saving}
          onchange={(value) => strategy.onchange(value)}
        />
      </label>
      <p class="field-help min-w-0" data-testid="strategy-description">
        {strategy.summary}
      </p>
      <button
        type="button"
        class="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted hover:bg-canvas hover:text-ink-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
        aria-label={$t('Details')}
        use:tooltip={strategy.description}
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
  {/if}
</div>
