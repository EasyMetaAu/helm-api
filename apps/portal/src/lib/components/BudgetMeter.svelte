<script lang="ts">
  import { t } from "$lib/i18n";

  // One budget line: the label and "used / limit" on one row, a bar under them, and what is
  // left in muted text. The bar is only drawn for a limit (a null `pct` means no cap, so no
  // bar). Used by the overview's budget card and the My key page, so a budget reads the same
  // on both.
  let {
    label,
    used,
    limit,
    remaining,
    pct,
    testid,
    usedTestid,
    remainingTestid,
  }: {
    label: string;
    /** "$38.42" */
    used: string;
    /** "$50.00" */
    limit: string;
    /** What is left: "$11.58". */
    remaining: string;
    /** How much of the cap is used; null when there is no cap. */
    pct: number | null;
    testid?: string;
    usedTestid?: string;
    remainingTestid?: string;
  } = $props();
</script>

<div class="flex min-w-0 flex-col gap-2" data-testid={testid}>
  <span class="text-body text-ink-muted">{label}</span>
  <span class="tabular-nums text-body text-ink-muted">
    <span class="text-section font-semibold text-ink" data-testid={usedTestid}>{used}</span>
    / {limit}
  </span>
  {#if pct !== null}
    <div
      class="progress-track"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      aria-label={label}
    >
      <div
        class="progress-bar {pct >= 100 ? 'bg-danger' : 'bg-action'}"
        style:width={`${pct}%`}
      ></div>
    </div>
  {/if}
  <span class="text-caption tabular-nums text-ink-muted">
    {$t("Remaining")}
    <span class="text-ink" data-testid={remainingTestid}>{remaining}</span>
  </span>
</div>
