<script lang="ts">
  import { RouteTrail, type TrailDeps } from '@helm/ui';
  import {
    accountPseudonym,
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import type { RequestDetail, ServingAccountView } from '$lib/api/request-trail.js';
  import { formatDurationMs } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // The recorded route of one request, in order: classifier output -> eval -> matched
  // policy -> lane candidates -> provider attempts (with the account choice under the
  // attempt that served). CLAUDE.md Principle 5: the classification stage and the execution
  // fallback are separate steps and never conflated. Read-only: nothing is recomputed.
  // The layout is the shared `RouteTrail`; this wrapper only supplies the Portal's wording
  // and its account pseudonyms.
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
</script>

<RouteTrail {detail} {deps} />
