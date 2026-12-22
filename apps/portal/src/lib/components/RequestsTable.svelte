<script lang="ts">
  import { BrandIcon, tooltip } from "@helm/ui";
  import { goto } from "$app/navigation";
  import type { DecidedBy, PortalRequestRow } from "$lib/api/portal";
  import { toTokenUsageView } from "$lib/api/requests";
  import { attemptCodeLabel } from "$lib/format/attempt-codes";
  import { clientKindIcon, clientKindLabel } from "$lib/format/client-kind";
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

  // The key holder's request rows, one per request, built to be scanned (the same recipe as the
  // admin's recent requests, `.recent-*` in the shared helm.css):
  //   when · result · [client] → [provider] model · lane · tokens · cost · duration · ›
  // The row follows its CARD's width: three short lines on a phone, one line (with a muted
  // second line for the details) from 55rem. The whole row opens the request; the time keeps a
  // real <a> for keyboard, middle-click and open-in-new-tab. The client shows only when the
  // gateway recognised it (`client_kind`); an unknown client shows nothing rather than a guess.
  // Everything shown is a recorded field; nothing is recomputed.
  let {
    items,
    detailHref,
  }: {
    items: PortalRequestRow[];
    detailHref: (requestId: string) => string;
  } = $props();

  function onRowClick(event: MouseEvent, row: PortalRequestRow): void {
    if ((event.target as HTMLElement).closest("a, button")) return;
    void goto(detailHref(row.request_id));
  }

  function onRowKeydown(event: KeyboardEvent, row: PortalRequestRow): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter") void goto(detailHref(row.request_id));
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

  const notServed = (row: PortalRequestRow): boolean =>
    row.status === "error" && !row.partial;

  function requestedModel(row: PortalRequestRow): string | null {
    if (!row.requested_model || row.requested_model === "auto") return null;
    if (row.status !== "error" && row.requested_model === row.served_model) return null;
    return row.requested_model;
  }

  // The share of the input that came from the prompt cache, as a whole percent.
  function cacheHit(row: PortalRequestRow): string | null {
    const { input, cached } = toTokenUsageView(row.usage);
    if (input === null || cached === null || input <= 0) return null;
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

  function modelTip(row: PortalRequestRow): string {
    const parts: string[] = [];
    if (row.serving_provider) parts.push(`${$t("via")} ${row.serving_provider}`);
    if (row.fallback_count > 0) {
      parts.push($t("Fallbacks: {count}", { count: row.fallback_count }));
    }
    return parts.join(" · ");
  }
</script>

<div
  class="recent-list"
  role="table"
  aria-label={$t("Requests")}
  data-testid="requests-table"
>
  {#each items as row (row.request_id)}
    {@const sessionLabel = row.session_label ?? row.session_ref}
    {@const requested = requestedModel(row)}
    {@const clientName = clientKindLabel(row.client_kind, $t)}
    {@const hit = cacheHit(row)}
    <!-- The whole row opens the request; see the note above. -->
    <div
      role="row"
      tabindex="0"
      data-testid="request-row"
      class="recent-row"
      onclick={(e) => onRowClick(e, row)}
      onkeydown={(e) => onRowKeydown(e, row)}
    >
      <div class="recent-when" role="cell">
        <a
          data-testid="request-detail-link"
          class="recent-time"
          href={detailHref(row.request_id)}
          use:tooltip={{ text: timeTip(row), placement: "top" }}
        >
          {formatTimestamp(row.created_at, $locale) || "—"}
        </a>
        <span data-testid="cell-short-id" class="recent-sub font-mono">
          {shortRequestId(row.request_id)}
        </span>
      </div>

      <div class="recent-result" role="cell" data-testid="cell-result">
        {#if row.partial}
          <span
            data-testid="result-dot"
            class="status-dot status-dot-warning"
            title={$t("partial")}>{$t("partial")}</span
          >
          <span class="recent-sub text-warning-fg">{outcomeLabel(row.stream_outcome)}</span>
        {:else if row.status === "error"}
          <span
            data-testid="result-dot"
            class="status-dot status-dot-danger"
            title={$t("error")}>{$t("error")}</span
          >
          {#if row.error_reason}
            <span class="recent-sub text-danger-fg" title={row.error_reason}
              >{$t(attemptCodeLabel(row.error_reason))}</span
            >
          {/if}
        {:else}
          <span
            data-testid="result-dot"
            class="status-dot status-dot-success"
            title={$t("ok")}>{$t("ok")}</span
          >
        {/if}
      </div>

      <div
        class="recent-route-stack"
        role="cell"
        data-testid="cell-model"
        use:tooltip={{ text: modelTip(row), placement: "top" }}
      >
        <div class="recent-route">
          {#if clientName}
            <span class="recent-who" data-testid="cell-client" title={clientName}>
              <BrandIcon kind="client" name={clientKindIcon(row.client_kind)} size="sm" />
              <span class="recent-who-name">{clientName}</span>
            </span>
            <span class="recent-arrow" aria-hidden="true">→</span>
          {/if}
          {#if notServed(row)}
            <span class="recent-to recent-muted">{$t("not served")}</span>
          {:else}
            <span class="recent-to">
              <BrandIcon kind="provider" name={row.serving_provider ?? ""} size="sm" />
              <span class="recent-model" title={row.served_model ?? undefined}
                >{row.served_model ?? "—"}</span
              >
              {#if row.fallback_count > 0}
                <span class="badge-fallback shrink-0" title={$t("Fallback attempts")}>
                  {$t("Fallbacks: {count}", { count: row.fallback_count })}
                </span>
              {/if}
            </span>
          {/if}
        </div>
        {#if requested || sessionLabel}
          <div class="recent-route-sub">
            {#if requested}
              <span class="font-mono" title={row.requested_model}
                >{$t("requested:")} {row.requested_model}</span
              >
            {/if}
            {#if sessionLabel}
              <span
                data-testid="cell-serving"
                class="font-mono"
                title={/\s/.test(sessionLabel) ? sessionLabel : (row.session_ref ?? sessionLabel)}
                >{shortSessionLabel(row.session_label, row.session_ref)}</span
              >
            {/if}
          </div>
        {/if}
      </div>

      <div class="recent-lane" role="cell" data-testid="cell-routing">
        <div
          class="flex min-w-0 flex-wrap items-center gap-1.5"
          use:tooltip={{
            text: row.reasoning_effort
              ? `${$t("Reasoning effort")}: ${$t(enumLabel("effort", row.reasoning_effort))}`
              : "",
            placement: "top",
          }}
        >
          <span
            data-testid="lane-chip"
            class="badge-neutral recent-chip"
            title={$t(enumLabel("lane", row.lane))}>{$t(enumLabel("lane", row.lane))}</span
          >
          {#if row.decided_by}
            <span
              data-testid="decided-by"
              class="recent-decided {decidedByClass[row.decided_by]}"
              title={$t("Decided by")}
            >
              {$t(enumLabel("decidedBy", row.decided_by))}
            </span>
          {/if}
        </div>
      </div>

      <div class="recent-tokens" role="cell">
        <TokensCell usage={toTokenUsageView(row.usage)} compact />
        {#if hit}
          <span data-testid="cell-cache" class="recent-num-sub tabular-nums"
            >{$t("Cache hit")} {hit}</span
          >
        {/if}
      </div>

      <div class="recent-cost" role="cell" data-testid="cell-cost">
        {formatUsdFixed(row.cost_usd)}
      </div>

      <div class="recent-duration" role="cell" data-testid="cell-performance">
        <span class="block">{formatDurationMs(row.latency_ms)}</span>
        <span data-testid="cell-tps" class="recent-num-sub tabular-nums">
          {formatTps(row.tps, (value) => $t("{value} tok/s", { value }))}
        </span>
      </div>

      <span class="recent-chevron" aria-hidden="true">
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5" /></svg
        >
      </span>
    </div>
  {/each}
</div>
