<script lang="ts">
  import {
    Card,
    CardGrid,
    createPagedLoader,
    EmptyState,
    FactGrid,
    InfiniteSentinel,
    ModelShare,
    Page,
    rankModels,
    SectionNav,
    StatStrip,
    TrendLegend,
    trendLegend,
    trendPoints,
    type PagedState,
  } from "@helm/ui";
  import { onMount, untrack } from "svelte";
  import { goto, pushState, replaceState } from "$app/navigation";
  import { base } from "$app/paths";
  import { page as pageStore } from "$app/stores";
  import {
    accessRows,
    accountSearch,
    accountWindow,
    ACCOUNT_SECTIONS,
    contentText,
    memoryModeText,
    parseAccountQuery,
    type AccountQuery,
    type AccountSection,
  } from "$lib/account-page";
  import {
    getMe,
    getMemoryStats,
    getRequests,
    getUsage,
    type MemoryStats,
    type Me,
    type PortalRequestRow,
    type UsageStats,
  } from "$lib/api/portal";
  import BudgetMeter from "$lib/components/BudgetMeter.svelte";
  import ModelDonut from "$lib/components/ModelDonut.svelte";
  import PortalRequestRows from "$lib/components/PortalRequestRows.svelte";
  import RangeBar from "$lib/components/RangeBar.svelte";
  import TokenTrendChart from "$lib/components/TokenTrendChart.svelte";
  import { overviewBucket } from "$lib/overview";
  import { errorText } from "$lib/errors";
  import { enumLabel } from "$lib/format/enum-labels";
  import { locale, t } from "$lib/i18n";
  import {
    formatDurationMs,
    formatNumber,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from "$lib/format";
  import {
    DEFAULT_RANGE,
    filtersToSearch,
    REQUESTS_BATCH_SIZE,
    requestDetailHref,
    resolveWindow,
    todayLocalDate,
    type RangeKey,
  } from "$lib/requests-filters";

  // The read-only twin of the admin's key detail page: the same single column and the same
  // cards, with every edit left out. `?section=` says which part the reader is on and
  // `range` / `start` / `end` is the window of Usage and Requests, so a refresh, back and
  // forward and a copied link restore the same view.
  let me = $state<Me | null>(null);
  let todayStats = $state<UsageStats | null>(null);
  let windowStats = $state<UsageStats | null>(null);
  // Spend, tokens and requests counted inside the budget's own reset window (all time for a
  // cap that never resets), and the weekly cycle the gateway is counting in.
  let spent = $state(0);
  let tokensUsed = $state(0);
  let requestsUsed = $state(0);
  let cycle = $state<UsageStats["budget"]["current_cycle"]>(null);
  let loading = $state(true);
  let loadError = $state("");
  let latestUsage = 0;

  const query = $derived<AccountQuery>(
    parseAccountQuery($pageStore.url.searchParams),
  );

  // The address bar (`location`), not `$page.url`, is the source of truth for the section:
  // the shallow `pushState` / `replaceState` write it at once but never move `$page.url`.
  const addressSection = (): AccountSection =>
    parseAccountQuery(new URLSearchParams(location.search)).section;
  let activeSection = $state<AccountSection>(addressSection());
  const linkedSection = $derived(
    activeSection === "overview" ? undefined : activeSection,
  );
  const sectionSearch = (section: AccountSection): string => {
    const qs = accountSearch({ ...query, section });
    return qs ? `?${qs}` : "?";
  };
  function pushSection(id: string): void {
    activeSection = id as AccountSection;
    pushState(sectionSearch(activeSection), {});
  }
  function replaceSection(id: string): void {
    activeSection = id as AccountSection;
    replaceState(sectionSearch(activeSection), {});
  }
  function jumpTo(event: MouseEvent, id: AccountSection): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView({ block: "start" });
    pushSection(id);
  }
  $effect(() => {
    void $pageStore;
    const next = addressSection();
    if (next !== untrack(() => activeSection)) {
      document.getElementById(next)?.scrollIntoView({ block: "start" });
      activeSection = next;
    }
  });

  const SECTION_LABELS: Record<AccountSection, string> = {
    overview: "Overview",
    usage: "Usage",
    memory: "Memory",
    requests: "Requests",
  };
  const sectionItems = $derived(
    ACCOUNT_SECTIONS.map((id) => ({
      id,
      label: $t(SECTION_LABELS[id]),
      testid: `account-tab-${id}`,
    })),
  );

  // ── The window of Usage and Requests ───────────────────────────────────────────────
  let customStart = $state(untrack(() => query.startDate) ?? "");
  let customEnd = $state(untrack(() => query.endDate) ?? "");
  $effect(() => {
    customStart = query.startDate ?? "";
    customEnd = query.endDate ?? "";
  });
  const today = todayLocalDate();
  const customActive = $derived(Boolean(query.startDate && query.endDate));
  function go(next: AccountQuery): void {
    const qs = accountSearch({ ...next, section: activeSection });
    void goto(qs ? `?${qs}` : "?", { keepFocus: true, noScroll: true });
  }
  function selectRange(range: RangeKey): void {
    go({ range, section: activeSection });
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    go({
      range: query.range,
      startDate: customStart,
      endDate: customEnd,
      section: activeSection,
    });
  }
  function clearCustom(): void {
    go({ range: DEFAULT_RANGE, section: activeSection });
  }

  // ── Loading ────────────────────────────────────────────────────────────────────────
  const tz = () => -new Date().getTimezoneOffset(); // east-positive minutes

  async function loadKey(): Promise<void> {
    try {
      const account = await getMe();
      me = account;
      const now = Date.now();
      const windowMs = account.budget.window_seconds
        ? account.budget.window_seconds * 1000
        : null;
      const todayWindow = resolveWindow("today", now);
      const [budgetStats, todayUsage] = await Promise.all([
        getUsage(
          windowMs
            ? { start: now - windowMs, end: now }
            : { start: 0, end: now },
        ),
        getUsage({
          bucket: "hour",
          tz: tz(),
          start: todayWindow.start ?? 0,
          end: now,
        }),
      ]);
      cycle = budgetStats.budget?.current_cycle ?? null;
      spent = cycle?.spend_usd?.used ?? budgetStats.totals.cost_usd;
      tokensUsed = budgetStats.totals.total_tokens;
      requestsUsed = budgetStats.totals.requests;
      todayStats = todayUsage;
    } catch (e) {
      loadError = errorText(e, $t("Could not load your key details."));
    } finally {
      loading = false;
    }
  }

  const bucket = $derived(overviewBucket(query));
  async function loadWindow(q: AccountQuery): Promise<void> {
    const id = ++latestUsage;
    try {
      const { start, end } = accountWindow(q, Date.now());
      const stats = await getUsage({
        bucket: overviewBucket(q),
        tz: tz(),
        start,
        end,
      });
      if (id === latestUsage) windowStats = stats;
    } catch {
      if (id === latestUsage) windowStats = null;
    }
  }
  const windowKey = $derived(
    `${query.range}|${query.startDate ?? ""}|${query.endDate ?? ""}`,
  );
  $effect(() => {
    void windowKey;
    untrack(() => void loadWindow(query));
  });

  let memoryStats = $state<MemoryStats | null>(null);
  let memoryFailed = $state(false);
  onMount(() => {
    void loadKey();
    void (async () => {
      try {
        memoryStats = await getMemoryStats();
      } catch {
        memoryFailed = true;
      }
    })();
  });

  // ── Requests: this key's requests, loaded batch by batch as you scroll ─────────────
  let paged = $state<PagedState<PortalRequestRow>>({
    items: [],
    total: null,
    loading: false,
    error: false,
    done: false,
  });
  let activeWindow: { start: number; end: number } = { start: 0, end: 0 };
  const loader = createPagedLoader<PortalRequestRow>({
    pageSize: REQUESTS_BATCH_SIZE,
    key: (r) => r.request_id,
    onChange: (s) => (paged = s),
    fetchPage: async (pageNo, pageSize) => {
      const r = await getRequests({
        page: pageNo,
        pageSize,
        start: activeWindow.start,
        end: activeWindow.end,
      });
      return { items: r.items, total: r.total };
    },
  });
  let requestsNear = $state(false);
  const requestsScope = $derived(requestsNear ? windowKey : "");
  $effect(() => {
    if (!requestsScope) return;
    untrack(() => {
      activeWindow = accountWindow(query, Date.now());
      void loader.reset();
    });
  });

  const listSearch = $derived(
    filtersToSearch({
      range: query.range,
      startDate: query.startDate,
      endDate: query.endDate,
    }),
  );
  const viewAllRequestsHref = $derived(
    `${base}/requests${listSearch ? `?${listSearch}` : ""}`,
  );
  // A request opened from here returns to (and walks) the request list of the same window.
  function detailHref(requestId: string): string {
    return requestDetailHref(
      `${base}/requests`,
      requestId,
      viewAllRequestsHref,
    );
  }

  // ── What the cards show ────────────────────────────────────────────────────────────
  const todayItems = $derived(
    todayStats
      ? [
          {
            key: "requests",
            label: $t("Requests"),
            value: formatTokens(todayStats.totals.requests),
            testid: "today-requests",
          },
          {
            key: "errors",
            label: $t("Errors"),
            value: formatTokens(todayStats.totals.error_count),
            tone:
              todayStats.totals.error_count > 0
                ? ("danger" as const)
                : undefined,
            testid: "today-errors",
          },
          {
            key: "tokens",
            label: $t("Total tokens"),
            value: formatTokens(todayStats.totals.total_tokens),
            testid: "today-tokens",
          },
          {
            key: "spend",
            label: $t("Spend"),
            value: formatUsd(todayStats.totals.cost_usd),
            testid: "today-spend",
          },
        ]
      : [],
  );

  const access = $derived(
    me
      ? accessRows(me, $t, (n) => formatNumber(n, $locale)).map((row) => ({
          label: row.label,
          value: row.value,
        }))
      : [],
  );

  function usedPct(used: number, cap: number | null): number | null {
    return cap !== null && cap > 0 ? Math.min(100, (used / cap) * 100) : null;
  }
  const budgetCaps = $derived(
    me ? [me.budget.spend_usd, me.budget.tokens, me.budget.requests] : [],
  );
  const unlimited = $derived(budgetCaps.every((cap) => cap === null));

  const avgTps = $derived(
    formatTps(windowStats?.totals.avg_tps, (value) => value),
  );
  const trend = $derived(
    trendPoints(
      (windowStats?.series ?? []).map((b) => ({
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
      (windowStats?.by_model ?? []).map((m) => ({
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
  const usageItems = $derived.by(() => {
    const totals = windowStats?.totals;
    if (!totals) return [];
    const successRate =
      totals.requests > 0
        ? Math.round((totals.ok_count / totals.requests) * 100)
        : null;
    return [
      {
        key: "requests",
        label: $t("Requests"),
        value: formatTokens(totals.requests),
        testid: "stat-requests",
      },
      {
        key: "success",
        label: $t("Success rate"),
        value: successRate === null ? "—" : `${successRate}%`,
        hint: $t("Errors: {count}", {
          count: formatTokens(totals.error_count),
        }),
        testid: "stat-success",
      },
      {
        key: "latency",
        label: $t("Avg latency"),
        value:
          totals.avg_latency_ms == null
            ? "—"
            : formatDurationMs(totals.avg_latency_ms),
        testid: "stat-latency",
      },
      {
        key: "speed",
        label: $t("Avg speed"),
        value: avgTps,
        unit: avgTps !== "—" ? $t("tok/s") : undefined,
        testid: "stat-speed",
      },
      {
        key: "spend",
        label: $t("Spend"),
        value: formatUsd(totals.cost_usd),
        testid: "stat-spend",
      },
      {
        key: "tokens",
        label: $t("Total tokens"),
        value: formatTokens(totals.total_tokens),
        hint: [
          `${$t("Input")} ${formatTokens(totals.prompt_tokens)}`,
          `${$t("Output")} ${formatTokens(totals.completion_tokens)}`,
          `${$t("Cached")} ${formatTokens(totals.cached_tokens)}`,
        ].join(" · "),
        testid: "stat-tokens",
      },
    ];
  });

  const memoryItems = $derived(
    memoryStats
      ? [
          {
            key: "facts",
            label: $t("Remembered facts"),
            value: formatNumber(memoryStats.storage.activeFacts, $locale),
            testid: "memory-facts",
          },
          {
            key: "reflections",
            label: $t("Summaries"),
            value: formatNumber(memoryStats.storage.activeReflections, $locale),
            testid: "memory-reflections",
          },
          {
            key: "threads",
            label: $t("Conversations"),
            value: formatNumber(memoryStats.storage.threads, $locale),
          },
        ]
      : [],
  );
  const memoryLastLearned = $derived(
    memoryStats?.activity.lastFactUpdatedAt ??
      memoryStats?.activity.lastReflectionUpdatedAt ??
      null,
  );
  const memoryEmpty = $derived(
    memoryStats !== null &&
      memoryStats.storage.activeFacts === 0 &&
      memoryStats.storage.activeReflections === 0,
  );
</script>

{#snippet seeUsage()}
  <a
    class="link-inline text-body"
    href={sectionSearch("usage")}
    onclick={(event) => jumpTo(event, "usage")}>{$t("See usage")} →</a
  >
{/snippet}

{#snippet memorySettingsLink()}
  <a class="link-inline ml-1" href={`${base}/memory?settings=1`}
    >{$t("Memory settings")} →</a
  >
{/snippet}

{#snippet memoryValue()}
  <span data-testid="account-memory-mode">
    {me ? memoryModeText(me.memory.mode, $t) : ""}
    {@render memorySettingsLink()}
  </span>
{/snippet}

{#snippet usageActions()}
  <RangeBar
    range={query.range}
    bind:start={customStart}
    bind:end={customEnd}
    active={customActive}
    max={today}
    variant="segmented"
    onselect={selectRange}
    onapply={applyCustom}
    onclear={clearCustom}
  />
{/snippet}

{#snippet trendLegendActions()}
  <TrendLegend items={legend} />
{/snippet}

{#snippet openMemory()}
  <a class="btn-secondary" data-testid="open-memory" href={`${base}/memory`}
    >{$t("Open memory")} →</a
  >
{/snippet}

{#snippet requestsActions()}
  {#if paged.total !== null}
    <span data-testid="account-requests-total" class="text-body text-ink-muted">
      {$t("{count} in window", { count: formatNumber(paged.total, $locale) })}
    </span>
  {/if}
  <a
    data-testid="view-all-requests"
    class="link-inline text-body"
    href={viewAllRequestsHref}>{$t("View all")} →</a
  >
{/snippet}

{#snippet resetFooter()}
  {#if cycle}
    <p class="flex items-baseline justify-between gap-4">
      <span>{$t("Next reset")}</span>
      <span class="text-ink" data-testid="budget-reset"
        >{formatTimestamp(cycle.resets_at, $locale)}</span
      >
    </p>
  {/if}
  {#if me && me.budget.window_seconds && me.budget.weekly_anchor == null}
    <p class="text-caption">
      {$t("Resets every {hours}h. Over budget: {behavior}.", {
        hours: Math.round(me.budget.window_seconds / 3600),
        behavior: $t(enumLabel("overBudget", me.budget.behavior)),
      })}
    </p>
  {/if}
{/snippet}

<Page
  title={$t("My key")}
  description={$t(
    "These settings are managed by your administrator. Contact them to change anything.",
  )}
  state={loading ? "loading" : loadError ? "error" : "ready"}
  error={{ message: loadError }}
  loadingLabel={$t("Loading…")}
  testid="account-page"
  canvas
>
  {#snippet titleExtra()}
    {#if me}
      <code
        class="font-mono text-body text-ink-muted"
        data-testid="account-prefix">{me.key_prefix}…</code
      >
      <span class="status-dot status-dot-success" data-testid="account-status"
        >{$t("active")}</span
      >
      <span class={me.role === "root" ? "badge-warning" : "badge-neutral"}
        >{$t(enumLabel("role", me.role))}</span
      >
    {/if}
  {/snippet}

  {#if me}
    <SectionNav
      items={sectionItems}
      active={linkedSection}
      label={$t("Key sections")}
      onpush={pushSection}
      onreplace={replaceSection}
      testid="account-sections"
    />

    <!-- The admin's key page, read only: today (12), the three groups of settings (4 + 4 + 4 on
         a wide page, 6 + 6 then 12 on a laptop), this period's numbers (12) with the trend (8)
         beside the model share (4), what the gateway remembered (12), then the requests (12). -->
    <CardGrid testid="account-grid">
      <Card
        id="overview"
        title={$t("Today")}
        actions={seeUsage}
        padding="none"
        testid="account-today"
      >
        {#if todayStats && todayStats.totals.requests > 0}
          <StatStrip
            items={todayItems}
            variant="cells"
            testid="account-today-stats"
          />
        {:else}
          <p
            class="p-[var(--space-card)] text-body text-ink-muted"
            data-testid="today-empty"
          >
            {$t("No requests from this key today.")}
          </p>
        {/if}
      </Card>

      <Card
        title={$t("Access")}
        span={{ base: 12, lg: 6, xl: 4 }}
        testid="account-access"
      >
        <FactGrid items={access} layout="rows" />
      </Card>

      <Card
        title={$t("Content and memory")}
        span={{ base: 12, lg: 6, xl: 4 }}
        testid="account-content"
      >
        <FactGrid
          items={[
            {
              label: $t("Request content storage"),
              value: contentText(me.request_content, $t),
            },
            { label: $t("Memory"), content: memoryValue },
          ]}
          layout="rows"
        />
      </Card>

      <Card
        title={$t("Limits and budget")}
        footer={!unlimited && (cycle || me.budget.window_seconds)
          ? resetFooter
          : undefined}
        span={{ base: 12, xl: 4 }}
        testid="account-limits"
      >
        {#if unlimited}
          <p class="text-body text-ink-muted" data-testid="budget-unlimited">
            {$t("All limits follow the system default (no limit).")}
          </p>
        {:else}
          <div class="flex flex-col gap-5">
            {#if me.budget.spend_usd !== null}
              <BudgetMeter
                label={$t("Spend limit")}
                used={formatUsd(spent)}
                limit={formatUsd(me.budget.spend_usd)}
                remaining={formatUsd(Math.max(0, me.budget.spend_usd - spent))}
                pct={usedPct(spent, me.budget.spend_usd)}
                usedTestid="budget-used"
                remainingTestid="budget-remaining"
              />
            {/if}
            {#if me.budget.tokens !== null}
              <BudgetMeter
                label={$t("Token budget")}
                used={formatTokens(tokensUsed)}
                limit={formatTokens(me.budget.tokens)}
                remaining={formatTokens(
                  Math.max(0, me.budget.tokens - tokensUsed),
                )}
                pct={usedPct(tokensUsed, me.budget.tokens)}
              />
            {/if}
            {#if me.budget.requests !== null}
              <BudgetMeter
                label={$t("Requests")}
                used={formatTokens(requestsUsed)}
                limit={formatTokens(me.budget.requests)}
                remaining={formatTokens(
                  Math.max(0, me.budget.requests - requestsUsed),
                )}
                pct={usedPct(requestsUsed, me.budget.requests)}
              />
            {/if}
          </div>
        {/if}
      </Card>

      <Card
        id="usage"
        title={$t("Usage")}
        actions={usageActions}
        padding="none"
        testid="account-usage"
      >
        {#if windowStats && windowStats.totals.requests === 0}
          <div class="p-[var(--space-card)]" data-testid="account-usage-empty">
            <p class="text-body text-ink">
              {$t("This key has no requests in the selected period.")}
            </p>
            <p class="text-body text-ink-muted">
              {$t("Try a longer period to see its earlier usage.")}
            </p>
          </div>
        {:else if windowStats}
          <StatStrip
            items={usageItems}
            variant="cells"
            testid="account-usage-stats"
          />
        {/if}
      </Card>

      {#if windowStats && windowStats.totals.requests > 0}
        <Card
          title={$t("Token usage over time")}
          actions={trendLegendActions}
          span={{ base: 12, lg: 8 }}
          testid="trend-card"
        >
          {#if trend.length > 0}
            <TokenTrendChart points={trend} {bucket} legend={false} />
          {:else}
            <EmptyState
              title={$t("No token usage recorded in this window yet.")}
            />
          {/if}
        </Card>
        <Card
          title={$t("Tokens by model")}
          span={{ base: 12, lg: 4 }}
          testid="model-share-card"
        >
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
        </Card>
      {/if}

      <Card
        id="memory"
        title={$t("Memory")}
        actions={openMemory}
        testid="account-memory"
      >
        <div
          class="flex flex-col gap-4 @3xl:flex-row @3xl:items-center @3xl:justify-between @3xl:gap-10"
        >
          <div class="flex min-w-0 flex-col gap-1.5 @3xl:flex-1">
            <p class="text-body text-ink-muted">
              {$t(
                "What Helm has remembered for this key. Memory is shared by everything that uses the same project.",
              )}
            </p>
            <p class="text-caption text-ink-muted">
              {$t("Project")}: {me.memory.project_name ??
                $t("Private to this key")}
            </p>
            {#if memoryStats}
              <p class="text-caption text-ink-muted">
                {$t("Last learned")}: {memoryLastLearned
                  ? formatTimestamp(memoryLastLearned, $locale)
                  : "—"}
              </p>
            {/if}
          </div>
          {#if memoryFailed}
            <p class="alert-error" data-testid="account-memory-error">
              {$t("Could not load the memory summary.")}
            </p>
          {:else if memoryStats}
            <div class="@3xl:w-[32rem] @3xl:shrink-0">
              <StatStrip items={memoryItems} min="8rem" />
            </div>
          {/if}
        </div>
        {#if memoryEmpty}
          <div class="mt-4" data-testid="account-memory-empty">
            <EmptyState
              title={me.memory.mode === "off"
                ? $t(
                    "Memory is off for this key and nothing has been remembered yet.",
                  )
                : $t(
                    "Nothing remembered yet. Facts appear here after this key has had a few conversations.",
                  )}
            />
          </div>
        {/if}
      </Card>

      <Card
        id="requests"
        title={$t("Requests")}
        meta={$t("The period chosen under Usage applies here too.")}
        actions={requestsActions}
        padding={paged.items.length > 0 ? "none" : "md"}
        testid="account-requests"
      >
        {#if !requestsNear}
          <!-- Fires once the section is near the screen: that is when the first batch loads. -->
          <InfiniteSentinel onvisible={() => (requestsNear = true)} />
        {/if}

        {#if paged.items.length > 0}
          <PortalRequestRows items={paged.items} {detailHref} detailed />
        {:else if requestsNear && !paged.loading && !paged.error}
          <p
            class="text-body text-ink-muted"
            data-testid="account-requests-empty"
          >
            {$t("No requests for this key in the selected window.")}
          </p>
        {/if}

        {#if paged.loading}
          <div
            data-testid="account-requests-loading"
            class="flex items-center justify-center gap-2 py-4 text-body text-ink-muted"
            role="status"
          >
            {$t("Loading…")}
          </div>
        {:else if paged.error}
          <div
            class="flex flex-col items-center gap-2 py-4 text-body text-ink-muted"
          >
            <p class="alert-error" data-testid="account-requests-error">
              {$t("Could not load requests.")}
            </p>
            <button
              type="button"
              class="btn-secondary"
              onclick={() => void loader.retry()}>{$t("Retry")}</button
            >
          </div>
        {/if}

        {#if requestsNear && !paged.done && !paged.error}
          <InfiniteSentinel
            watch={paged.items.length}
            onvisible={() => void loader.loadMore()}
          />
        {/if}
      </Card>
    </CardGrid>
  {/if}
</Page>
