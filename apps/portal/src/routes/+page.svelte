<script lang="ts">
  import { errorText } from "$lib/errors";
  import {
    CHART_COLORS,
    CHART_OTHER_COLOR,
    groupTopSlices,
    PageHeader,
    sliceColor,
  } from "@helm/ui";
  import { AreaChart, PieChart, Tooltip } from "layerchart";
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
    formatDate,
  } from "$lib/format";
  import {
    formatTrendTick,
    pctDelta,
    tokenSharePct,
    trendAxisTicks,
  } from "$lib/dashboard-chart";
  import RangeFilter from "$lib/components/RangeFilter.svelte";
  import RefreshControl from "$lib/components/RefreshControl.svelte";
  import {
    DEFAULT_RANGE,
    resolveWindow,
    type RangeKey,
  } from "$lib/requests-filters";
  import {
    getUsage,
    getRequests,
    type UsageStats,
    type PortalRequestRow,
  } from "$lib/api/portal";

  let range = $state<RangeKey>(DEFAULT_RANGE);
  let stats = $state<UsageStats | null>(null);
  let previousStats = $state<UsageStats | null>(null);
  let recent = $state<PortalRequestRow[]>([]);
  let loading = $state(true);
  let error = $state("");

  // Hour buckets read well for a single day; daily buckets for wider windows.
  const bucket = $derived<"hour" | "day">(
    range === "today" || range === "yesterday" ? "hour" : "day",
  );
  // Baseline for the period-over-period delta = the equally-long window immediately
  // before the selected one: for today, the same number of hours just before midnight
  // (NOT yesterday's whole day); for yesterday, the full day before; 7d/30d, the
  // previous 7/30 days. The label names that baseline.
  // Speed number without its unit: the unit renders beside it as a smaller .kpi-unit.
  const avgTps = $derived(
    formatTps(stats?.totals.avg_tps, (value) => value),
  );
  const deltaLabel = $derived(
    range === "today"
      ? $t("vs the same-length period before")
      : range === "yesterday"
        ? $t("vs the full day before")
        : range === "all"
          ? ""
          : $t("vs previous period"),
  );

  async function load(current: RangeKey = range) {
    loading = true;
    error = "";
    try {
      const tz = -new Date().getTimezoneOffset(); // east-positive minutes
      const now = Date.now();
      const win = resolveWindow(current, now);
      const start = win.start ?? 0;
      const end = win.end ?? now;
      // Previous equal-length window (skip for 'all' — no meaningful baseline).
      const span = end - start;
      const prevWin =
        current === "all" ? null : { start: start - span, end: start };
      const [s, p, r] = await Promise.all([
        getUsage({ bucket, tz, start, end }),
        prevWin
          ? getUsage({ bucket, tz, start: prevWin.start, end: prevWin.end })
          : Promise.resolve(null),
        getRequests({ pageSize: 8, start, end }),
      ]);
      stats = s;
      previousStats = p;
      recent = r.items;
    } catch (e) {
      error = errorText(e, "load failed");
    } finally {
      loading = false;
    }
  }

  // Re-load whenever the range changes (also drives the initial load).
  $effect(() => {
    void load(range);
  });

  function selectRange(next: RangeKey): void {
    range = next;
  }

  // Trend points for the area chart.
  type TrendPoint = {
    date: Date;
    input: number;
    output: number;
    cost: number | null;
  };
  const trend = $derived<TrendPoint[]>(
    (stats?.series ?? []).map((b) => ({
      date: new Date(b.bucket_start_ms),
      input: b.prompt_tokens,
      output: b.completion_tokens,
      cost: b.cost_usd,
    })),
  );
  const trendTicks = $derived(trendAxisTicks(trend));
  const TREND_SERIES = $derived([
    {
      key: "input",
      label: $t("Input tokens"),
      value: (d: TrendPoint) => d.input,
      color: CHART_COLORS[0],
    },
    {
      key: "output",
      label: $t("Output tokens"),
      value: (d: TrendPoint) => d.output,
      color: CHART_COLORS[2],
    },
  ]);

  // `others` is set on the grouped "Other" bucket: how many models it folds together.
  type ModelSlice = {
    model: string;
    tokens: number;
    cost: number | null;
    others?: number;
  };
  const byModel = $derived<ModelSlice[]>(
    (stats?.by_model ?? [])
      .filter((m) => m.total_tokens > 0)
      .map((m) => ({
        model: m.model ?? $t("unknown"),
        tokens: m.total_tokens,
        cost: m.cost_usd,
      })),
  );

  // "By model" table: the SAME by_model list the donut chart slices, with the
  // per-model request count added and a share% computed against the total
  // tokens across every model (matches the donut's proportions exactly).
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
    byModel.reduce((sum, m) => sum + m.tokens, 0),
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
        sharePct: tokenSharePct(m.total_tokens, modelTotalTokens),
      })),
  );

  // Daily usage table: only meaningful once the range is wide enough that the
  // series is bucketed by day (7d / 30d / all) — for today/yesterday the hourly
  // series belongs in the trend chart above, not a second redundant table.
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
  // Donut: the top 5 models by tokens keep a colour each, everything smaller folds
  // into one grey "Other" slice (presentation only — the numbers are unchanged). The
  // legend and the slice colours are driven by the same list.
  const donutSlices = $derived<ModelSlice[]>(
    groupTopSlices(byModel, {
      value: (m) => m.tokens,
      other: (rest) => ({
        model: $t("Other"),
        tokens: rest.reduce((sum, m) => sum + m.tokens, 0),
        cost: rest.some((m) => m.cost !== null)
          ? rest.reduce((sum, m) => sum + (m.cost ?? 0), 0)
          : null,
        others: rest.length,
      }),
    }),
  );
  const SLICE_COLORS = $derived(donutSlices.map((slice, i) => sliceColor(i, Boolean(slice.others))));
  // The "By model" table lists every model: colour each by its donut rank (grey when it
  // is folded into "Other").
  const modelColor = $derived(
    new Map(
      donutSlices.map((slice, i) => [slice.model, sliceColor(i, Boolean(slice.others))] as const),
    ),
  );

  // Re-derived on a language switch so axis/tooltip re-render: zh `11:00` /
  // `12月21日`, never `12:00 AM`.
  const formatTrendAxisValue = $derived.by(() => {
    const loc = $locale;
    return (value: unknown): string => {
      const date =
        value instanceof Date ? value : new Date(value as string | number);
      return formatTrendTick(date, bucket, loc);
    };
  });
  const formatTrendTooltipValue = $derived.by(() => {
    const loc = $locale;
    return (value: unknown): string => {
      const date =
        value instanceof Date ? value : new Date(value as string | number);
      return bucket === "day"
        ? formatDate(date, loc)
        : formatTimestamp(date, loc, { seconds: false });
    };
  });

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
</script>

