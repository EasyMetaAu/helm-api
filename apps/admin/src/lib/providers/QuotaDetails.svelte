<script lang="ts">
  // Everything the quota column only hints at: exact reset times, credits, reset credits
  // and the monthly credit limit, in a dialog opened from the row's ⋯ menu so the row stays
  // light. It is the detail view of one cached quota snapshot (the same facts the
  // upstream-usage card shows for a remote Helm). The parent renders it while it is open.
  import { FactGrid, Modal } from '@helm/ui';
  import { formatTimestamp } from '$lib/format';
  import { locale, t } from '$lib/i18n';
  import type { OAuthQuotaSnapshot, OAuthQuotaWindow } from '$lib/api/oauth.js';
  import type { ComponentProps } from 'svelte';
  import { wholePercent } from './quota-bar';

  type FactItems = ComponentProps<typeof FactGrid>['items'];

  let {
    quota,
    labelOf,
    stale = false,
    label,
    account,
    onclose,
  }: {
    quota: OAuthQuotaSnapshot;
    labelOf: (window: OAuthQuotaWindow) => string;
    stale?: boolean;
    /** The dialog's title and accessible name; defaults to "Quota details" plus the account. */
    label?: string;
    /** The account the quota belongs to, as shown in the list (the alias in privacy mode). */
    account?: string;
    onclose: () => void;
  } = $props();

  const title = $derived(
    label ?? (account ? `${$t('Quota details')} · ${account}` : $t('Quota details')),
  );
  const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  // Times read as "12月23日 11:25", never with seconds.
  const timestamp = (ms: number | null | undefined) =>
    ms == null ? $t('Unknown') : formatTimestamp(ms, $locale, { seconds: false });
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
        // What is used, like the bar and the number beside it in the list.
        value: `${$t('{n}% used', { n: wholePercent(window.usedPercent) })} · ${$t('Resets at')}: ${timestamp(window.resetsAtMs)}`,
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
        { label: $t('Used'), value: percent(100 - spend.remainingPercent) },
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

{#snippet header()}
  <h2 class="section-header">{title}</h2>
{/snippet}

{#snippet footer()}
  <div class="flex justify-end">
    <button type="button" class="btn-secondary" data-testid="quota-details-close" onclick={onclose}
      >{$t('Close')}</button
    >
  </div>
{/snippet}

{#snippet spendValue()}
  {#if spend}
    {@const used = amount(spend.used)}
    {@const limit = amount(spend.limit)}
    <span title={used.full}>{used.text}</span> / <span title={limit.full}>{limit.text}</span>
  {/if}
{/snippet}

<Modal label={title} closeLabel={$t('Close')} {onclose} fit {header} {footer}>
  <FactGrid items={facts} layout="rows" />
  {#if resetDetails.length > 0}
    <ul class="mt-3 flex flex-col gap-1 text-caption tabular-nums text-ink-muted">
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
</Modal>
