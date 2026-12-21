<script lang="ts">
  // Everything the quota column only hints at: exact reset times, credits, reset credits
  // and the monthly credit limit, in a popover so the row stays one line. It is the
  // detail view of one cached quota snapshot (the same facts the upstream-usage section
  // shows for a remote Helm).
  import { Popover } from '@helm/ui';
  import { formatTimestamp } from '$lib/format';
  import { locale, t } from '$lib/i18n';
  import type { OAuthQuotaSnapshot, OAuthQuotaWindow } from '$lib/api/oauth.js';

  let {
    quota,
    labelOf,
    stale = false,
  }: {
    quota: OAuthQuotaSnapshot;
    labelOf: (window: OAuthQuotaWindow) => string;
    stale?: boolean;
  } = $props();

  let open = $state(false);
  const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const timestamp = (ms: number | null | undefined) =>
    ms == null ? $t('Unknown') : formatTimestamp(ms, $locale);
  const percent = (pct: number) => (Number.isFinite(pct) ? `${numberFormat.format(pct)}%` : '—');

  function amount(value: string | number | null | undefined): { text: string; full?: string } {
    if (value == null) return { text: $t('Unknown') };
    const raw = String(value);
    const parsed = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(parsed)) return { text: raw };
    const text = numberFormat.format(parsed);
    return text === raw ? { text } : { text, full: raw };
  }

  function rateLimitLabel(type: string): string {
    switch (type) {
      case 'rate_limit_reached':
        return $t('Rate limit reached');
      case 'workspace_owner_credits_depleted':
      case 'workspace_member_credits_depleted':
        return $t('Workspace credits depleted');
      case 'workspace_owner_usage_limit_reached':
      case 'workspace_member_usage_limit_reached':
        return $t('Workspace usage limit reached');
      default:
        return type;
    }
  }

  function creditStatusLabel(status: string): string {
    switch (status) {
      case 'available':
        return $t('Available');
      case 'redeeming':
        return $t('Redeeming');
      case 'redeemed':
        return $t('Redeemed');
      case 'unknown':
        return $t('Unknown');
      default:
        return status;
    }
  }

  const credits = $derived(quota.credits);
  const spend = $derived(quota.individualLimit);
  const resetDetails = $derived(quota.resetCreditDetails ?? []);
  const limitedUntil = $derived(
    quota.usageLimitedUntilMs && quota.usageLimitedUntilMs > Date.now()
      ? quota.usageLimitedUntilMs
      : null,
  );
</script>

<Popover bind:open label={$t('Quota details')} class="max-h-96 w-80 p-3">
  {#snippet trigger(props)}
    <button type="button" class="btn-secondary px-2.5" data-testid="quota-details" {...props}
      >{$t('Details')}</button
    >
  {/snippet}
  <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs tabular-nums">
    <dt class="text-ink-muted">{$t('Quota captured at')}</dt>
    <dd class="text-ink-body">
      {timestamp(quota.capturedAt)}{#if stale}
        · {$t('Stale quota snapshot')}{/if}
    </dd>
    {#each quota.windows as window (`${window.limitId ?? ''}/${window.key}`)}
      <dt class="text-ink-muted">{labelOf(window)}</dt>
      <dd class="text-ink-body">
        {percent(window.usedPercent)} · {$t('Resets at')}: {timestamp(window.resetsAtMs)}
      </dd>
    {/each}
    {#if limitedUntil}
      <dt class="text-ink-muted">{$t('Limited until')}</dt>
      <dd class="text-ink-body">{timestamp(limitedUntil)}</dd>
    {/if}
    {#if quota.rateLimitReachedType}
      <dt class="text-ink-muted">{$t('Limit reached')}</dt>
      <dd class="text-ink-body">{rateLimitLabel(quota.rateLimitReachedType)}</dd>
    {/if}
    {#if credits}
      {@const balance = amount(credits.balance)}
      <dt class="text-ink-muted">{$t('Credits')}</dt>
      <dd class="text-ink-body" title={credits.unlimited ? undefined : balance.full}>
        {credits.unlimited ? $t('Unlimited') : balance.text}
      </dd>
    {/if}
    {#if quota.resetCredits != null}
      <dt class="text-ink-muted">{$t('Reset credits')}</dt>
      <dd class="text-ink-body">{quota.resetCredits}</dd>
    {/if}
    {#if spend}
      {@const used = amount(spend.used)}
      {@const limit = amount(spend.limit)}
      <dt class="text-ink-muted">{$t('Monthly credit limit')}</dt>
      <dd class="text-ink-body">
        <span title={used.full}>{used.text}</span> / <span title={limit.full}>{limit.text}</span>
      </dd>
      <dt class="text-ink-muted">{$t('Remaining')}</dt>
      <dd class="text-ink-body">{percent(spend.remainingPercent)}</dd>
      <dt class="text-ink-muted">{$t('Resets at')}</dt>
      <dd class="text-ink-body">{timestamp(spend.resetsAtMs)}</dd>
    {/if}
  </dl>
  {#if resetDetails.length > 0}
    <ul class="mt-2 flex flex-col gap-1 text-xs tabular-nums text-ink-muted">
      {#each resetDetails as credit (credit.id)}
        <li>
          {credit.title ??
            (credit.resetType === 'codexRateLimits' ? $t('Reset credits') : $t('Unknown'))} · {creditStatusLabel(
            credit.status,
          )} · {$t('Expires')}: {timestamp(credit.expiresAt)}
        </li>
      {/each}
    </ul>
  {/if}
</Popover>
