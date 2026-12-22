<script lang="ts">
  import { errorText } from "$lib/errors";
  import { Card, CardGrid, FactGrid, Page } from "@helm/ui";
  import { base } from "$app/paths";
  import BudgetMeter from "$lib/components/BudgetMeter.svelte";
  import { locale, t } from "$lib/i18n";
  import {
    formatUsd,
    formatTokens,
    formatNumber,
    formatTimestamp,
  } from "$lib/format";
  import { accountFacts } from "$lib/account-facts";
  import { enumLabel } from "$lib/format/enum-labels";
  import { getMe, getUsage, type Me, type UsageStats } from "$lib/api/portal";

  let me = $state<Me | null>(null);
  // Spend/tokens consumed within the budget's own reset window (falls back to
  // all-time when there's no window, i.e. a cap that never resets).
  let spent = $state(0);
  let tokensUsed = $state(0);
  let requestsUsed = $state(0);
  // The budget cycle the gateway is counting in (a weekly budget has an exact reset time).
  let cycle = $state<UsageStats["budget"]["current_cycle"]>(null);
  let loading = $state(true);
  let loadError = $state("");

  $effect(() => {
    void (async () => {
      try {
        const account = await getMe();
        me = account;
        const windowMs = account.budget.window_seconds
          ? account.budget.window_seconds * 1000
          : null;
        const now = Date.now();
        const stats = await getUsage(
          windowMs ? { start: now - windowMs, end: now } : {},
        );
        cycle = stats.budget?.current_cycle ?? null;
        spent = cycle?.spend_usd?.used ?? stats.totals.cost_usd;
        tokensUsed = stats.totals.total_tokens;
        requestsUsed = stats.totals.requests;
      } catch (e) {
        loadError = errorText(e, $t("Could not load your key details."));
      } finally {
        loading = false;
      }
    })();
  });

  const contentMode = $derived(me?.request_content?.mode);
  const retentionDays = $derived(me?.request_content?.retention_days);
  const facts = $derived(
    me ? accountFacts(me, $t, (n) => formatNumber(n, $locale)) : null,
  );

  // Progress-bar percent against a cap; null cap → no bar (unlimited).
  function usedPct(used: number, cap: number | null): number | null {
    return cap !== null && cap > 0 ? Math.min(100, (used / cap) * 100) : null;
  }
  const spendPct = $derived(usedPct(spent, me?.budget.spend_usd ?? null));
  const tokensPct = $derived(usedPct(tokensUsed, me?.budget.tokens ?? null));
  const requestsPct = $derived(
    usedPct(requestsUsed, me?.budget.requests ?? null),
  );
  const budgetCaps = $derived(
    me ? [me.budget.spend_usd, me.budget.tokens, me.budget.requests] : [],
  );
  const unlimited = $derived(budgetCaps.every((cap) => cap === null));
  const someUnlimited = $derived(budgetCaps.some((cap) => cap === null));

  const keyFacts = $derived(
    me
      ? [
          { label: $t("Key"), value: `${me.key_prefix}…`, mono: true },
          { label: $t("Type"), value: $t(enumLabel("role", me.role)) },
        ]
      : [],
  );
  const recordingFacts = $derived([
    {
      label: $t("Request content recording"),
      value:
        contentMode === "none"
          ? $t("Off")
          : contentMode === "session"
            ? $t("Session transcripts")
            : contentMode === "payload"
              ? $t("Full requests and responses")
              : $t("Not set"),
    },
    {
      label: $t("Recording retention"),
      value:
        retentionDays == null
          ? $t("Not set")
          : $t("Kept {days} days", { days: retentionDays }),
    },
  ]);
  const memoryFacts = $derived(
    me
      ? [
          {
            label: $t("Memory mode"),
            value: $t(enumLabel("memoryMode", me.memory.mode)),
          },
          {
            label: $t("Project"),
            value: me.memory.project_name ?? $t("Private to this key"),
          },
          {
            label: $t("Thread source"),
            value:
              me.memory.thread_source === "auto"
                ? $t("Auto (derive from client signals)")
                : $t("Header only (x-thread-id)"),
          },
        ]
      : [],
  );
