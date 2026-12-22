<script lang="ts">
  import { memoryTraceLabels } from '$lib/memory-labels.js';
  import {
    Callout,
    findNeighbors,
    MemoryTrace,
    Page,
    parseFromTarget,
    RequestDetailView,
    retryBlockedReason,
    type DetailController,
    type FactItem,
  } from '@helm/ui';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { buildEntityLinks } from '$lib/request-detail-links.js';
  import { adminDetailDeps } from '$lib/request-detail-deps.js';
  import { neighborRequestArgs } from '$lib/request-neighbors.js';
  import { safeBackTo } from '$lib/nav.js';
  import {
    getRequestPayloadPart,
    listRequests,
    rebuildSessionTranscript,
    type RequestDetail,
    type RequestPayloadView,
  } from '$lib/api/requests.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { formatNumber } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import RetryDialog from '$lib/components/RetryDialog.svelte';

  // Request detail (docs/07 detail). The page itself is the shared `RequestDetailView`; this
  // route loads the record and adds what only the admin has: links to the key, the upstream
  // account, the lane, the routing rule and the session, the real account names (or privacy
  // aliases), and Retry with an editable body.
  let {
    data,
  }: {
    data: {
      detail: RequestDetail | null;
      payload: RequestPayloadView;
      requestId: string;
      backTo?: string;
      loadError?: string;
    };
  } = $props();

  // The way back is the header breadcrumb (see lib/shell.ts): the shell reads the
  // loader's `backTo` (the validated ?from=) from the page data.

  let showRetry = $state(false);

  const chainLinks = {
    lane: (lane: string) => `${base}/lanes?lane=${encodeURIComponent(lane)}`,
    policy: (id: string) => `${base}/policies?rule=${encodeURIComponent(id)}`,
  };
  const deps = $derived(adminDetailDeps($accountPrivacy, $t, chainLinks));

  // ── Where did this go? (entity links) ───────────────────────────────────────
  // The key links by the recorded key id; no recorded id → the key stays plain text.
  // Then the plain facts that are the admin's own (the key prefix, the accounts tried).
  const facts = $derived.by((): FactItem[] => {
    const d = data.detail;
    if (!d) return [];
    const links = buildEntityLinks({
      base,
      privacy: $accountPrivacy,
      labels: {
        key: $t('Key'),
        account: $t('Upstream account'),
        apiKey: $t('Upstream API key'),
        lane: $t('Lane'),
        rule: $t('Routing rule'),
        session: $t('Session'),
      },
      keyId: d.key_id,
      keyName: d.key_name,
      keyPrefix: d.key_prefix,
      account: d.serving_account,
      lane: d.lane,
      laneLabel: $t(enumLabel('lane', d.lane)),
      matchedPolicy: d.matched_policy,
      session: d.session,
    }).map((link) => ({
      label: link.label,
      value: link.text,
      href: link.href,
      title: link.title,
      valueTestid: link.testid,
      // A session id is shown head…tail with the whole id in the tooltip and on copy.
      ...(link.testid === 'link-session' ? { shorten: true, mono: true, copy: true } : {}),
    }));
    const trail =
      !d.serving_account && d.account_trail.length > 0
        ? [
            {
              label: $t('Upstream account'),
              value: d.account_trail
                .map((id) => displayAccount($accountPrivacy, d.served_provider ?? '', id))
                .join(' → '),
              mono: true,
            },
          ]
        : [];
    return [
      ...links,
      ...(d.key_name && d.key_prefix
        ? [{ label: $t('Key prefix'), value: d.key_prefix, mono: true }]
        : []),
      ...trail,
    ];
  });

  // ── Previous / next request (only when opened from a list) ─────────────────
  // `?from=` is the list the user came from; the arrows walk that list in its own order.
  const fromList = $derived(safeBackTo($page.url.searchParams.get('from'), '') || null);
  const neighborsLoader = $derived.by(() => {
    const from = fromList;
    const target = parseFromTarget(from, { base, keys: true });
    if (!from || !target) return null;
    const { query, startPage } = neighborRequestArgs(target, Date.now());
    return (requestId: string) =>
      findNeighbors(requestId, {
        startPage,
        maxPages: 5,
        fetchPage: (pageNo) => listRequests({ ...query, page: pageNo }),
      });
  });

  // Retry is available whenever the full request body was captured (any of the four
  // protocols — OpenAI chat `messages[]`, Anthropic `messages[]`, Responses `input`,
  // Gemini `contents[]`). The server recovers the original protocol and re-issues in
  // its NATIVE shape, returning a precise 400 if a body genuinely can't be replayed —
  // so the client doesn't enumerate shapes here (that would wrongly disable e.g. a
  // string-`input` Responses body). Session-derived semantic recovery is explicitly
  // excluded because only the original captured body is safe for exact Retry.
  const canRetry = (ctl: DetailController): boolean =>
    data.payload?.captured === true && data.payload.exact === true && ctl.has('request');
  async function openRetry(ctl: DetailController): Promise<void> {
    const body = await ctl.load('request');
    if (body && typeof body === 'object') showRetry = true;
  }
  // Why it is unavailable, in words next to the button.
  const retryWhy = $derived(retryBlockedReason(data.payload));
  const retryReason = $derived(
    retryWhy === 'recovered'
      ? $t("This request was rebuilt from the session, so it can't be retried exactly.")
      : $t("No full request was saved, so it can't be retried exactly."),
  );
