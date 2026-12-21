<script lang="ts">
  import type { PortalRequestRow } from "$lib/api/portal";
  import { toTokenUsageView } from "$lib/api/requests";
  import { attemptCodeLabel } from "$lib/format/attempt-codes";
  import { enumLabel } from "$lib/format/enum-labels";
  import {
    formatDurationMs,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from "$lib/format";
  import { locale, t } from "$lib/i18n";

  // The right-hand pane of the list on very wide screens: a compact read of the selected
  // row, enough to decide whether to open it. The list already holds every field shown
  // here, so nothing is fetched; the full trail stays on the detail page (linked).
  let {
    row,
    fullHref,
    onclose,
  }: { row: PortalRequestRow; fullHref: string; onclose: () => void } = $props();

  const usage = $derived(toTokenUsageView(row.usage));
  const isError = $derived(row.status === "error");
  const headline = $derived(
    row.error_reason
      ? $t(attemptCodeLabel(row.error_reason))
      : $t(enumLabel("decidedBy", row.decided_by)),
  );
</script>

<aside
  data-testid="preview-pane"
  class="card sticky top-4 flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto"
  aria-label={$t("Request preview")}
>
  <div class="flex items-center justify-between gap-2">
    <h2 class="section-header">{$t("Request preview")}</h2>
    <div class="flex items-center gap-2">
      <a
        data-testid="preview-open-full"
        class="link-inline text-sm font-medium"
        href={fullHref}>{$t("Open on its own page")} →</a
      >
      <button
        type="button"
        data-testid="preview-close"
        class="btn-icon"
        aria-label={$t("Close")}
        onclick={onclose}
      >
        <svg
          class="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.8"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <span class={isError ? "badge-error" : "badge-ok"}
      >{$t(enumLabel("status", row.status))}</span
    >
    <span class="text-sm text-ink-muted">{formatTimestamp(row.created_at, $locale)}</span>
  </div>
  <p data-testid="preview-headline" class="text-body text-ink-strong">{headline}</p>

  <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
    <dt class="text-ink-muted">{$t("Model")}</dt>
    <dd class="truncate font-mono text-ink-strong">
      {row.served_model ?? $t("not served")}
      {#if row.requested_model && row.requested_model !== row.served_model}
        <span class="block text-caption text-ink-muted"
          >{$t("requested:")} {row.requested_model}</span
        >
      {/if}
    </dd>
    <dt class="text-ink-muted">{$t("Lane")}</dt>
    <dd class="text-ink-strong">
      {$t(enumLabel("lane", row.lane))}
      <span class="text-ink-muted"> · {$t(enumLabel("decidedBy", row.decided_by))}</span>
    </dd>
    <dt class="text-ink-muted">{$t("Tokens")}</dt>
    <dd class="font-mono tabular-nums text-ink-strong">
      ↑ {formatTokens(usage.input)} ↓ {formatTokens(usage.output)}
      <span class="text-ink-muted">· {$t("cached")} {formatTokens(usage.cached)}</span>
    </dd>
    <dt class="text-ink-muted">{$t("Cost")}</dt>
    <dd class="font-mono tabular-nums text-ink-strong">{formatUsd(row.cost_usd)}</dd>
    <dt class="text-ink-muted">{$t("Duration")}</dt>
    <dd class="font-mono tabular-nums text-ink-strong">
      {formatDurationMs(row.latency_ms)}
      <span class="text-ink-muted">
        · {formatTps(row.tps, (value) => $t("{value} tok/s", { value }))}</span
      >
    </dd>
  </dl>
</aside>
