<script lang="ts">
  import { errorText } from "$lib/errors";
  import {
    CHART_OTHER_COLOR,
    modelShareRows,
    PageHeader,
    Segmented,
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
  import ModelShareCard from "$lib/components/ModelShareCard.svelte";
  import RangeBar from "$lib/components/RangeBar.svelte";
  import RefreshControl from "$lib/components/RefreshControl.svelte";
  import RequestsTable from "$lib/components/RequestsTable.svelte";
  import TokenTrendChart from "$lib/components/TokenTrendChart.svelte";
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
  // Speed number without its unit: the unit renders beside it as a smaller .kpi-unit.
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
  const shareRows = $derived(
    modelShareRows(
      (stats?.by_model ?? []).map((m) => ({
        name: m.model ?? $t("unknown"),
        tokens: m.total_tokens,
        cost: m.cost_usd,
      })),
      { otherLabel: $t("Other") },
    ),
  );

  // "By model" table: every model with request count and share of all tokens, coloured by
  // its donut rank (grey when folded into "Other").
  type ModelRow = {
    model: string;
    requests: number;
    input: number;
    output: number;
    tokens: number;
    cost: number | null;
    sharePct: number;
  };
  const modelColor = $derived(
    new Map(shareRows.map((row) => [row.name, row.color] as const)),
  );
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

  // Budget: percent used against the cap when there is one (docs/12 §4.3).
  const budget = $derived(stats?.budget ?? null);
  const spent = $derived(stats?.totals.cost_usd ?? 0);
  const budgetSpent = $derived(budget?.current_cycle?.spend_usd?.used ?? spent);
  const spendCap = $derived(budget?.spend_usd ?? null);
  const spendPct = $derived(
    spendCap && spendCap > 0
      ? Math.min(100, (budgetSpent / spendCap) * 100)
      : null,
  );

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
</script>

{#snippet deltaBadge(delta: Delta | undefined, fmt: (n: number) => string)}
  {#if delta && delta.pct !== null && deltaLabel}
    <div
      class="kpi-delta"
      title={$t("Previous: {value}", { value: fmt(delta.base) })}
    >
      {delta.pct >= 0 ? "↑" : "↓"}{Math.abs(delta.pct)}% {deltaLabel}
    </div>
  {/if}
{/snippet}

<div class="@container w-full" data-testid="overview">
  <PageHeader class="mb-4" title={$t("Overview")}>
    {#snippet secondary()}
      <RefreshControl onRefresh={() => load()} />
    {/snippet}
  </PageHeader>

  <RangeBar
    class="mb-4"
    {range}
    bind:start={customStart}
    bind:end={customEnd}
    active={customActive}
    max={today}
    onselect={selectRange}
    onapply={applyCustom}
    onclear={clearCustom}
  />

  {#if error}
    <p class="alert-error">{error}</p>
  {:else if loading && !stats}
    <p class="section-desc">{$t("Loading…")}</p>
  {:else if isEmpty}
    <div class="card text-center">
      <h2 class="section-header mb-2">{$t("No requests yet")}</h2>
      <p class="section-desc mb-4">
        {$t(
          "Connect a client to start routing through Helm. Pick your tool to get set up.",
        )}
      </p>
      <a class="btn-primary inline-block" href={`${base}/connect`}
        >{$t("Set up a client")}</a
      >
    </div>
  {:else if stats}
    <div class="flex flex-col gap-4" class:opacity-60={loading}>
      <!-- KPI row: 2 columns on a phone, 4 from 48rem, all 8 from 96rem. -->
      <div
        class="grid grid-cols-2 gap-3 @3xl:grid-cols-4 @min-[96rem]:grid-cols-8 lg:gap-4"
      >
        <div class="card kpi" data-testid="stat-requests">
          <div class="kpi-label">{$t("Requests")}</div>
          <div class="kpi-value">{formatTokens(stats.totals.requests)}</div>
          {@render deltaBadge(deltas?.requests, formatTokens)}
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Success rate")}</div>
          <div class="kpi-value">
            {successRate === null ? "—" : `${successRate}%`}
          </div>
          {@render deltaBadge(deltas?.successRate, (n) => `${Math.round(n)}%`)}
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Total tokens")}</div>
          <div class="kpi-value">{formatTokens(stats.totals.total_tokens)}</div>
          {@render deltaBadge(deltas?.totalTokens, formatTokens)}
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Spend")}</div>
          <div class="kpi-value">{formatUsd(spent)}</div>
          {@render deltaBadge(deltas?.spend, formatUsd)}
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Errors")}</div>
          <div class="kpi-value">{formatTokens(stats.totals.error_count)}</div>
          <div class="kpi-delta">
            {#if stats.totals.error_count > 0}
              <a
                data-testid="stat-errors-link"
                class="link-inline"
                href={errorsHref}
              >
                {$t("Successful: {count}", {
                  count: formatTokens(stats.totals.ok_count),
                })}
              </a>
            {:else}
              {$t("Successful: {count}", {
                count: formatTokens(stats.totals.ok_count),
              })}
            {/if}
          </div>
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Avg latency")}</div>
          <div class="kpi-value">
            {stats.totals.avg_latency_ms == null
              ? "—"
              : formatDurationMs(stats.totals.avg_latency_ms)}
          </div>
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Avg speed")}</div>
          <div class="kpi-value">
            {avgTps}{#if avgTps !== "—"}<span class="kpi-unit">{$t("tok/s")}</span>{/if}
          </div>
        </div>
        <div class="card kpi">
          <div class="kpi-label">{$t("Cache hit rate")}</div>
          <div class="kpi-value">
            {stats.totals.cache_hit_rate == null
              ? "—"
              : new Intl.NumberFormat($locale, {
                  style: "percent",
                  maximumFractionDigits: 1,
                }).format(stats.totals.cache_hit_rate)}
          </div>
          <div class="kpi-delta">
            {$t("Cached tokens: {count}", {
              count: formatTokens(stats.totals.cached_tokens),
            })}
          </div>
        </div>
      </div>

      <!-- Budget: what this cycle has used, what is left, and when it resets. -->
      <section class="card" data-testid="budget-card">
        <h2 class="section-header mb-3">{$t("Your budget")}</h2>
        {#if spendCap === null}
          <p class="section-desc">{$t("No spend limit.")}</p>
        {:else}
          <div class="flex items-center justify-between text-sm">
            <span>{formatUsd(budgetSpent)} {$t("of")} {formatUsd(spendCap)}</span>
            <span class="text-ink-muted"
              >{spendPct !== null ? `${Math.round(spendPct)}%` : ""}</span
            >
          </div>
          <div
            class="progress-track mt-1.5"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(spendPct ?? 0)}
            aria-label={$t("Your budget")}
          >
            <div class="progress-bar" style:width={`${spendPct ?? 0}%`}></div>
          </div>
          <dl class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <dt class="text-caption text-ink-muted">{$t("Used this cycle")}</dt>
              <dd class="tabular-nums text-ink-strong" data-testid="budget-used">
                {formatUsd(budgetSpent)}
              </dd>
            </div>
            <div>
              <dt class="text-caption text-ink-muted">{$t("Remaining")}</dt>
              <dd class="tabular-nums text-ink-strong" data-testid="budget-remaining">
                {formatUsd(Math.max(0, spendCap - budgetSpent))}
              </dd>
            </div>
            {#if budget?.current_cycle}
              <div>
                <dt class="text-caption text-ink-muted">{$t("Next reset")}</dt>
                <dd class="text-ink-strong" data-testid="budget-reset">
                  {formatTimestamp(budget.current_cycle.resets_at, $locale)}
                </dd>
              </div>
            {/if}
          </dl>
          {#if budget?.window_seconds && budget.weekly_anchor == null}
            <p class="field-help mt-2">
              {$t("Resets every {hours}h. Over budget: {behavior}.", {
                hours: Math.round((budget.window_seconds ?? 0) / 3600),
                behavior: $t(enumLabel("overBudget", budget?.behavior)),
              })}
            </p>
          {/if}
        {/if}
        {#if budget?.current_cycle}
          {#each [{ label: $t("Requests"), unit: budget.current_cycle.requests }, { label: $t("Tokens"), unit: budget.current_cycle.tokens }] as item (item.label)}
            {#if item.unit}
              <p class="mt-1 text-sm">
                {item.label}: {$t("{used} used, {remaining} remaining of {limit}", {
                  used: formatNumber(item.unit.used, $locale),
                  remaining: formatNumber(Math.max(0, item.unit.remaining), $locale),
                  limit: formatNumber(item.unit.limit, $locale),
                })}
              </p>
            {/if}
          {/each}
        {/if}
      </section>

      <!-- Charts: trend 8 columns, model share 4. -->
      <div class="grid grid-cols-1 gap-4 @min-[64rem]:grid-cols-12">
        <section class="card @min-[64rem]:col-span-8" data-testid="trend-card">
          <h2 class="section-header mb-3">{$t("Token usage over time")}</h2>
          {#if trend.length > 0}
            <TokenTrendChart points={trend} {bucket} />
          {:else}
            <div class="empty-state">
              {$t("No token usage recorded in this window yet.")}
            </div>
          {/if}
        </section>
        <section class="card @min-[64rem]:col-span-4" data-testid="model-share-card">
          <h2 class="section-header mb-3">{$t("Tokens by model")}</h2>
          {#if shareRows.length > 0}
            <ModelShareCard rows={shareRows} />
          {:else}
            <div class="empty-state">
              {$t("No token usage recorded in this window yet.")}
            </div>
          {/if}
        </section>
      </div>

      <!-- One card for the two breakdown tables: by model, and (wide windows) by day. -->
      {#if modelRows.length > 0 || dailyRows.length > 0}
        <section class="card flex flex-col gap-3" data-testid="breakdown-card">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <Segmented
              data-testid="breakdown-tabs"
              label={$t("Usage breakdown")}
              value={tab}
              options={tabOptions}
              onchange={(next) => selectTab(next as OverviewTab)}
            />
          </div>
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
                        <span
                          class="mr-1.5 inline-block size-2.5 rounded-full align-middle"
                          style:background-color={modelColor.get(row.model) ??
                            CHART_OTHER_COLOR}
                        ></span>
                        <span class="align-middle">{row.model}</span>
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
        </section>
      {/if}

      <!-- Recent requests: the same rows as the full list. -->
      <section data-testid="recent-requests">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="section-header">{$t("Recent requests")}</h2>
          <a class="link-inline text-sm font-medium" href={viewAllHref}
            >{$t("View all")} →</a
          >
        </div>
        {#if recent.length === 0}
          <div class="empty-state">{$t("No requests yet.")}</div>
        {:else}
          <RequestsTable items={recent} {detailHref} />
        {/if}
      </section>
    </div>
  {/if}
</div>
