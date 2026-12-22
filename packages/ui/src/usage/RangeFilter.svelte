<script lang="ts">
  import Segmented from '../Segmented.svelte';
  import type { RangePreset } from '../lib/range.js';
  import { t } from '../lib/env.js';

  // Shared date-range preset selector — a button row (mirrors the old LLM-Router
  // toolbar). Used by the dashboard window picker and the request-list filter bar
  // so both read identically. Stateless: the parent owns the active `value` (from
  // the URL) and applies the change in `onChange`; this only renders + reports.
  // `variant="segmented"` is the canvas-page look (one grey track, a sliding white thumb);
  // the testids are the same in both.
  let {
    value,
    onChange,
    label = undefined,
    variant = 'chips',
  }: {
    value: string;
    onChange: (next: RangePreset) => void;
    label?: string;
    variant?: 'chips' | 'segmented';
  } = $props();

  // Calendar-day presets: aggregate by natural day, not a rolling now−N window.
  // Every label is translated via its English key — including the 7d/30d spans
  // ("7 天 / 30 天" in Chinese), which read as code to non-English users.
  const OPTIONS: { key: RangePreset; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: 'yesterday', label: 'Yesterday' },
    { key: '7d', label: '7d' },
    { key: '30d', label: '30d' },
    { key: 'all', label: 'All' },
  ];

  const segmentedOptions = $derived(
    OPTIONS.map((opt) => ({ value: opt.key, label: $t(opt.label), testid: `range-${opt.key}` })),
  );
  // The segmented control owns a bindable value; the page owns the real one (the URL), so
  // it is mirrored in and the choice is reported out.
  let selected = $state<string>('today');
  $effect(() => {
    selected = value;
  });
</script>

{#if variant === 'segmented'}
  <Segmented
    bind:value={selected}
    options={segmentedOptions}
    label={label ?? $t('Date range')}
    onchange={(next) => onChange(next as RangePreset)}
  />
{:else}
  <!-- Preset chips: one line on a phone (the parent row scrolls), wrapping from `sm`. -->
  <div
    class="flex flex-nowrap items-center gap-2 sm:flex-wrap"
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
{/if}
