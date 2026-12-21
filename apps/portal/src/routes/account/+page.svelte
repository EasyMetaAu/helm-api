<script lang="ts">
  import { errorText } from "$lib/errors";
  import { FactGrid, Page, Section, StatStrip } from "@helm/ui";
  import { base } from "$app/paths";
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

  const spendStats = $derived.by(() => {
    if (!me || me.budget.spend_usd === null || spendPct === null) return [];
    return [
      {
        key: "used",
        label: $t("Used this cycle"),
        value: formatUsd(spent),
        testid: "budget-used",
      },
      {
        key: "remaining",
        label: $t("Remaining"),
        value: formatUsd(Math.max(0, me.budget.spend_usd - spent)),
        testid: "budget-remaining",
      },
      ...(cycle
        ? [
            {
              key: "reset",
              label: $t("Next reset"),
              value: formatTimestamp(cycle.resets_at, $locale),
              testid: "budget-reset",
            },
          ]
        : []),
    ];
  });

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

{#snippet budgetRow(label: string, text: string, pct: number | null)}
  <div class="flex flex-col gap-1.5">
    <div class="flex items-baseline justify-between gap-4 text-body">
      <span class="text-ink-muted">{label}</span>
      <span class="tabular-nums text-ink">{text}</span>
    </div>
    {#if pct !== null}
      <div
        class="progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        aria-label={label}
      >
        <div class="progress-bar bg-ink-faint" style:width={`${pct}%`}></div>
      </div>
    {/if}
  </div>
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
>
  {#if me && facts}
    <Section title={$t("Key")} testid="key-card">
      {#snippet actions()}
        <a class="link-inline text-body" href={`${base}/connect`}
          >{$t("How to use this key")}</a
        >
      {/snippet}
      <FactGrid items={keyFacts} />
    </Section>

    <Section title={$t("Your budget")} testid="budget-card">
      {#snippet actions()}
        <a class="link-inline text-body" href={`${base}/`}>{$t("View usage")}</a
        >
      {/snippet}
      {#if unlimited}
        <p class="text-body text-ink-muted" data-testid="budget-unlimited">
          {$t("Your key has no spend, token or request limit.")}
        </p>
      {:else}
        {#if spendStats.length > 0}
          <StatStrip items={spendStats} />
        {/if}
        {#if me.budget.spend_usd !== null}
          {@render budgetRow(
            $t("Spend limit"),
            `${formatUsd(spent)} ${$t("of")} ${formatUsd(me.budget.spend_usd)}`,
            spendPct,
          )}
        {/if}
        {#if me.budget.tokens !== null}
          {@render budgetRow(
            $t("Token budget"),
            `${formatTokens(tokensUsed)} ${$t("of")} ${formatTokens(me.budget.tokens)}`,
            tokensPct,
          )}
        {/if}
        {#if me.budget.requests !== null}
          {@render budgetRow(
            $t("Requests"),
            `${formatTokens(requestsUsed)} ${$t("of")} ${formatTokens(me.budget.requests)}`,
            requestsPct,
          )}
        {/if}
        {#if someUnlimited}
          <p class="text-body text-ink-muted">
            {$t("The other budgets are unlimited.")}
          </p>
        {/if}
        {#if me.budget.window_seconds && me.budget.weekly_anchor == null}
          <p class="text-caption text-ink-muted">
            {$t("Resets every {hours}h. Over budget: {behavior}.", {
              hours: Math.round(me.budget.window_seconds / 3600),
              behavior: $t(enumLabel("overBudget", me.budget.behavior)),
            })}
          </p>
        {/if}
      {/if}
    </Section>

    <Section title={$t("Permissions and limits")} testid="limits-card">
      <FactGrid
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
    </Section>

    <Section title={$t("Content recording")} testid="recording-card">
      <FactGrid items={recordingFacts} />
    </Section>

    <Section title={$t("Memory")} testid="memory-card">
      {#snippet actions()}
        <a class="link-inline text-body" href={`${base}/memory?settings=1`}
          >{$t("Memory settings")}</a
        >
      {/snippet}
      <FactGrid items={memoryFacts} />
    </Section>
  {/if}
</Page>
