<script lang="ts">
  import { attemptCodeLabel } from '../lib/attempt-codes.js';
  import { t } from '../lib/env.js';
  import { formatDurationMs, formatTokens, formatUsd } from '../lib/format.js';
  import { isCodexCreditPromoRestriction } from '../lib/serving-account.js';
  import RoutingStage from './RoutingStage.svelte';
  import type { TrailDeps } from './route-trail.js';
  import { protocolLabel } from './stage.js';
  import type { DetailDeps, RouteDetailView } from './view-types.js';

  // The recorded route of one request as the routing stage: the request on the left, the
  // candidates in fallback order in the middle (classification strip above them), the result on
  // the right, and the whole step-by-step trace folded below (classifier output -> eval ->
  // matched policy -> lane candidates -> provider attempts, with the account choice under the
  // attempt that served). CLAUDE.md Principle 5: the classification stage and the execution
  // fallback are separate zones and never conflated. Read-only: nothing is recomputed.
  // The layout is `RoutingStage`; this wrapper words it. What differs between the apps comes in
  // through `deps`: how an upstream account is named (the admin's real name or privacy alias,
  // the portal's pseudonym), the wording of a recorded value, the client's name and the links.
  let { detail, deps: app }: { detail: RouteDetailView; deps: DetailDeps } = $props();

  const deps = $derived<TrailDeps>({
    t: $t,
    accountLabel: (account) => app.naming.label(account),
    accountTitle: (account) => app.naming.title?.(account),
    candidateAccountLabel: (providerId, account) => app.naming.candidate(providerId, account),
    candidateAccountTitle: (providerId, account) => app.naming.candidateTitle?.(providerId, account),
    codeLabel: attemptCodeLabel,
    enumLabel: (group, value) => app.enumLabel(group, value),
    isRestriction: isCodexCreditPromoRestriction,
    duration: formatDurationMs,
    links: app.links,
  });

  const protocol = $derived(protocolLabel(detail.protocol));
  const request = $derived({
    // The recognised client app (`client_kind`); a row from before the backend kept it reads
    // `unknown`, and the key's name stands in.
    client: app.clientLabel(detail.client_kind),
    clientKind: detail.client_kind ?? null,
    key: detail.key_name ?? detail.key_prefix,
    protocol: protocol ? $t(protocol) : null,
    model: detail.requested_model,
  });
  const result = $derived({
    model: detail.final_model,
    provider: detail.served_provider,
    account: detail.serving_account ? app.naming.label(detail.serving_account) : null,
    tokens: formatTokens(detail.usage.total),
    cost:
      detail.cost_breakdown.total_usd === null
        ? '—'
        : `${detail.usage.measurement === 'estimated_partial' ? '≈' : ''}${formatUsd(detail.cost_breakdown.total_usd)}`,
  });
</script>

<RoutingStage {detail} {deps} {request} {result} />
