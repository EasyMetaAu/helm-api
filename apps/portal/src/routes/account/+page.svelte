<script lang="ts">
  import { errorText } from "$lib/errors";
  import { PageHeader } from "@helm/ui";
  import { CLIENT_LABELS } from "@helm/shared";
  import { locale, t } from "$lib/i18n";
  import { formatUsd, formatTokens, formatNumber } from "$lib/format";
  import { enumLabel } from "$lib/format/enum-labels";
  import { getMe, getUsage, type Me } from "$lib/api/portal";

  let me = $state<Me | null>(null);
  // Spend/tokens consumed within the budget's own reset window (falls back to
  // all-time when there's no window, i.e. a cap that never resets).
  let spent = $state(0);
  let tokensUsed = $state(0);
  let requestsUsed = $state(0);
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
        spent = stats.totals.cost_usd;
        tokensUsed = stats.totals.total_tokens;
        requestsUsed = stats.totals.requests;
      } catch (e) {
        loadError = errorText(e, "load failed");
      } finally {
        loading = false;
      }
    })();
  });

  const rpm = $derived(me?.rate_limit.rpm);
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

<div>
  <PageHeader
    class="mb-2"
    title={$t("My key")}
    description={$t(
      "Your key and its limits. These are read-only — contact your administrator to change them.",
    )}
  />

  {#if loading}
    <p class="section-desc">{$t("Loading…")}</p>
  {:else if loadError}
    <p class="alert-error">{loadError}</p>
  {:else if me}
    <div
      class="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3"
    >
      <div class="card">
        <h2 class="section-header mb-3">{$t("Key")}</h2>
        <dl
          class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
        >
          <dt class="text-ink-muted">{$t("Key")}</dt>
          <dd class="text-right font-mono">{me.key_prefix}…</dd>
          <dt class="text-ink-muted">{$t("Role")}</dt>
          <dd class="text-right">{$t(enumLabel("role", me.role))}</dd>
          <dt class="text-ink-muted">{$t("Allowed clients")}</dt>
          <dd class="text-right">
            {me.client_policy == null
              ? $t("all")
              : me.client_policy.allowed_clients.length === 0
                ? $t("No clients allowed. Contact your administrator.")
                : me.client_policy.allowed_clients
                    .map((id) => CLIENT_LABELS[id])
                    .join(", ")}
          </dd>
          <dt class="text-ink-muted">{$t("Available lanes")}</dt>
          <dd class="text-right">
            {me.allowed_lanes?.join(", ") ?? $t("all")}
          </dd>
          <dt class="text-ink-muted">{$t("Rate limit")}</dt>
          <dd class="text-right">
            {rpm === null || rpm === undefined ? $t("unlimited") : `${rpm} RPM`}
          </dd>
          <dt class="text-ink-muted">{$t("Concurrency limit")}</dt>
          <dd class="text-right">
            {me.concurrency_limit === null
              ? $t("No limit")
              : (me.concurrency_limit === undefined
                ? $t("Not set")
                : formatNumber(me.concurrency_limit, $locale))}
          </dd>
          <dt class="text-ink-muted">{$t("Choose any model")}</dt>
          <dd class="text-right">
            {me.allow_custom_model === undefined
              ? $t("Not set")
              : me.allow_custom_model
                ? $t("Yes")
                : $t("No")}
          </dd>
          <dt class="text-ink-muted">{$t("Fast mode allowed")}</dt>
          <dd class="text-right">
            {me.allow_fast_mode === undefined
              ? $t("Not set")
              : me.allow_fast_mode
                ? $t("Yes")
                : $t("No")}
          </dd>
          <dt class="text-ink-muted">{$t("Request content recording")}</dt>
          <dd class="text-right">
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
          <dd class="text-right">
            {retentionDays == null
              ? $t("Not set")
              : $t("Kept {days} days", { days: retentionDays })}
          </dd>
        </dl>
      </div>

      <div class="card">
        <h2 class="section-header mb-3">{$t("Your budget")}</h2>
        <div class="flex flex-col gap-4">
          <div>
            <div class="flex items-center justify-between text-sm">
              <span class="text-ink-muted">{$t("Spend limit")}</span>
              <span>
                {me.budget.spend_usd === null
                  ? $t("unlimited")
                  : `${formatUsd(spent)} ${$t("of")} ${formatUsd(me.budget.spend_usd)}`}
              </span>
            </div>
            {#if spendPct !== null}
              <div class="progress-track mt-1.5">
                <div class="progress-bar" style:width={`${spendPct}%`}></div>
              </div>
            {/if}
          </div>
          <div>
            <div class="flex items-center justify-between text-sm">
              <span class="text-ink-muted">{$t("Token budget")}</span>
              <span>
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
                <span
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
          {#if me.budget.window_seconds}
            <p class="field-help">
              {$t("Resets every {hours}h. Over budget: {behavior}.", {
                hours: Math.round(me.budget.window_seconds / 3600),
                behavior: $t(enumLabel("overBudget", me.budget.behavior)),
              })}
            </p>
          {/if}
        </div>
      </div>

      <div class="card">
        <h2 class="section-header mb-3">{$t("Memory")}</h2>
        <dl
          class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm"
        >
          <dt class="text-ink-muted">{$t("Memory mode")}</dt>
          <dd class="text-right">
            {$t(enumLabel("memoryMode", me.memory.mode))}
          </dd>
          <dt class="text-ink-muted">{$t("Project")}</dt>
          <dd class="truncate text-right">
            {me.memory.project_name ?? $t("Private to this key")}
          </dd>
          <dt class="text-ink-muted">{$t("Thread source")}</dt>
          <dd class="text-right">
            {me.memory.thread_source === "auto"
              ? $t("Auto (derive from client signals)")
              : $t("Header only (x-thread-id)")}
          </dd>
        </dl>
      </div>
    </div>
  {/if}
</div>
