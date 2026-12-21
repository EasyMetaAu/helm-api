<script lang="ts">
  import { tooltip } from "@helm/ui";
  import { goto } from "$app/navigation";
  import type { DecidedBy, PortalRequestRow } from "$lib/api/portal";
  import { toTokenUsageView } from "$lib/api/requests";
  import { attemptCodeLabel } from "$lib/format/attempt-codes";
  import { enumLabel } from "$lib/format/enum-labels";
  import {
    formatDurationMs,
    formatTimestamp,
    formatTps,
    formatUsdFixed,
    shortRequestId,
    shortSessionLabel,
  } from "$lib/format";
  import { locale, t } from "$lib/i18n";
  import TokensCell from "./TokensCell.svelte";

  // The portal's request list rows: the SAME two-line design as the admin list
  // (apps/admin/src/lib/components/RequestsTable.svelte), over the portal's own row shape.
  // A row is two lines while the LIST is narrow (time · result · cost, then model · lane;
  // a phone keeps only those) and columns with a header once it is wide (container query,
  // `.req-list` in the shared helm.css). Everything shown is a recorded field; nothing is
  // recomputed. The full request / trace ids and the session ride the time cell's tooltip;
  // the session label sits under the model so a key holder can still tell which session a
  // row belongs to.
  let {
    items,
    detailHref,
  }: {
    items: PortalRequestRow[];
    detailHref: (requestId: string) => string;
  } = $props();

  const COLUMNS = ["time", "result", "model", "route", "tokens", "cost", "perf", "cache"] as const;
  type ColumnId = (typeof COLUMNS)[number];
  // Tracks of the shared grid (see `.req-list` in helm.css): time, result, tokens, cost and
  // speed are at least as wide as their widest cell and every track takes a share of spare
  // width (model the most), so on a wide screen the columns spread out.
  const WIDTHS: Record<ColumnId, string> = {
    time: "minmax(max-content,0.8fr)",
    result: "minmax(max-content,0.5fr)",
    model: "minmax(15rem,2.4fr)",
    route: "minmax(7rem,1.4fr)",
    tokens: "minmax(max-content,0.6fr)",
    cost: "minmax(max-content,0.5fr)",
    perf: "minmax(max-content,0.6fr)",
    cache: "minmax(max-content,0.4fr)",
  };
  // The cache hit column only exists on a very wide list; it is the last track, so the
  // narrower template is the wide one without it.
  const template = COLUMNS.filter((c) => c !== "cache")
    .map((c) => WIDTHS[c])
    .join(" ");
  const templateWide = COLUMNS.map((c) => WIDTHS[c]).join(" ");
  const colOf = (id: ColumnId): number => COLUMNS.indexOf(id) + 1;
  const HEADER: Record<ColumnId, string> = {
    time: "Time",
    result: "Result",
    model: "Model",
    route: "Routing",
    tokens: "Tokens",
    cost: "Cost",
    perf: "Duration",
    cache: "Cache hit",
  };
  // Numbers line up on the right edge, under a right-aligned header.
  const NUMERIC = new Set<ColumnId>(["tokens", "cost", "perf", "cache"]);

  // Open the request when the row is clicked, EXCEPT when the click starts on an inner
  // control that handles itself.
  function onRowClick(event: MouseEvent, row: PortalRequestRow): void {
    if ((event.target as HTMLElement).closest("a, button")) return;
    void goto(detailHref(row.request_id));
  }

  const decidedByClass: Record<DecidedBy, string> = {
    rules: "badge-rules",
    eval: "badge-eval",
    default: "badge-neutral",
    fallback: "badge-classifier-fallback",
  };

  function outcomeLabel(outcome: PortalRequestRow["stream_outcome"]): string {
    if (outcome === "client_aborted") return $t("client aborted");
    if (outcome === "truncated") return $t("truncated");
    if (outcome === "incomplete") return $t("incomplete");
    if (outcome === "failed") return $t("failed");
    return "";
  }

  function requestedModel(row: PortalRequestRow): string | null {
    if (!row.requested_model || row.requested_model === "auto") return null;
    if (row.status !== "error" && row.requested_model === row.served_model) return null;
    return row.requested_model;
  }

  // The share of the input that came from the prompt cache, as a whole percent.
  function cacheHit(row: PortalRequestRow): string {
    const { input, cached } = toTokenUsageView(row.usage);
    if (input === null || cached === null || input <= 0) return "—";
    return `${Math.min(100, Math.round((cached / input) * 100))}%`;
  }

  function timeTip(row: PortalRequestRow): string {
    const lines = [`${$t("Request ID")}: ${row.request_id}`];
    if (row.trace_id && row.trace_id !== row.request_id) {
      lines.push(`${$t("Trace ID")}: ${row.trace_id}`);
    }
    const session = row.session_label ?? row.session_ref;
    if (session) lines.push(`${$t("Session")}: ${session}`);
    return lines.join("\n");
  }
</script>

<div
  class="req-list"
  role="table"
  aria-label={$t("Requests")}
  data-testid="requests-table"