{#snippet deltaBadge(delta: Delta | undefined, fmt: (n: number) => string)}
  {#if delta && delta.pct !== null && deltaLabel}
    <div
      class="mt-0.5 text-xs text-ink-muted"
      title={$t("Previous: {value}", { value: fmt(delta.base) })}
    >
      {delta.pct >= 0 ? "↑" : "↓"}{Math.abs(delta.pct)}% {deltaLabel}
    </div>
  {/if}
{/snippet}

<PageHeader class="mb-2" title={$t("Overview")}>
  {#snippet secondary()}
    <RangeFilter value={range} onChange={selectRange} />
    <RefreshControl onRefresh={() => load()} />
  {/snippet}
</PageHeader>

{#if error}
  <p class="alert-error">{error}</p>
{:else if loading}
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
  <!-- Stat cards -->
  <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
    <div class="card">
      <div class="section-desc">{$t("Requests")}</div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {formatTokens(stats.totals.requests)}
      </div>
      {@render deltaBadge(deltas?.requests, formatTokens)}
    </div>
    <div class="card">
      <div class="section-desc">{$t("Success rate")}</div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {successRate === null ? "—" : `${successRate}%`}
      </div>
      {@render deltaBadge(deltas?.successRate, (n) => `${Math.round(n)}%`)}
    </div>
    <div class="card">
      <div class="section-desc">{$t("Total tokens")}</div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {formatTokens(stats.totals.total_tokens)}
      </div>
      {@render deltaBadge(deltas?.totalTokens, formatTokens)}
    </div>
    <div class="card">
      <div class="section-desc">{$t("Spend")}</div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">{formatUsd(spent)}</div>
      {@render deltaBadge(deltas?.spend, formatUsd)}
    </div>
  </div>

  <div class="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
    <div class="card">
      <div class="section-desc">
        {$t("Errors")}
      </div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {formatTokens(stats.totals.error_count)}
      </div>
      <div class="mt-0.5 text-xs text-ink-muted">
        {$t("Successful: {count}", {
          count: formatTokens(stats.totals.ok_count),
        })}
      </div>
    </div>
    <div class="card">
      <div class="section-desc">
        {$t("Avg latency")}
      </div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {stats.totals.avg_latency_ms == null
          ? "—"
          : formatDurationMs(stats.totals.avg_latency_ms)}
      </div>
    </div>
    <div class="card">
      <div class="section-desc">
        {$t("Avg speed")}
      </div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {avgTps}{#if avgTps !== "—"}<span class="kpi-unit">{$t("tok/s")}</span>{/if}
      </div>
    </div>
    <div class="card">
      <div class="section-desc">
        {$t("Cache hit rate")}
      </div>
      <div class="mt-1 whitespace-nowrap text-2xl font-semibold">
        {stats.totals.cache_hit_rate == null
          ? "—"
          : new Intl.NumberFormat($locale, {
              style: "percent",
              maximumFractionDigits: 1,
            }).format(stats.totals.cache_hit_rate)}
      </div>
      <div class="mt-0.5 text-xs text-ink-muted">
        {$t("Cached tokens: {count}", {
          count: formatTokens(stats.totals.cached_tokens),
        })}
      </div>
    </div>
  </div>

  <!-- Budget -->
  <section class="card mt-4">
    <h2 class="section-header mb-2">{$t("Your budget")}</h2>
    {#if budget?.current_cycle}
      <p class="field-help">
        {$t("Next reset")}: {formatTimestamp(budget.current_cycle.resets_at, $locale)}
      </p>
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
    {#if spendCap === null}
      <p class="section-desc">{$t("No spend limit.")}</p>
    {:else}
      <div class="flex items-center justify-between text-sm">
        <span>{formatUsd(budgetSpent)} {$t("of")} {formatUsd(spendCap)}</span>
        <span class="text-ink-muted"
          >{spendPct !== null ? `${Math.round(spendPct)}%` : ""}</span
        >
      </div>
      <div class="progress-track mt-1.5">
        <div class="progress-bar" style:width={`${spendPct ?? 0}%`}></div>
      </div>
      {#if budget?.window_seconds && budget.weekly_anchor == null}
        <p class="field-help mt-1.5">
          {$t("Resets every {hours}h. Over budget: {behavior}.", {
            hours: Math.round((budget.window_seconds ?? 0) / 3600),
            behavior: $t(enumLabel("overBudget", budget?.behavior)),
          })}
        </p>
      {/if}
    {/if}
  </section>

  <!-- Charts -->
  <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
    <section class="card lg:col-span-2">
      <h2 class="section-header mb-3">{$t("Token usage over time")}</h2>
      {#if trend.length > 0}
        <div class="h-64">
          <!-- LayerChart reads series labels and axis formatters once at mount, so a
               locale change (or the dictionary arriving after first paint) must remount
               it or the legend stays in English. -->
          {#key $locale}
          <AreaChart
            data={trend}
            x={(d) => d.date}
            series={TREND_SERIES}
            legend
            props={{
              xAxis: { ticks: trendTicks, format: formatTrendAxisValue },
              yAxis: { format: formatTokens },
            }}
          >
            <svelte:fragment slot="tooltip" let:x>
              <Tooltip.Root let:data>
                <Tooltip.Header value={x(data)} format={formatTrendTooltipValue} />
                <Tooltip.List>
                  {#each TREND_SERIES as s (s.key)}
                    <Tooltip.Item
                      label={s.label}
                      value={s.value(data)}
                      color={s.color}
                      format={formatTokens}
                      valueAlign="right"
                    />
                  {/each}
                  <Tooltip.Separator />
                  <Tooltip.Item label={$t("Total cost")} valueAlign="right"
                    >{formatUsd(data.cost)}</Tooltip.Item
                  >
                </Tooltip.List>
              </Tooltip.Root>
            </svelte:fragment>
          </AreaChart>
          {/key}
        </div>
      {:else}
        <div class="empty-state">
          {$t("No token usage recorded in this window yet.")}
        </div>
      {/if}
    </section>

    <section class="card">
      <h2 class="section-header mb-3">{$t("Tokens by model")}</h2>
      {#if byModel.length > 0}
        <div class="h-56">
          <PieChart
            data={donutSlices}
            key={(d: ModelSlice) => d.model}
            value={(d: ModelSlice) => d.tokens}
            innerRadius={-40}
            cRange={SLICE_COLORS}
          >
            <svelte:fragment slot="tooltip" let:c let:cScale>
              <Tooltip.Root let:data>
                <Tooltip.List>
                  <Tooltip.Item
                    label={data.others
                      ? $t("Other models ({count})", { count: data.others })
                      : data.model}
                    value={data.tokens}
                    color={cScale?.(c(data))}
                    format={formatTokens}
                    valueAlign="right"
                  />
                  <Tooltip.Item label={$t("Cost")} valueAlign="right"
                    >{formatUsd(data.cost)}</Tooltip.Item
                  >
                </Tooltip.List>
              </Tooltip.Root>
            </svelte:fragment>
          </PieChart>
        </div>
        <ul class="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1.5">
          {#each donutSlices as slice, i (i)}
            <li class="flex items-start gap-1.5 text-xs text-ink-body">
              <span
                class="mt-0.5 size-2.5 shrink-0 rounded-full"
                style:background-color={SLICE_COLORS[i]}
              ></span>
              <span class="max-w-[10rem] break-words leading-tight"
                >{slice.model}</span
              >
            </li>
          {/each}
        </ul>
      {:else}
        <div class="empty-state">
          {$t("No token usage recorded in this window yet.")}
        </div>
      {/if}
    </section>
  </div>

  <!-- "By model" table: same data the donut slices, with request count + share%. -->
  {#if modelRows.length > 0}
    <section class="mt-4">
      <h2 class="section-header mb-3">{$t("By model")}</h2>
      <div class="cards-table-frame compact">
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
    </section>
  {/if}

  <!-- Daily usage: only shown once the series is day-bucketed (7d/30d/all) — the
       hourly today/yesterday series already has the trend chart above. -->
  {#if dailyRows.length > 0}
    <section class="mt-4">
      <h2 class="section-header mb-3">{$t("Daily usage")}</h2>
      <div class="cards-table-frame compact">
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
    </section>
  {/if}

  <!-- Recent requests -->
  <section class="mt-4">
    <div class="mb-3 flex items-center justify-between">
      <h2 class="section-header">{$t("Recent requests")}</h2>
      <a class="link-inline" href={`${base}/requests`}>{$t("View all")}</a>
    </div>
    {#if recent.length === 0}
      <div class="empty-state">{$t("No requests yet.")}</div>
    {:else}
      <div class="cards-table-frame dense">
        <table class="cards-table">
          <thead class="table-head">
            <tr>
              <th class="px-3 py-2 text-left">{$t("Time")}</th>
              <th class="px-3 py-2 text-left">{$t("Model")}</th>
              <th class="px-3 py-2 text-left">{$t("Lane")}</th>
              <th class="px-3 py-2 text-left">{$t("Status")}</th>
              <th class="px-3 py-2 text-right">{$t("Tokens")}</th>
              <th class="px-3 py-2 text-right">{$t("Cost")}</th>
            </tr>
          </thead>
          <tbody>
            {#each recent as row (row.request_id)}
              <!-- Whole row is a link to the detail (keyboard: the time cell holds
                   the real focusable <a>; mouse: click anywhere on the row). -->
              <tr
                class="cursor-pointer"
                onclick={() => goto(`${base}/requests/${row.request_id}`)}
              >
                <td data-label={$t("Time")}>
                  <a
                    class="link-inline"
                    href={`${base}/requests/${row.request_id}`}
                  >
                    {formatTimestamp(row.created_at, $locale)}
                  </a>
                </td>
                <td data-label={$t("Model")}>{row.served_model ?? "—"}</td>
                <td data-label={$t("Lane")}>{$t(enumLabel("lane", row.lane))}</td>
                <td data-label={$t("Status")}>
                  <span
                    class="badge {row.status === 'ok'
                      ? 'badge-ok'
                      : 'badge-error'}"
                    >{$t(enumLabel("status", row.status))}</span
                  >
                </td>
                <td data-label={$t("Tokens")} class="table-mode:text-right"
                  >{formatTokens(row.usage?.completion_tokens ?? null)}</td
                >
                <td data-label={$t("Cost")} class="table-mode:text-right">
                  {formatUsd(row.cost_usd)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
{/if}
