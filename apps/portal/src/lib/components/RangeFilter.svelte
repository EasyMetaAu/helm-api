<script lang="ts">
  import { Segmented } from "@helm/ui";
  import type { RangeKey } from "$lib/requests-filters.js";
  import { t } from "$lib/i18n";

  // Preset chips: one line that scrolls sideways on a phone instead of wrapping.
  // Stateless: the parent owns the active `value` (from the URL).
  // `variant="segmented"` is the canvas-page look (one grey track, a sliding white thumb);
  // the testids are the same in both.
  let {
    value,
    onChange,
    label = undefined,
    variant = "chips",
  }: {
    value: RangeKey;
    onChange: (next: RangeKey) => void;
    label?: string;
    variant?: "chips" | "segmented";
  } = $props();

  const OPTIONS: { key: RangeKey; label: string }[] = [
    { key: "today", label: "Today" },
    { key: "yesterday", label: "Yesterday" },
    { key: "7d", label: "7d" },
    { key: "30d", label: "30d" },
    { key: "all", label: "All" },
  ];

  const segmentedOptions = $derived(
    OPTIONS.map((opt) => ({ value: opt.key, label: $t(opt.label), testid: `range-${opt.key}` })),
  );
  // The segmented control owns a bindable value; the page owns the real one (the URL), so
  // it is mirrored in and the choice is reported out.
  let selected = $state<RangeKey>("today");
  $effect(() => {
    selected = value;
  });
</script>

{#if variant === "segmented"}
  <Segmented
    bind:value={selected}
    options={segmentedOptions}
    label={label ?? $t("Date range")}
    onchange={onChange}
  />
{:else}
  <div
    class="flex flex-nowrap items-center gap-2 sm:flex-wrap"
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
{/if}
