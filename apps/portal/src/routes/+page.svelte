<script lang="ts">
  import { errorText } from "$lib/errors";
  import {
    EmptyState,
    ModelShare,
    Page,
    rankModels,
    Section,
    SectionRow,
    Segmented,
    StatStrip,
    TrendLegend,
    trendLegend,
    trendPoints,
  } from "@helm/ui";
  import { untrack } from "svelte";
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { page as pageStore } from "$app/stores";
  import { enumLabel } from "$lib/format/enum-labels";
  import { locale, t } from "$lib/i18n";
  import {
    formatUsd,
    formatTokens,
    formatTimestamp,
    formatDurationMs,
    formatTps,
    formatNumber,
  } from "$lib/format";
  import { formatTrendTick, pctDelta } from "$lib/dashboard-chart";
  import ModelDonut from "$lib/components/ModelDonut.svelte";
  import RangeBar from "$lib/components/RangeBar.svelte";
  import RefreshControl from "$lib/components/RefreshControl.svelte";
  import RequestsTable from "$lib/components/RequestsTable.svelte";
  import TokenTrendChart from "$lib/components/TokenTrendChart.svelte";
  import { budgetLine } from "$lib/overview-budget";
  import {
    overviewBucket,
    overviewSearch,
    parseOverviewQuery,
    type OverviewQuery,
    type OverviewTab,
  } from "$lib/overview";
  import {
    filtersToSearch,
    resolveCustomDayWindow,
    resolveWindow,
    todayLocalDate,
    type RangeKey,
  } from "$lib/requests-filters";
  import {
    getUsage,
    getRequests,
    type UsageStats,
    type PortalRequestRow,
  } from "$lib/api/portal";

  // The window and the open tab live in the URL (?range= / ?start=&end= / ?tab=), so a
  // refresh, back/forward and a copied link restore the same view.
  const query = $derived<OverviewQuery>(
    parseOverviewQuery($pageStore.url.searchParams),
  );
  const range = $derived(query.range);
  const tab = $derived<OverviewTab>(query.tab);
  const customActive = $derived(Boolean(query.startDate && query.endDate));

  let stats = $state<UsageStats | null>(null);
  let previousStats = $state<UsageStats | null>(null);
  let recent = $state<PortalRequestRow[]>([]);
  let loading = $state(true);
  let error = $state("");
  let latestLoad = 0;

  // Hour buckets read well for a day or two; daily buckets for wider windows.
  const bucket = $derived(overviewBucket(query));
  // Speed number without its unit: the unit renders beside it as a smaller .stat-unit.
  const avgTps = $derived(
    formatTps(stats?.totals.avg_tps, (value) => value),
  );
  // Baseline for the period-over-period delta = the equally-long window immediately
  // before the selected one. The label names that baseline.
  const deltaLabel = $derived(
    customActive
      ? $t("vs previous period")
      : range === "today"
        ? $t("vs the same-length period before")
        : range === "yesterday"
          ? $t("vs the full day before")
          : range === "all"
            ? ""
            : $t("vs previous period"),
  );

  function windowOf(q: OverviewQuery, now: number): { start: number; end: number } {
    const custom =
      q.startDate && q.endDate
        ? resolveCustomDayWindow(q.startDate, q.endDate)
        : null;
    const win = custom ?? resolveWindow(q.range, now);
    return { start: win.start ?? 0, end: win.end ?? now };
  }

  async function load(q: OverviewQuery = query) {
    const loadId = ++latestLoad;
    loading = true;
    error = "";
    try {
      const tz = -new Date().getTimezoneOffset(); // east-positive minutes
      const { start, end } = windowOf(q, Date.now());
      const b = overviewBucket(q);
      // Previous equal-length window (skip for 'all' — no meaningful baseline).
      const span = end - start;
      const prevWin =
        q.range === "all" && !(q.startDate && q.endDate)
          ? null
          : { start: start - span, end: start };
      const [s, p, r] = await Promise.all([
        getUsage({ bucket: b, tz, start, end }),
        prevWin
          ? getUsage({ bucket: b, tz, start: prevWin.start, end: prevWin.end })
          : Promise.resolve(null),
        getRequests({ pageSize: 8, start, end }),
      ]);
      if (loadId !== latestLoad) return;
      stats = s;
      previousStats = p;
      recent = r.items;
    } catch (e) {
      if (loadId !== latestLoad) return;
      error = errorText(e, $t("Could not load your usage."));
    } finally {
      if (loadId === latestLoad) loading = false;
    }
  }

  // Re-load whenever the window changes (also drives the initial load); a tab switch
  // alone must not refetch.
  const windowKey = $derived(
    `${query.range}|${query.startDate ?? ""}|${query.endDate ?? ""}`,
  );
  $effect(() => {
    void windowKey;
    untrack(() => void load());
  });

  // ── URL navigation ────────────────────────────────────────────────────────────
  function navigate(next: OverviewQuery): void {
    const search = overviewSearch(next);
    void goto(search ? `?${search}` : "?", { keepFocus: true, noScroll: true });
  }

  let customStart = $state(untrack(() => query.startDate) ?? "");
  let customEnd = $state(untrack(() => query.endDate) ?? "");
  $effect(() => {
    customStart = query.startDate ?? "";
    customEnd = query.endDate ?? "";
  });
  const today = todayLocalDate();

  function selectRange(next: RangeKey): void {
    navigate({ range: next, tab: "models" });
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    navigate({
      range: query.range,
      startDate: customStart,
      endDate: customEnd,
      tab,
    });
  }
  function clearCustom(): void {
    navigate({ range: query.range, tab });
  }
  function selectTab(next: OverviewTab): void {
    navigate({ ...query, tab: next });
  }

  // Failed requests of the same window (the error count links here).
  const errorsHref = $derived.by(() => {
    const search = filtersToSearch({
      range: query.range,
      startDate: query.startDate,
      endDate: query.endDate,
      status: "error",
    });
    return `${base}/requests${search ? `?${search}` : ""}`;
  });
  const viewAllHref = $derived.by(() => {
    const search = filtersToSearch({
      range: query.range,
      startDate: query.startDate,
      endDate: query.endDate,
    });
    return `${base}/requests${search ? `?${search}` : ""}`;
  });

  // ── Charts (presentation shaping lives in @helm/ui, shared with the admin) ─────
  const trend = $derived(
    trendPoints(
      (stats?.series ?? []).map((b) => ({
        bucketStartMs: b.bucket_start_ms,
        promptTokens: b.prompt_tokens,
        completionTokens: b.completion_tokens,
        cachedTokens: b.cached_tokens,
        costUsd: b.cost_usd,
      })),
    ),
  );
  const ranking = $derived(
    rankModels(
      (stats?.by_model ?? []).map((m) => ({
        name: m.model ?? $t("unknown"),
        tokens: m.total_tokens,
        cost: m.cost_usd,
      })),
      { otherLabel: $t("Other") },
    ),
  );
  const legend = $derived(
    trendLegend({
      input: $t("Input tokens"),
      cached: $t("Cached tokens"),
      output: $t("Output tokens"),
    }),
  );

  // "By model" table: every model with request count and share of all tokens.
  type ModelRow = {
    model: string;
    requests: number;
    input: number;
    output: number;
    tokens: number;
    cost: number | null;
    sharePct: number;
  };
  const modelTotalTokens = $derived(
    (stats?.by_model ?? []).reduce((sum, m) => sum + m.total_tokens, 0),
  );
  const modelRows = $derived<ModelRow[]>(
    (stats?.by_model ?? [])
      .filter((m) => m.total_tokens > 0)
      .map((m) => ({
        model: m.model ?? $t("unknown"),
        requests: m.requests,
        input: m.prompt_tokens,
        output: m.completion_tokens,
        tokens: m.total_tokens,
        cost: m.cost_usd,
        sharePct:
          modelTotalTokens > 0
            ? Math.round((m.total_tokens / modelTotalTokens) * 100)
            : 0,
      })),
  );

  // Daily usage table: only meaningful once the series is bucketed by day.
  type DayRow = {
    date: Date;
    requests: number;
    tokens: number;
    cost: number | null;
  };
  const dailyRows = $derived<DayRow[]>(
    bucket === "day"
      ? (stats?.series ?? []).map((b) => ({
          date: new Date(b.bucket_start_ms),
          requests: b.requests,
          tokens: b.prompt_tokens + b.completion_tokens,
          cost: b.cost_usd,
        }))
      : [],
  );
  const tabOptions = $derived<{ value: OverviewTab; label: string; testid: string }[]>([
    { value: "models", label: $t("By model"), testid: "tab-models" },
    ...(bucket === "day"
      ? [{ value: "daily" as const, label: $t("Daily usage"), testid: "tab-daily" }]
      : []),
  ]);

  // Budget: one line under the numbers (docs/12 §4.3).
  const budget = $derived(stats?.budget ?? null);
  const spent = $derived(stats?.totals.cost_usd ?? 0);
  const budgetInfo = $derived(budgetLine(budget, spent));

  const successRate = $derived(
    stats && stats.totals.requests > 0
      ? Math.round((stats.totals.ok_count / stats.totals.requests) * 100)
      : null,
  );
  const previousSuccessRate = $derived(
    previousStats && previousStats.totals.requests > 0
      ? Math.round(
          (previousStats.totals.ok_count / previousStats.totals.requests) * 100,
        )
      : null,
  );

  type Delta = { pct: number | null; base: number };
  const deltas = $derived<Record<string, Delta> | null>(
    stats && previousStats
      ? {
          requests: {
            pct: pctDelta(stats.totals.requests, previousStats.totals.requests),
            base: previousStats.totals.requests,
          },
          successRate: {
            pct: pctDelta(successRate ?? 0, previousSuccessRate ?? 0),
            base: previousSuccessRate ?? 0,
          },
          totalTokens: {
            pct: pctDelta(
              stats.totals.total_tokens,
              previousStats.totals.total_tokens,
            ),
            base: previousStats.totals.total_tokens,
          },
          spend: {
            pct: pctDelta(stats.totals.cost_usd, previousStats.totals.cost_usd),
            base: previousStats.totals.cost_usd,
          },
        }
      : null,
  );

  // Smart empty state: zero requests → onboarding, not an empty dashboard (§3).
  const isEmpty = $derived(
    !loading &&
      stats !== null &&
      stats.totals.requests === 0 &&
      recent.length === 0,
  );

  function detailHref(requestId: string): string {
    return `${base}/requests/${encodeURIComponent(requestId)}`;
  }

  // ── The numbers, as ONE strip (seven at most: the error count rides on the success rate) ──
  function deltaOf(delta: Delta | undefined, fmt: (n: number) => string) {
    if (!delta || delta.pct === null || !deltaLabel) return undefined;
    return {
      text: `${Math.abs(delta.pct)}% ${deltaLabel}`,
      trend: delta.pct >= 0 ? ("up" as const) : ("down" as const),
      title: $t("Previous: {value}", { value: fmt(delta.base) }),
    };
  }
  const statItems = $derived(
    stats
      ? [
          {
            key: "requests",
            label: $t("Requests"),
            value: formatTokens(stats.totals.requests),
            delta: deltaOf(deltas?.requests, formatTokens),
            testid: "stat-requests",
          },
          {
            key: "success",
            label: $t("Success rate"),
            value: successRate === null ? "—" : `${successRate}%`,
            delta: deltaOf(deltas?.successRate, (n) => `${Math.round(n)}%`),
            hint: outcomeHint,
            testid: "stat-success",
          },
          {
            key: "tokens",
            label: $t("Total tokens"),
            value: formatTokens(stats.totals.total_tokens),
            delta: deltaOf(deltas?.totalTokens, formatTokens),
            testid: "stat-tokens",
          },
          {
            key: "spend",
            label: $t("Spend"),
            value: formatUsd(spent),
            delta: deltaOf(deltas?.spend, formatUsd),
            testid: "stat-spend",
          },
          {
            key: "latency",
            label: $t("Avg latency"),
            value:
              stats.totals.avg_latency_ms == null
                ? "—"
                : formatDurationMs(stats.totals.avg_latency_ms),
            testid: "stat-latency",
          },
          {
            key: "speed",
            label: $t("Avg speed"),
            value: avgTps,
            unit: avgTps === "—" ? undefined : $t("tok/s"),
            testid: "stat-speed",
          },
          {
            key: "cache",
            label: $t("Cache hit rate"),
            value:
              stats.totals.cache_hit_rate == null
                ? "—"
                : new Intl.NumberFormat($locale, {
                    style: "percent",
                    maximumFractionDigits: 1,
                  }).format(stats.totals.cache_hit_rate),
            hint: cacheHint,
            testid: "stat-cache",
          },
        ]
      : [],
  );
