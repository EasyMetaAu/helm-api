<script lang="ts">
  import { protocolLabel, RoutingStage, type TrailDeps } from '@helm/ui';
  import {
    accountPseudonym,
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { clientKindLabel } from '$lib/format/client-kind.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import type { RequestDetail, ServingAccountView } from '$lib/api/request-trail.js';
  import { formatDurationMs, formatTokens, formatUsd } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // The recorded route of one request as the routing stage: the request on the left, the
  // candidates in fallback order in the middle (classification strip above them), the result on
  // the right, and the whole step-by-step trace folded below (classifier output -> eval ->
  // matched policy -> lane candidates -> provider attempts, with the account choice under the
  // attempt that served). CLAUDE.md Principle 5: the classification stage and the execution
  // fallback are separate zones and never conflated. Read-only: nothing is recomputed.
  // The layout is the shared `RoutingStage`; this wrapper only supplies the Portal's wording,
  // number formats and its account pseudonyms.
  let {
    detail,
    links,
  }: {
    detail: RequestDetail;
    links?: {
      lane?: (lane: string) => string | undefined;
      policy?: (id: string) => string | undefined;
    };
  } = $props();

  const pseudonym = (id: string): string => $t('Account {id}', { id });

  const deps = $derived<TrailDeps>({
    t: $t,
    accountLabel: (account) => servingAccountLabel(account as ServingAccountView, pseudonym),
    accountTitle: (account) => account.account,
    candidateAccountLabel: (_providerId, account) => accountPseudonym(account, pseudonym),
    candidateAccountTitle: (_providerId, account) => account,
    codeLabel: attemptCodeLabel,
    enumLabel: (group, value) => enumLabel(group, value),
    isRestriction: (error) =>
      isCodexCreditPromoRestriction(error as Parameters<typeof isCodexCreditPromoRestriction>[0]),
    duration: formatDurationMs,
    links,
  });

  const protocol = $derived(protocolLabel(detail.protocol));
  const request = $derived({
    // The client the gateway recognised (`client_kind`); when it is not known the key's name
    // stands in, as before.
    client: clientKindLabel(detail.client_kind, $t),
    key: detail.key_name ?? detail.key_prefix,
    protocol: protocol ? $t(protocol) : null,
    model: detail.requested_model,
  });
  const result = $derived({
    model: detail.final_model,
    provider: detail.served_provider,
    account: detail.serving_account ? servingAccountLabel(detail.serving_account, pseudonym) : null,
    tokens: formatTokens(detail.usage.total),
    cost:
      detail.cost_breakdown.total_usd === null
        ? '—'
        : `${detail.usage.measurement === 'estimated_partial' ? '≈' : ''}${formatUsd(detail.cost_breakdown.total_usd)}`,
  });
</script>

<RoutingStage {detail} {deps} {request} {result} />
