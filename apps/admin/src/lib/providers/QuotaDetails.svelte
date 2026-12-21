<script lang="ts">
  // Everything the quota column only hints at: exact reset times, credits, reset credits
  // and the monthly credit limit, in a popover so the row stays one line. It is the
  // detail view of one cached quota snapshot (the same facts the upstream-usage section
  // shows for a remote Helm).
  import { FactGrid, Popover } from '@helm/ui';
  import { formatTimestamp } from '$lib/format';
  import { locale, t } from '$lib/i18n';
  import type { OAuthQuotaSnapshot, OAuthQuotaWindow } from '$lib/api/oauth.js';
  import type { ComponentProps } from 'svelte';

  type FactItems = ComponentProps<typeof FactGrid>['items'];

  let {
    quota,
    labelOf,
    stale = false,
    label,
  }: {
    quota: OAuthQuotaSnapshot;
    labelOf: (window: OAuthQuotaWindow) => string;
    stale?: boolean;
    /** The popover's accessible name; defaults to "Quota details". */
    label?: string;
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

  // Every quota fact as one label/value row. A fact with no value is left out by FactGrid.
  const facts = $derived.by(() => {
    const rows: FactItems = [
      {
        label: $t('Quota captured at'),
        value: stale
          ? `${timestamp(quota.capturedAt)} · ${$t('Stale quota snapshot')}`
          : timestamp(quota.capturedAt),
      },
    ];
    for (const window of quota.windows) {
      rows.push({
        label: labelOf(window),
        value: `${percent(window.usedPercent)} · ${$t('Resets at')}: ${timestamp(window.resetsAtMs)}`,
      });
    }
    if (limitedUntil) rows.push({ label: $t('Limited until'), value: timestamp(limitedUntil) });
    if (quota.rateLimitReachedType) {
      rows.push({ label: $t('Limit reached'), value: rateLimitLabel(quota.rateLimitReachedType) });
    }
    if (credits) {
      const balance = amount(credits.balance);
      rows.push({
        label: $t('Credits'),
        value: credits.unlimited ? $t('Unlimited') : balance.text,
        title: credits.unlimited ? undefined : balance.full,
      });
    }
    if (quota.resetCredits != null) {
      rows.push({ label: $t('Reset credits'), value: String(quota.resetCredits) });
    }
    if (spend) {
      rows.push(
        // Used and limit are two values, each with its exact amount in a tooltip.
        { label: $t('Monthly credit limit'), content: spendValue },
        { label: $t('Remaining'), value: percent(spend.remainingPercent) },
        { label: $t('Resets at'), value: timestamp(spend.resetsAtMs) },
      );
    }
    // FactGrid keys its rows by label: two windows with the same name stay two rows.
    const seen = new Map<string, number>();
    return rows.map((row) => {
      const count = (seen.get(row.label) ?? 0) + 1;
      seen.set(row.label, count);
      return count === 1 ? row : { ...row, label: `${row.label} (${count})` };
    });
  });
</script>

{#snippet spendValue()}
  {#if spend}
    {@const used = amount(spend.used)}
    {@const limit = amount(spend.limit)}
    <span title={used.full}>{used.text}</span> / <span title={limit.full}>{limit.text}</span>
  {/if}
{/snippet}

<Popover bind:open label={label ?? $t('Quota details')} class="max-h-96 w-80 p-3">
  {#snippet trigger(props)}
    <button type="button" class="btn-secondary px-2.5" data-testid="quota-details" {...props}
      >{$t('Details')}</button
    >
  {/snippet}
  <FactGrid items={facts} layout="rows" />
  {#if resetDetails.length > 0}
    <ul class="mt-2 flex flex-col gap-1 text-caption tabular-nums text-ink-muted">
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
