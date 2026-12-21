<script lang="ts">
  import type { RangeKey } from "$lib/requests-filters.js";
  import { t } from "$lib/i18n";

  // Preset chips: one line that scrolls sideways on a phone instead of wrapping.
  // Stateless: the parent owns the active `value` (from the URL).
  let {
    value,
    onChange,
    label = undefined,
  }: {
    value: RangeKey;
    onChange: (next: RangeKey) => void;
    label?: string;
  } = $props();

  const OPTIONS: { key: RangeKey; label: string }[] = [
    { key: "today", label: "Today" },
    { key: "yesterday", label: "Yesterday" },
    { key: "7d", label: "7d" },
    { key: "30d", label: "30d" },
    { key: "all", label: "All" },
  ];
</script>

<div
  class="-mx-1 flex items-center gap-2 overflow-x-auto px-1 py-0.5 sm:flex-wrap sm:overflow-visible"
  role="group"
  aria-label={label ?? $t("Date range")}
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