</script>

{#snippet howToUse()}
  <a class="link-inline text-body" href={`${base}/connect`}>{$t("How to use this key")}</a>
{/snippet}

{#snippet viewUsage()}
  <a class="link-inline text-body" href={`${base}/`}>{$t("View usage")}</a>
{/snippet}

{#snippet memorySettings()}
  <a class="link-inline text-body" href={`${base}/memory?settings=1`}>{$t("Memory settings")}</a>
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
    "Your key and its limits. These are read-only — contact your administrator to change them.",
  )}
  state={loading ? "loading" : loadError ? "error" : "ready"}
  error={{ message: loadError }}
  loadingLabel={$t("Loading…")}
  testid="account-page"
  canvas
>
  {#if me && facts}
    <!-- Compact cards on the 12-column grid: the key (4) beside the budget (8), then the
         limits, content recording and memory (4 + 4 + 4). On a very wide page the first row
         is key, budget and limits, and recording and memory share the second. -->
    <CardGrid testid="account-grid">
      <Card
        title={$t("Key")}
        actions={howToUse}
        span={{ base: 12, lg: 4, xxl: 3 }}
        testid="key-card"
      >
        <FactGrid items={keyFacts} layout="rows" />
      </Card>

      <Card
        title={$t("Your budget")}
        actions={viewUsage}
        footer={!unlimited && (cycle || me.budget.window_seconds) ? resetFooter : undefined}
        span={{ base: 12, lg: 8, xxl: 5 }}
        testid="budget-card"
      >
        {#if unlimited}
          <p class="text-body text-ink-muted" data-testid="budget-unlimited">
            {$t("Your key has no spend, token or request limit.")}
          </p>
        {:else}
          <div class="grid gap-x-8 gap-y-5 @min-[34rem]:grid-cols-2">
            {#if me.budget.spend_usd !== null}
              <BudgetMeter
                label={$t("Spend limit")}
                used={formatUsd(spent)}
                limit={formatUsd(me.budget.spend_usd)}
                remaining={formatUsd(Math.max(0, me.budget.spend_usd - spent))}
                pct={spendPct}
                usedTestid="budget-used"
                remainingTestid="budget-remaining"
              />
            {/if}
            {#if me.budget.tokens !== null}
              <BudgetMeter
                label={$t("Token budget")}
                used={formatTokens(tokensUsed)}
                limit={formatTokens(me.budget.tokens)}
                remaining={formatTokens(Math.max(0, me.budget.tokens - tokensUsed))}
                pct={tokensPct}
              />
            {/if}
            {#if me.budget.requests !== null}
              <BudgetMeter
                label={$t("Requests")}
                used={formatTokens(requestsUsed)}
                limit={formatTokens(me.budget.requests)}
                remaining={formatTokens(Math.max(0, me.budget.requests - requestsUsed))}
                pct={requestsPct}
              />
            {/if}
          </div>
          {#if someUnlimited}
            <p class="mt-5 text-body text-ink-muted">
              {$t("The other budgets are unlimited.")}
            </p>
          {/if}
        {/if}
      </Card>

      <Card
        title={$t("Permissions and limits")}
        span={{ base: 12, lg: 4, xxl: 4 }}
        testid="limits-card"
      >
        <div class="flex flex-col gap-3">
          <FactGrid
            layout="rows"
            items={facts.rows.map((row) => ({
              label: row.label,
              value: row.value,
            }))}
          />
          {#if facts.sentence}
            <p class="text-body text-ink-muted" data-testid="limits-default">
              {facts.sentence}
            </p>
          {/if}
        </div>
      </Card>

      <Card
        title={$t("Content recording")}
        span={{ base: 12, lg: 4, xxl: 6 }}
        testid="recording-card"
      >
        <FactGrid items={recordingFacts} layout="rows" />
      </Card>

      <Card
        title={$t("Memory")}
        actions={memorySettings}
        span={{ base: 12, lg: 4, xxl: 6 }}
        testid="memory-card"
      >
        <FactGrid items={memoryFacts} layout="rows" />
      </Card>
    </CardGrid>
  {/if}
</Page>
