<script lang="ts">
  import { errorText } from "$lib/errors";
  import { PageHeader } from "@helm/ui";
  import { base } from "$app/paths";
  import { CLIENT_LABELS } from "@helm/shared";
  import { locale, t } from "$lib/i18n";
  import {
    formatUsd,
    formatTokens,
    formatNumber,
    formatTimestamp,
  } from "$lib/format";
  import { accountHighlights } from "$lib/account-highlights";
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

  const rpm = $derived(me?.rate_limit.rpm);
  const notable = $derived(me ? accountHighlights(me) : null);
  const contentMode = $derived(me?.request_content?.mode);
  const retentionDays = $derived(me?.request_content?.retention_days);

  // Progress-bar percent against a cap; null cap → no bar (unlimited).
  function usedPct(used: number, cap: number | null): number | null {
    return cap !== null && cap > 0 ? Math.min(100, (used / cap) * 100) : null;
  }
  const spendPct = $derived(usedPct(spent, me?.budget.spend_usd ?? null));
  const tokensPct = $derived(usedPct(tokensUsed, me?.budget.tokens ?? null));
  const requestsPct = $derived(
    usedPct(requestsUsed, me?.budget.requests ?? null),
  );
</script>

<div class="@container w-full">
  <PageHeader
    class="mb-4"
    title={$t("My key")}
    description={$t(
      "Your key and its limits. These are read-only — contact your administrator to change them.",
    )}
  />

  {#if loading}
    <p class="section-desc">{$t("Loading…")}</p>
  {:else if loadError}
    <p class="alert-error">{loadError}</p>
  {:else if me && notable}
    <!-- Who the key is and what it may do on the left; what is left to spend and the
         memory on the right. Container queries, so the sidebar-free page and a wide
         monitor both fill their width. -->
    <div
      class="grid grid-cols-1 items-start gap-4 @min-[64rem]:grid-cols-12"
      data-testid="account-layout"
    >
      <div class="flex flex-col gap-4 @min-[64rem]:col-span-7">
        <section class="card" data-testid="key-card">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <h2 class="section-header">{$t("Key")}</h2>
              <p class="mt-1 font-mono text-lg text-ink-strong">
                {me.key_prefix}…
              </p>
              <p class="mt-1 text-sm text-ink-muted">
                {$t(enumLabel("role", me.role))}
              </p>
            </div>
            <a
              class="text-sm text-link underline underline-offset-2"
              href={`${base}/connect`}>{$t("How to use this key")}</a
            >
          </div>

          <div
            class="mt-4 grid grid-cols-1 gap-x-8 gap-y-5 @min-[40rem]:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]"
          >
            <div>
              <h3
                class="mb-2 text-caption font-medium uppercase tracking-wide text-ink-muted"
              >
                {$t("Access")}
              </h3>
              <dl
                class="grid grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
              >
                <dt class="text-ink-muted">{$t("Allowed clients")}</dt>
                <dd
                  class={notable.clients
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {me.client_policy == null
                    ? $t("all")
                    : me.client_policy.allowed_clients.length === 0
                      ? $t("No clients allowed. Contact your administrator.")
                      : me.client_policy.allowed_clients
                          .map((id) => CLIENT_LABELS[id])
                          .join(", ")}
                </dd>
                <dt class="text-ink-muted">{$t("Available lanes")}</dt>
                <dd
                  class={notable.lanes
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {me.allowed_lanes?.join(", ") ?? $t("all")}
                </dd>
                <dt class="text-ink-muted">{$t("Choose any model")}</dt>
                <dd
                  class={notable.customModel
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {me.allow_custom_model === undefined
                    ? $t("Not set")
                    : me.allow_custom_model
                      ? $t("Yes")
                      : $t("No")}
                </dd>
                <dt class="text-ink-muted">{$t("Fast mode allowed")}</dt>
                <dd
                  class={notable.fastMode
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {me.allow_fast_mode === undefined
                    ? $t("Not set")
                    : me.allow_fast_mode
                      ? $t("Yes")
                      : $t("No")}
                </dd>
              </dl>
            </div>

            <div>
              <h3
                class="mb-2 text-caption font-medium uppercase tracking-wide text-ink-muted"
              >
                {$t("Limits")}
              </h3>
              <dl
                class="grid grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
              >
                <dt class="text-ink-muted">{$t("Rate limit")}</dt>
                <dd
                  class={notable.rateLimit
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {rpm === null || rpm === undefined
                    ? $t("unlimited")
                    : `${rpm} RPM`}
                </dd>
                <dt class="text-ink-muted">{$t("Concurrency limit")}</dt>
                <dd
                  class={notable.concurrency
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {me.concurrency_limit === null
                    ? $t("No limit")
                    : me.concurrency_limit === undefined
                      ? $t("Not set")
                      : formatNumber(me.concurrency_limit, $locale)}
                </dd>
              </dl>
            </div>

            <div>
              <h3
                class="mb-2 text-caption font-medium uppercase tracking-wide text-ink-muted"
              >
                {$t("Content recording")}
              </h3>
              <dl
                class="grid grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
              >
                <dt class="text-ink-muted">
                  {$t("Request content recording")}
                </dt>
                <dd
                  class={notable.recording
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {#if contentMode === "none"}
                    {$t("Off")}
                  {:else if contentMode === "session"}
                    {$t("Session transcripts")}
                  {:else if contentMode === "payload"}
                    {$t("Full requests and responses")}
                  {:else}
                    {$t("Not set")}
                  {/if}
                </dd>
                <dt class="text-ink-muted">{$t("Recording retention")}</dt>
                <dd
                  class={notable.retention
                    ? "font-medium text-ink-strong"
                    : "text-ink-body"}
                >
                  {retentionDays == null
                    ? $t("Not set")
                    : $t("Kept {days} days", { days: retentionDays })}
                </dd>
              </dl>
            </div>
          </div>
        </section>
      </div>

      <div class="flex flex-col gap-4 @min-[64rem]:col-span-5">
        <section class="card" data-testid="budget-card">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 class="section-header">{$t("Your budget")}</h2>
            <a
              class="text-sm text-link underline underline-offset-2"
              href={`${base}/`}>{$t("View usage")}</a
            >
          </div>
          <div class="flex flex-col gap-4">
            <div>
              <div class="flex items-center justify-between text-sm">
                <span class="text-ink-muted">{$t("Spend limit")}</span>
                <span class="tabular-nums">
                  {me.budget.spend_usd === null
                    ? $t("unlimited")
                    : `${formatUsd(spent)} ${$t("of")} ${formatUsd(me.budget.spend_usd)}`}
                </span>
              </div>
              {#if spendPct !== null}
                <div
                  class="progress-track mt-1.5"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(spendPct)}
                  aria-label={$t("Spend limit")}
                >
                  <div class="progress-bar" style:width={`${spendPct}%`}></div>
                </div>
                <dl class="mt-3 grid grid-cols-3 gap-3">
                  <div>
                    <dt class="text-caption text-ink-muted">
                      {$t("Used this cycle")}
                    </dt>
                    <dd
                      class="tabular-nums text-ink-strong"
                      data-testid="budget-used"
                    >
                      {formatUsd(spent)}
                    </dd>
                  </div>
                  <div>
                    <dt class="text-caption text-ink-muted">
                      {$t("Remaining")}
                    </dt>
                    <dd
                      class="tabular-nums text-ink-strong"
                      data-testid="budget-remaining"
                    >
                      {formatUsd(
                        Math.max(0, (me.budget.spend_usd ?? 0) - spent),
                      )}
                    </dd>
                  </div>
                  {#if cycle}
                    <div>
                      <dt class="text-caption text-ink-muted">
                        {$t("Next reset")}
                      </dt>
                      <dd class="text-ink-strong" data-testid="budget-reset">
                        {formatTimestamp(cycle.resets_at, $locale)}
                      </dd>
                    </div>
                  {/if}
                </dl>
              {/if}
            </div>
            <div>
              <div class="flex items-center justify-between text-sm">
                <span class="text-ink-muted">{$t("Token budget")}</span>
                <span class="tabular-nums">
                  {me.budget.tokens === null
                    ? $t("unlimited")
                    : `${formatTokens(tokensUsed)} ${$t("of")} ${formatTokens(me.budget.tokens)}`}
                </span>
              </div>
              {#if tokensPct !== null}
                <div class="progress-track mt-1.5">
                  <div class="progress-bar" style:width={`${tokensPct}%`}></div>
                </div>
              {/if}
            </div>
            {#if me.budget.requests !== null}
              <div>
                <div class="flex items-center justify-between text-sm">
                  <span class="text-ink-muted">{$t("Requests")}</span>
                  <span class="tabular-nums"
                    >{formatTokens(requestsUsed)}
                    {$t("of")}
                    {formatTokens(me.budget.requests)}</span
                  >
                </div>
                {#if requestsPct !== null}
                  <div class="progress-track mt-1.5">
                    <div
                      class="progress-bar"
                      style:width={`${requestsPct}%`}
                    ></div>
                  </div>
                {/if}
              </div>
            {/if}
            {#if me.budget.window_seconds && me.budget.weekly_anchor == null}
              <p class="field-help">
                {$t("Resets every {hours}h. Over budget: {behavior}.", {
                  hours: Math.round(me.budget.window_seconds / 3600),
                  behavior: $t(enumLabel("overBudget", me.budget.behavior)),
                })}
              </p>
            {/if}
          </div>
        </section>

        <section class="card" data-testid="memory-card">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 class="section-header">{$t("Memory")}</h2>
            <a
              class="text-sm text-link underline underline-offset-2"
              href={`${base}/memory?settings=1`}>{$t("Memory settings")}</a
            >
          </div>
          <dl
            class="grid grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
          >
            <dt class="text-ink-muted">{$t("Memory mode")}</dt>
            <dd class="text-ink-body">
              {$t(enumLabel("memoryMode", me.memory.mode))}
            </dd>
            <dt class="text-ink-muted">{$t("Project")}</dt>
            <dd class="truncate text-ink-body">
              {me.memory.project_name ?? $t("Private to this key")}
            </dd>
            <dt class="text-ink-muted">{$t("Thread source")}</dt>
            <dd class="text-ink-body">
              {me.memory.thread_source === "auto"
                ? $t("Auto (derive from client signals)")
                : $t("Header only (x-thread-id)")}
            </dd>
          </dl>
        </section>
      </div>
    </div>
  {/if}
</div>