</script>


{#snippet outcomeHint()}
  {#if stats}
    <span class="flex flex-wrap gap-x-2">
      {#if stats.totals.error_count > 0}
        <a data-testid="stat-errors-link" class="link-inline" href={errorsHref}>
          {$t("Errors: {count}", { count: formatTokens(stats.totals.error_count) })}
        </a>
      {:else}
        <span>{$t("Errors: {count}", { count: formatTokens(stats.totals.error_count) })}</span>
      {/if}
      <span
        >{$t("Successful: {count}", {
          count: formatTokens(stats.totals.ok_count),
        })}</span
      >
    </span>
  {/if}
{/snippet}

{#snippet cacheHint()}
  {#if stats}
    {$t("Cached tokens: {count}", {
      count: formatTokens(stats.totals.cached_tokens),
    })}
  {/if}
{/snippet}

{#snippet trendLegendActions()}
  <TrendLegend items={legend} />
{/snippet}

{#snippet breakdownTabs()}
  <Segmented
    data-testid="breakdown-tabs"
    label={$t("Usage breakdown")}
    value={tab}
    options={tabOptions}
    onchange={(next) => selectTab(next as OverviewTab)}
  />
{/snippet}

<!-- One column, top to bottom: the page head (title, window and refresh on the right), the
     numbers strip with the budget line under it, the trend, tokens by model as ranked bars,
     the per-model / per-day table, then the recent requests. Sections never share a row. -->
<Page
  title={$t("Overview")}
  testid="overview"
  state={error ? "error" : loading && !stats ? "loading" : "ready"}
  error={{ message: error, onretry: () => load() }}
  loadingLabel={$t("Loading…")}
  retryLabel={$t("Retry")}
>
  {#snippet secondary()}
    <RangeBar
      {range}
      bind:start={customStart}
      bind:end={customEnd}
      active={customActive}
      max={today}
      onselect={selectRange}
      onapply={applyCustom}
      onclear={clearCustom}
    >
      {#snippet trailing()}
        <RefreshControl onRefresh={() => load()} />
      {/snippet}
    </RangeBar>
  {/snippet}

  {#if isEmpty}
    <!-- Zero requests → onboarding, not an empty dashboard (§3). -->
    <EmptyState
      title={$t("No requests yet")}
      description={$t(
        "Connect a client to start routing through Helm. Pick your tool to get set up.",
      )}
    >
      {#snippet action()}
        <a class="btn-primary" href={`${base}/connect`}>{$t("Set up a client")}</a>
      {/snippet}
    </EmptyState>
  {:else if stats}
    <div
      class="flex flex-col gap-[var(--space-section)]"
      class:opacity-60={loading}
    >
      <Section title={$t("Usage")} testid="usage-summary">
        <StatStrip items={statItems} testid="overview-stats" />

        <!-- Budget: what this cycle has used, what is left, and when it resets. One line. -->
        <div class="flex flex-col gap-1" data-testid="budget-card">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-body">
            <span class="font-medium text-ink">{$t("Your budget")}</span>
            {#if budgetInfo.spend === null}
              <span class="text-ink-muted">{$t("No spend limit.")}</span>
            {:else}
              <span class="tabular-nums text-ink">
                <span class="font-medium" data-testid="budget-used"
                  >{formatUsd(budgetInfo.spend.used)}</span
                >
                {$t("of")}
                {formatUsd(budgetInfo.spend.cap)}
              </span>
              <span
                class="progress-track max-w-48 min-w-24 flex-1"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(budgetInfo.spend.pct)}
                aria-label={$t("Your budget")}
              >
                <span
                  class="progress-bar block {budgetInfo.spend.pct >= 100
                    ? 'bg-danger'
                    : 'bg-action'}"
                  style:width={`${budgetInfo.spend.pct}%`}
                ></span>
              </span>
              <span class="tabular-nums text-ink-muted"
                >{Math.round(budgetInfo.spend.pct)}%</span
              >
              <span class="text-ink-muted">
                {$t("Remaining")}
                <span
                  class="tabular-nums text-ink"
                  data-testid="budget-remaining"
                  >{formatUsd(budgetInfo.spend.remaining)}</span
                >
              </span>
            {/if}
            {#if budgetInfo.resetsAt}
              <span class="text-ink-muted">
                {$t("Next reset")}
                <span class="text-ink" data-testid="budget-reset"
                  >{formatTimestamp(budgetInfo.resetsAt, $locale)}</span
                >
              </span>
            {/if}
          </div>
          {#if budgetInfo.spend !== null && budgetInfo.resetsEveryHours !== null}
            <p class="text-caption text-ink-muted">
              {$t("Resets every {hours}h. Over budget: {behavior}.", {
                hours: budgetInfo.resetsEveryHours,
                behavior: $t(enumLabel("overBudget", budget?.behavior)),
              })}
            </p>
          {/if}
          {#each budgetInfo.units as item (item.kind)}
            <p class="text-caption text-ink-muted">
              {item.kind === "requests" ? $t("Requests") : $t("Tokens")}: {$t(
                "{used} used, {remaining} remaining of {limit}",
                {
                  used: formatNumber(item.used, $locale),
                  remaining: formatNumber(Math.max(0, item.remaining), $locale),
                  limit: formatNumber(item.limit, $locale),
                },
              )}
            </p>
          {/each}
        </div>
      </Section>

      <!-- Stacked below ~103rem of page; trend (3/5) and model share (2/5) side by side above it. -->
      <SectionRow testid="charts-row">
        <Section
          title={$t("Token usage over time")}
          actions={trendLegendActions}
          testid="trend-card"
        >
          {#if trend.length > 0}
            <TokenTrendChart points={trend} {bucket} legend={false} />
          {:else}
            <EmptyState
              title={$t("No token usage recorded in this window yet.")}
            />
          {/if}
        </Section>

        <Section title={$t("Tokens by model")} testid="model-share-card">
          {#if ranking.top.length > 0}
            <ModelShare
              top={ranking.top}
              other={ranking.other}
              rest={ranking.rest}
              format={formatTokens}
              expandLabel={$t("Show {count} more models", {
                count: ranking.rest.length,
              })}
              collapseLabel={$t("Show fewer models")}
              label={$t("Tokens by model")}
              testid="model-share"
            >
              {#snippet donut(sliceRows)}
                <ModelDonut rows={sliceRows} />
              {/snippet}
            </ModelShare>
          {:else}
            <EmptyState
              title={$t("No token usage recorded in this window yet.")}
            />
          {/if}
        </Section>
      </SectionRow>

      <!-- The two breakdown tables: by model, and (wide windows) by day. -->
      {#if modelRows.length > 0 || dailyRows.length > 0}
        <Section
          title={$t("Usage breakdown")}
          actions={breakdownTabs}
          testid="breakdown-card"
        >
          {#if tab === "daily" && dailyRows.length > 0}
            <div class="cards-table-frame compact" data-testid="daily-table">
              <table class="cards-table">
                <thead class="table-head">
                  <tr>
                    <th class="px-3 py-2 text-left">{$t("Date")}</th>
                    <th class="px-3 py-2 text-right">{$t("Requests")}</th>
                    <th class="px-3 py-2 text-right">{$t("Tokens")}</th>
                    <th class="px-3 py-2 text-right">{$t("Cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each dailyRows as row (row.date.getTime())}
                    <tr>
                      <td data-label={$t("Date")}>
                        {formatTrendTick(row.date, "day", $locale)}
                      </td>
                      <td data-label={$t("Requests")} class="table-mode:text-right">
                        {formatTokens(row.requests)}
                      </td>
                      <td data-label={$t("Tokens")} class="table-mode:text-right">
                        {formatTokens(row.tokens)}
                      </td>
                      <td data-label={$t("Cost")} class="table-mode:text-right">
                        {formatUsd(row.cost)}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {:else}
            <div class="cards-table-frame compact" data-testid="models-table">
              <table class="cards-table">
                <thead class="table-head">
                  <tr>
                    <th class="px-3 py-2 text-left">{$t("Model")}</th>
                    <th class="px-3 py-2 text-right">{$t("Requests")}</th>
                    <th class="px-3 py-2 text-right">{$t("Input tokens")}</th>
                    <th class="px-3 py-2 text-right">{$t("Output tokens")}</th>
                    <th class="px-3 py-2 text-right">{$t("Tokens")}</th>
                    <th class="px-3 py-2 text-right">{$t("Cost")}</th>
                    <th class="px-3 py-2 text-right">{$t("Share")}</th>
                  </tr>
                </thead>
                <tbody>
                  {#each modelRows as row (row.model)}
                    <tr>
                      <td data-label={$t("Model")}>
                        {row.model}
                      </td>
                      <td data-label={$t("Requests")} class="table-mode:text-right">
                        {formatTokens(row.requests)}
                      </td>
                      <td
                        data-label={$t("Input tokens")}
                        class="table-mode:text-right tabular-nums"
                      >
                        {formatTokens(row.input)}
                      </td>
                      <td
                        data-label={$t("Output tokens")}
                        class="table-mode:text-right tabular-nums"
                      >
                        {formatTokens(row.output)}
                      </td>
                      <td data-label={$t("Tokens")} class="table-mode:text-right">
                        {formatTokens(row.tokens)}
                      </td>
                      <td data-label={$t("Cost")} class="table-mode:text-right">
                        {formatUsd(row.cost)}
                      </td>
                      <td data-label={$t("Share")} class="table-mode:text-right">
                        {row.sharePct}%
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </Section>
      {/if}

      <!-- Recent requests: the same rows as the full list. -->
      <Section title={$t("Recent requests")} testid="recent-requests">
        {#snippet actions()}
          <a class="link-inline text-body font-medium" href={viewAllHref}
            >{$t("View all")} →</a
          >
        {/snippet}
        {#if recent.length === 0}
          <EmptyState title={$t("No requests yet.")} />
        {:else}
          <RequestsTable items={recent} {detailHref} />
        {/if}
      </Section>
    </div>
  {/if}
</Page>