</script>

{#snippet retryAction(ctl: DetailController)}
  <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
    {#if !canRetry(ctl)}
      <span
        id="retry-reason"
        data-testid="retry-reason"
        class="max-w-[18rem] text-caption text-ink-muted">{retryReason}</span
      >
    {/if}
    <button
      type="button"
      data-testid="retry-request"
      class="btn-primary"
      disabled={!canRetry(ctl) || ctl.loading('request')}
      aria-describedby={canRetry(ctl) ? undefined : 'retry-reason'}
      onclick={() => openRetry(ctl)}>{ctl.loading('request') ? $t('Loading') : $t('Retry')}</button
    >
  </div>
{/snippet}

{#if !data.detail}
  <Page title={$t('Request trail')} testid="request-detail">
    <Callout tone="danger" testid="detail-error">
      <p class="font-medium">{$t('Could not load this request.')}</p>
      <p>{data.loadError ?? $t('The trace may not exist or has expired.')}</p>
      {#snippet actions()}
        <button
          type="button"
          data-testid="detail-retry"
          class="btn-secondary"
          onclick={() => invalidateAll()}>{$t('Retry')}</button
        >
      {/snippet}
    </Callout>
  </Page>
{:else}
  {@const d = data.detail}
  <RequestDetailView
    detail={d}
    payload={data.payload}
    requestId={data.requestId}
    {deps}
    {facts}
    {base}
    {fromList}
    {neighborsLoader}
    navKey={$page}
    replaceSearch={(search) => replaceState(search, {})}
    loadPart={(part) => getRequestPayloadPart(data.requestId, part)}
    rebuildTranscript={() => rebuildSessionTranscript(data.requestId)}
    action={retryAction}
  >
    {#snippet dialogs(ctl)}
      {#if showRetry}
        {@const body = ctl.value('request')}
        {#if body && typeof body === 'object'}
          <RetryDialog
            requestId={d.request_id}
            initialRequest={body}
            onclose={() => (showRetry = false)}
          />
        {/if}
      {/if}
    {/snippet}
    {#snippet memoryTrace()}
      {#if d.memory}
        <MemoryTrace
          memory={d.memory}
          labels={memoryTraceLabels($t)}
          formatNumber={(value) => formatNumber(value, $locale)}
        />
      {/if}
    {/snippet}
  </RequestDetailView>
{/if}
