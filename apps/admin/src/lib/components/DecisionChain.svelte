<script lang="ts">
  import { protocolLabel, RoutingStage, type TrailDeps } from '@helm/ui';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import {
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { clientKindLabel } from '$lib/format/client-kind.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import type { RequestDetail, ServingAccountView } from '$lib/api/requests.js';
  import { formatDurationMs, formatTokens, formatUsd } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // The recorded route of one request as the routing stage: the request on the left, the
  // candidates in fallback order in the middle (classification strip above them), the result on
  // the right, and the whole step-by-step trace folded below (classifier output -> eval ->
  // matched policy -> lane candidates -> provider attempts, with the account choice under the
  // attempt that served). CLAUDE.md Principle 5: the classification stage and the execution
  // fallback are separate zones and never conflated. Read-only: nothing is recomputed.
  // The layout is the shared `RoutingStage`; this wrapper only supplies the admin's wording,
  // number formats and account naming (privacy aliases). `links` turns lane and policy names
  // into links.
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

  const deps = $derived<TrailDeps>({
    t: $t,
    accountLabel: (account) => servingAccountLabel(account as ServingAccountView, $accountPrivacy),
    accountTitle: (account) =>
      $accountPrivacy ? undefined : `${account.provider_id}/${account.account}`,
    candidateAccountLabel: (providerId, account) =>
      displayAccount($accountPrivacy, providerId, account),
    codeLabel: attemptCodeLabel,
    enumLabel: (group, value) => enumLabel(group, value),
    isRestriction: (error) =>
      isCodexCreditPromoRestriction(error as Parameters<typeof isCodexCreditPromoRestriction>[0]),
    duration: formatDurationMs,
    links,
  });

  const protocol = $derived(protocolLabel(detail.protocol));
  const request = $derived({
    // The recognised client app (`client_kind`); a row from before the backend kept it reads
    // `unknown`, and the key's name stands in.
    client: clientKindLabel(detail.client_kind) ? $t(clientKindLabel(detail.client_kind)!) : null,
    clientKind: detail.client_kind ?? null,
    key: detail.key_name ?? detail.key_prefix,
    protocol: protocol ? $t(protocol) : null,
    model: detail.requested_model,
  });
  const result = $derived({
    model: detail.final_model,
    provider: detail.served_provider,
    account: detail.serving_account
      ? servingAccountLabel(detail.serving_account, $accountPrivacy)
      : null,
    tokens: formatTokens(detail.usage.total),
    cost:
      detail.cost_breakdown.total_usd === null
        ? '—'
        : `${detail.usage.measurement === 'estimated_partial' ? '≈' : ''}${formatUsd(detail.cost_breakdown.total_usd)}`,
  });
</script>

<RoutingStage {detail} {deps} {request} {result} />
