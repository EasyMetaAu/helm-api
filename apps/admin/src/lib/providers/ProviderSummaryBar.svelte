<script lang="ts">
  // One line that answers "is the fleet healthy?": how many accounts there are and how
  // many are normal / need attention / paused. Each count is a chip that filters the
  // list (the filter lives in the URL). The subscription allocation strategy — the one
  // scheduling decision that changes for the whole pool — sits on the right with a plain
  // sentence about what the chosen strategy does.
  import { Select } from '@helm/ui';
  import { t } from '$lib/i18n';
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
  class="flex flex-col gap-3 rounded-lg border border-border-hair bg-surface px-4 py-3 lg:flex-row lg:items-center lg:justify-between"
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
    <div class="flex min-w-0 flex-col gap-1 lg:items-end" title={strategy.description}>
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
      <p class="field-help lg:max-w-xl lg:text-right" data-testid="strategy-description">
        {strategy.description}
      </p>
    </div>
  {/if}
</div>