>
 <div
   class="req-grid"
   role="rowgroup"
   style:--req-cols={template}
   style:--req-cols-wide={templateWide}
 >
  <div class="req-head" role="row">
    {#each COLUMNS as id (id)}
      <div
        class="req-cell {NUMERIC.has(id) ? 'text-right' : ''} {id === 'cache'
          ? 'req-cell-wide'
          : ''}"
        role="columnheader"
        style:--col={colOf(id)}
      >
        {$t(HEADER[id])}
      </div>
    {/each}
  </div>

  {#each items as row (row.request_id)}
    {@const sessionLabel = row.session_label ?? row.session_ref}
    <!-- The whole row opens the request; the time cell keeps a real <a> so keyboard,
         middle-click and open-in-new-tab still work. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      role="row"
      tabindex="-1"
      data-testid="request-row"
      class="req-row"
      onclick={(e) => onRowClick(e, row)}
    >
      <div class="req-l1">
        <div
          class="req-cell req-fit shrink-0 text-ink-body"
          role="cell"
          style:--col={colOf("time")}
        >
          <a
            data-testid="request-detail-link"
            class="link-inline req-a text-body whitespace-nowrap text-ink-strong"
            href={detailHref(row.request_id)}
            use:tooltip={{ text: timeTip(row), placement: "top" }}
          >
            {formatTimestamp(row.created_at, $locale)}
          </a>
          <div data-testid="cell-short-id" class="req-b req-b-table font-mono">
            {shortRequestId(row.request_id)}
          </div>
        </div>

        <div class="req-cell req-fit shrink-0" role="cell" style:--col={colOf("result")}>
          <div data-testid="cell-result" class="leading-tight">
            {#if row.partial}
              <span data-testid="result-dot" class="status-dot status-dot-warning req-a"
                >{$t("partial")}</span
              >
              <span class="req-b req-b-table text-warning-fg"
                >{outcomeLabel(row.stream_outcome)}</span
              >
            {:else if row.status === "error"}
              <span data-testid="result-dot" class="status-dot status-dot-danger req-a"
                >{$t("error")}</span
              >
              {#if row.error_reason}
                <span class="req-b text-danger-fg" title={row.error_reason}
                  >{$t(attemptCodeLabel(row.error_reason))}</span
                >
              {/if}
            {:else}
              <span data-testid="result-dot" class="status-dot status-dot-success req-a"
                >{$t("ok")}</span
              >
            {/if}
          </div>
        </div>

        <div
          class="req-cell req-cell-cost req-fit shrink-0 text-right"
          role="cell"
          style:--col={colOf("cost")}
        >
          <div data-testid="cell-cost" class="text-body tabular-nums text-ink-body">
            <span class="req-a">{formatUsdFixed(row.cost_usd)}</span>
          </div>
        </div>
      </div>

      <div class="req-l2">
        <div class="req-cell req-cell-model" role="cell" style:--col={colOf("model")}>
          <div
            data-testid="cell-model"
            class="leading-tight"
            use:tooltip={{
              text: row.serving_provider
                ? `${$t("via")} ${row.serving_provider}`
                : "",
              placement: "top",
            }}
          >
            <div class="req-a flex min-w-0 items-center gap-1.5">
              <span
                class="min-w-0 truncate font-mono text-body text-ink-strong"
                title={row.served_model ?? undefined}>{row.served_model ?? "—"}</span
              >
              {#if row.fallback_count > 0}
                <span class="badge-fallback shrink-0" title={$t("Fallback attempts")}>
                  {$t("Fallbacks: {count}", { count: row.fallback_count })}
                </span>
              {/if}
            </div>
            {#if requestedModel(row)}
              <div class="req-b req-b-table font-mono" title={row.requested_model}>
                {$t("requested:")}
                {row.requested_model}
              </div>
            {/if}
            {#if sessionLabel}
              <div
                data-testid="cell-serving"
                class="req-b req-b-table font-mono"
                title={/\s/.test(sessionLabel) ? sessionLabel : (row.session_ref ?? sessionLabel)}
              >
                {shortSessionLabel(row.session_label, row.session_ref)}
              </div>
            {/if}
          </div>
        </div>

        <div class="req-cell" role="cell" style:--col={colOf("route")}>
          <div
            data-testid="cell-routing"
            class="leading-tight"
            use:tooltip={{
              text: row.reasoning_effort
                ? `${$t("Reasoning effort")}: ${$t(enumLabel("effort", row.reasoning_effort))}`
                : "",
              placement: "top",
            }}
          >
            <div class="req-a flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                data-testid="lane-chip"
                class="badge-neutral req-lane"
                title={$t(enumLabel("lane", row.lane))}
                >{$t(enumLabel("lane", row.lane))}</span
              >
              {#if row.decided_by}
                <span
                  data-testid="decided-by"
                  class="req-hide-sm {decidedByClass[row.decided_by]}"
                  title={$t("Decided by")}
                >
                  {$t(enumLabel("decidedBy", row.decided_by))}
                </span>
              {/if}
            </div>
          </div>
        </div>

        <div class="req-cell req-fit req-hide-sm text-right" role="cell" style:--col={colOf("tokens")}>
          <TokensCell usage={toTokenUsageView(row.usage)} compact />
        </div>

        <div class="req-cell req-fit req-hide-sm text-right" role="cell" style:--col={colOf("perf")}>
          <div data-testid="cell-performance" class="tabular-nums leading-tight">
            <span class="req-a text-ink-body">{formatDurationMs(row.latency_ms)}</span>
            <span data-testid="cell-tps" class="req-b">
              {formatTps(row.tps, (value) => $t("{value} tok/s", { value }))}
            </span>
          </div>
        </div>

        <div
          class="req-cell req-cell-wide req-fit text-right"
          role="cell"
          style:--col={colOf("cache")}
        >
          <span data-testid="cell-cache" class="tabular-nums text-ink-body">{cacheHit(row)}</span>
        </div>
      </div>
    </div>
  {/each}
 </div>
</div>
