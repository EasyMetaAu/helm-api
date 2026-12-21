<script lang="ts">
  import type { RangeKey } from '$lib/requests-filters.js';
  import { t } from '$lib/i18n';

  // Shared date-range preset selector — a button row (mirrors the old LLM-Router
  // toolbar). Used by the dashboard window picker and the request-list filter bar
  // so both read identically. Stateless: the parent owns the active `value` (from
  // the URL) and applies the change in `onChange`; this only renders + reports.
  let {
    value,
    onChange,
    label = undefined,
  }: {
    value: RangeKey;
    onChange: (next: RangeKey) => void;
    label?: string;
  } = $props();

  // Calendar-day presets: aggregate by natural day, not a rolling now−N window.
  // Every label is translated via its English key — including the 7d/30d spans
  // ("7 天 / 30 天" in Chinese), which read as code to non-English users.
  const OPTIONS: { key: RangeKey; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: '7d', label: '7d' },
    { key: '30d', label: '30d' },
    { key: 'all', label: 'All' },
  ];
</script>

<!-- Preset chips: one line that scrolls sideways on a phone instead of wrapping. -->
<div
  class="-mx-1 flex items-center gap-2 overflow-x-auto px-1 py-0.5 sm:flex-wrap sm:overflow-visible"
  role="group"
  aria-label={label ?? $t('Date range')}
>
  {#each OPTIONS as opt (opt.key)}
    <button
      type="button"
      data-testid="range-{opt.key}"
      class="chip"
      aria-pressed={value === opt.key}
      onclick={() => onChange(opt.key)}
    >
      {$t(opt.label)}
    </button>
  {/each}
</div>
