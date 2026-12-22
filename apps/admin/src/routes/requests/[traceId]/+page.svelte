<script lang="ts">
  import { memoryTraceLabels } from '$lib/memory-labels.js';
  import {
    MemoryTrace,
    buildConclusion,
    Callout,
    Card,
    CardGrid,
    routeNote,
    FactGrid,
    findNeighbors,
    neighborHref,
    Page,
    parseFromTarget,
    RequestHero,
    resolveDetailTab,
    retryBlockedReason,
    shortenIdentifier,
    tabSearch,
    Tabs,
    visibleTabs,
    type ContentTab,
    type Neighbors,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import {
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { buildEntityLinks } from '$lib/request-detail-links.js';
  import { neighborRequestArgs } from '$lib/request-neighbors.js';
  import { safeBackTo } from '$lib/nav.js';
  import {
    getRequestPayloadPart,
    listRequests,
    rebuildSessionTranscript,
    type RequestDetail,
    type RequestPayloadPartName,
    type RequestPayloadView,
  } from '$lib/api/requests.js';
  import { deepEqual } from '$lib/deep-equal.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import {
    formatBytes,
    formatDurationMs,
    formatNumber,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import Conversation from '$lib/components/Conversation.svelte';
  import CostBreakdown from '$lib/components/CostBreakdown.svelte';
  import DecisionChain from '$lib/components/DecisionChain.svelte';
  import RoutingSummary from '$lib/components/RoutingSummary.svelte';
  import TokenUsage from '$lib/components/TokenUsage.svelte';
  import ImagePreview from '$lib/components/ImagePreview.svelte';
  import { type CollectedImage, collectImages } from '$lib/components/imageData';
  import JsonViewer from '$lib/components/JsonViewer.svelte';
  import RetryDialog from '$lib/components/RetryDialog.svelte';
  import StreamViewer from '$lib/components/StreamViewer.svelte';
  import { isSseStream } from '$lib/sse';

  // Request detail (docs/07 detail). READ-ONLY consumer — renders the recorded trail
  // and recomputes nothing (Principle 1). When capture_payloads is on, the full request +
  // response bodies are shown; when off, a clear "not recorded" notice. The key
  // never appears in plaintext (it lives in the Authorization header, not the body).
  // Principle 5: classification vs execution fallback stay separate (DecisionChain).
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

  let copied = $state(false);
  let showRetry = $state(false);

  type PartStatus = 'idle' | 'loading' | 'loaded' | 'error';
  type PayloadValues = Partial<Record<RequestPayloadPartName, unknown>>;
  type PayloadStatuses = Record<RequestPayloadPartName, PartStatus>;

  function hasOwn(obj: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function pagePayload(): RequestPayloadView {
    return data.payload ?? { captured: false };
  }

  function initialPayloadValues(payload: RequestPayloadView): PayloadValues {
    return {
      ...(hasOwn(payload, 'request') ? { request: payload.request } : {}),
      ...(hasOwn(payload, 'response') ? { response: payload.response } : {}),
      ...(hasOwn(payload, 'upstream_request')
        ? { upstream_request: payload.upstream_request }
        : {}),
    };
  }

  function initialPayloadStatuses(payload: RequestPayloadView): PayloadStatuses {
    return {
      request: hasOwn(payload, 'request') ? 'loaded' : 'idle',
      response: hasOwn(payload, 'response') ? 'loaded' : 'idle',
      upstream_request: hasOwn(payload, 'upstream_request') ? 'loaded' : 'idle',
    };
  }

  let payloadValues = $state<PayloadValues>(initialPayloadValues(pagePayload()));
  let payloadStatus = $state<PayloadStatuses>(initialPayloadStatuses(pagePayload()));
  let payloadErrors = $state<Partial<Record<RequestPayloadPartName, string>>>({});

  // Client-side transcript rebuild for sessions the server refuses to reconstruct
  // (session_recovery_limited). Loaded only on click — a large transcript can be many
  // MB, so we stream raw revisions and rebuild in the browser. Only data retrieval is
  // different: the target request and response reuse the normal server-recovery lenses.
  let transcriptLoaded = $state(false);

  async function loadTranscript(): Promise<void> {
    if (payloadStatus.request === 'loading' || transcriptLoaded) return;
    payloadStatus.request = 'loading';
    payloadErrors.request = undefined;
    try {
      const rebuilt = await rebuildSessionTranscript(data.requestId);
      payloadValues.request = rebuilt.request;
      if (hasOwn(rebuilt, 'response')) {
        payloadValues.response = rebuilt.response;
        payloadStatus.response = 'loaded';
      }
      payloadStatus.request = 'loaded';
      transcriptLoaded = true;
      selectTab('conversation');
    } catch {
      payloadStatus.request = 'error';
      payloadErrors.request = $t('The session transcript could not be rebuilt.');
    }
  }

  function hasPayloadPart(part: RequestPayloadPartName): boolean {
    if (data.payload?.captured !== true) return false;
    if (data.payload.parts) return data.payload.parts[part];
    return hasOwn(data.payload, part);
  }

  async function loadPayloadPart(part: RequestPayloadPartName): Promise<unknown> {
    if (!hasPayloadPart(part)) return null;
    if (payloadStatus[part] === 'loaded') return payloadValues[part];
    if (payloadStatus[part] === 'loading') return payloadValues[part];
    payloadStatus[part] = 'loading';
    payloadErrors[part] = undefined;
    const res = await getRequestPayloadPart(data.requestId, part);
    if (res.captured !== true || res.part !== part) {
      payloadStatus[part] = 'error';
      payloadErrors[part] = $t('Payload was not available.');
      return null;
    }
    payloadValues[part] = res.value ?? null;
    payloadStatus[part] = 'loaded';
    return payloadValues[part];
  }

  async function loadConversation(): Promise<void> {
    await Promise.all([
      loadPayloadPart('request'),
      hasPayloadPart('response') ? loadPayloadPart('response') : Promise.resolve(null),
    ]);
  }

  async function loadUpstreamRequest(): Promise<void> {
    await Promise.all([
      loadPayloadPart('request'),
      hasPayloadPart('upstream_request')
        ? loadPayloadPart('upstream_request')
        : Promise.resolve(null),
    ]);
  }

  async function openRetry(): Promise<void> {
    const body = await loadPayloadPart('request');
    if (body && typeof body === 'object') showRetry = true;
  }

  async function copyTrace(): Promise<void> {
    try {
      // The route parameter is the unique internal request_id used for lookup.
      // The button is explicitly for the caller-facing trace_id shown beside it.
      await navigator.clipboard?.writeText(data.detail?.trace_id ?? data.requestId);
      copied = true;
    } catch {
      // clipboard unavailable — degrade silently, never surface secrets in errors
    }
  }

  // Retry is available whenever the full request body was captured (any of the four
  // protocols — OpenAI chat `messages[]`, Anthropic `messages[]`, Responses `input`,
  // Gemini `contents[]`). The server recovers the original protocol and re-issues in
  // its NATIVE shape, returning a precise 400 if a body genuinely can't be replayed —
  // so the client doesn't enumerate shapes here (that would wrongly disable e.g. a
  // string-`input` Responses body). Session-derived semantic recovery is explicitly
  // excluded because only the original captured body is safe for exact Retry.
  const replayBody = $derived(payloadValues.request);
  const canRetry = $derived(
    data.payload?.captured === true && data.payload.exact === true && hasPayloadPart('request'),
  );

  // The forwarded-upstream body is worth a SEPARATE panel only when it actually
  // differs from the inbound client body (memory injection / protocol translation /
  // model patch). When they are structurally identical — e.g. a no-memory request to
  // an OpenAI-shaped provider — a second panel is pure noise, so we collapse to one.
  const hasUpstream = $derived(
    data.payload?.captured === true && hasPayloadPart('upstream_request'),
  );
  const requestLoaded = $derived(payloadStatus.request === 'loaded');
  const responseLoaded = $derived(payloadStatus.response === 'loaded');
  const upstreamLoaded = $derived(payloadStatus.upstream_request === 'loaded');
  const upstreamDiffers = $derived(
    hasUpstream &&
      requestLoaded &&
      upstreamLoaded &&
      !deepEqual(payloadValues.request, payloadValues.upstream_request),
  );

  // Media overview: every image in this call surfaced up front, so an operator sees
  // the pictures SENT and GENERATED without expanding a JSON tree to a deep base64
  // leaf. `collectImages` walks the parsed body (handles OpenAI `image_url` data:
  // URLs, Anthropic `source.data`, Gemini `inlineData.data`); a streamed SSE response
  // is a raw string and yields nothing (still shown by StreamViewer below). De-duped
  // by URL so the upstream copy of an inbound image never doubles it. The JSON tree
  // and its in-tree "View image" button are untouched — this is the separate,
  // scan-at-a-glance overview the panels themselves no longer carry.
  function dedupeByUrl(imgs: CollectedImage[]): CollectedImage[] {
    const seen = new Set<string>();
    const out: CollectedImage[] = [];
    for (const img of imgs) {
      if (seen.has(img.url)) continue;
      seen.add(img.url);
      out.push(img);
    }
    return out;
  }
  const requestImages = $derived(
    data.payload?.captured === true && requestLoaded
      ? dedupeByUrl([
          ...collectImages(payloadValues.request),
          ...(upstreamDiffers ? collectImages(payloadValues.upstream_request) : []),
        ])
      : [],
  );
  const responseImages = $derived(
    data.payload?.captured === true && responseLoaded ? collectImages(payloadValues.response) : [],
  );
  const mediaGroups = $derived(
    [
      { label: $t('Request'), images: requestImages },
      { label: $t('Response'), images: responseImages },
    ].filter((g) => g.images.length > 0),
  );

  // ── Conclusion bar ──────────────────────────────────────────────────────────
  // One plain sentence + the numbers that matter. Built from the recorded trail only.
  const restrictedAttempt = $derived(
    data.detail?.provider_attempts.find((attempt) =>
      isCodexCreditPromoRestriction(attempt.error_detail ?? null),
    ),
  );
  const conclusion = $derived(
    data.detail
      ? buildConclusion(data.detail, {
          t: $t,
          errorLabel: (errorClass) => $t(attemptCodeLabel(errorClass)),
          restrictedAccount:
            data.detail.status === 'error' && restrictedAttempt
              ? data.detail.serving_account
                ? servingAccountLabel(data.detail.serving_account, $accountPrivacy)
                : '—'
              : null,
        })
      : null,
  );
  // The numbers of the hero band. Each appears once on the page: the details and the
  // cost sections below do not repeat them.
  const stats = $derived.by(() => {
    const d = data.detail;
    if (!d) return [];
    const total = d.cost_breakdown.total_usd;
    const cost =
      total === null
        ? '—'
        : `${d.usage.measurement === 'estimated_partial' ? '≈' : ''}${formatUsd(total)}`;
    const { input, output, cached } = d.usage;
    const cacheHit =
      cached !== null && input !== null && input > 0
        ? `${Math.round((cached / input) * 100)}%`
        : null;
    return [
      {
        key: 'duration',
        label: $t('Duration'),
        value: d.latency_ms === null ? '—' : formatDurationMs(d.latency_ms),
        testid: 'metric-duration',
      },
      {
        key: 'first-token',
        label: $t('First token'),
        value: d.ttfb_ms === null ? '—' : formatDurationMs(d.ttfb_ms),
        testid: 'metric-first-token',
      },
      { key: 'cost', label: $t('Cost'), value: cost, testid: 'metric-cost' },
      {
        key: 'input',
        label: $t('Input tokens'),
        value: formatTokens(input),
        testid: 'metric-input',
      },
      {
        key: 'output',
        label: $t('Output tokens'),
        value: formatTokens(output),
        testid: 'metric-output',
      },
      {
        key: 'effort',
        label: $t('Reasoning effort'),
        value: $t(enumLabel('effort', d.reasoning_effort)),
        testid: 'reasoning-effort',
      },
      ...(cacheHit
        ? [{ key: 'cache', label: $t('Cache hit'), value: cacheHit, testid: 'metric-cache-hit' }]
        : []),
    ];
  });

  // ── Where did this go? (entity links) ───────────────────────────────────────
  // The key links by the recorded key id; no recorded id → the key stays plain text.
  const entityLinks = $derived.by(() => {
    const d = data.detail;
    if (!d) return [];
    return buildEntityLinks({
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
    });
  });
  const chainLinks = {
    lane: (lane: string) => `${base}/lanes?lane=${encodeURIComponent(lane)}`,
    policy: (id: string) => `${base}/policies?rule=${encodeURIComponent(id)}`,
  };

  // ── Previous / next request (only when opened from a list) ─────────────────
  // `?from=` is the list the user came from; the arrows walk that list in its own order.
  const fromList = $derived(safeBackTo($page.url.searchParams.get('from'), '') || null);
  let neighbors = $state<Neighbors | null>(null);
  $effect(() => {
    const from = fromList;
    const requestId = data.requestId;
    neighbors = null;
    const target = parseFromTarget(from, { base, keys: true });
    if (!from || !target) return;
    let cancelled = false;
    const { query, startPage } = neighborRequestArgs(target, Date.now());
    void findNeighbors(requestId, {
      startPage,
      maxPages: 5,
      fetchPage: (pageNo) => listRequests({ ...query, page: pageNo }),
    }).then((found) => {
      if (!cancelled) neighbors = found;
    });
    return () => {
      cancelled = true;
    };
  });
  function neighborLink(requestId: string): string {
    return neighborHref({
      base,
      requestId,
      from: fromList ?? '',
      tab: rawTab,
    });
  }

  // ── Content tabs (`?tab=`) ──────────────────────────────────────────────────
  const hasBody = $derived(data.payload?.captured === true || transcriptLoaded);
  const tabIds = $derived(
    visibleTabs({
      conversation: hasBody,
      upstream: hasUpstream,
      images: mediaGroups.length > 0,
    }),
  );
  // The chosen tab follows the address bar (a neighbor link, a pasted link, Back from another
  // page). The address bar (`location`), not `$page.url`, is the source: the shallow `replaceState`
  // writes it at once but leaves `page.url` on the OLD address, so reading `$page.url` is stale.
  // Our own click already matches the address, so re-reading after it is a no-op.
  const addressTab = (): string | null => new URLSearchParams(location.search).get('tab');
  let rawTab = $state<string | null>(addressTab());
  $effect(() => {
    void $page; // fires after every navigation, shallow or real
    rawTab = addressTab();
  });
  const activeTab = $derived(resolveDetailTab(rawTab, { available: tabIds }));
  function selectTab(id: string): void {
    rawTab = id;
    replaceState(tabSearch(location.search, id as ContentTab), {});
  }
  const tabLabels = $derived<Record<ContentTab, string>>({
    conversation: $t('Conversation'),
    request: $t('Raw request'),
    upstream: $t('Upstream request'),
    response: $t('Response'),
    images: $t('Images'),
  });
  // The raw-body test ids only exist while a body can be shown, so a request without a
  // saved body offers no "raw" lens (the notice and the transcript rebuild live there).
  const tabs = $derived(
    tabIds.map((id) => ({
      id,
      label: tabLabels[id],
      testid:
        id === 'conversation'
          ? 'request-view-chat'
          : id === 'request'
            ? hasBody
              ? 'request-view-raw'
              : 'tab-request'
            : `tab-${id}`,
    })),
  );

  // ── Retry: why it is unavailable, in words next to the button ──────────────
  const retryWhy = $derived(retryBlockedReason(data.payload));
  const retryReason = $derived(
    retryWhy === 'recovered'
      ? $t("This request was rebuilt from the session, so it can't be retried exactly.")
      : $t("No full request was saved, so it can't be retried exactly."),
  );

  // ── Details: links first, then the plain facts. Nothing here repeats the hero. ──
  const detailFacts = $derived.by(() => {
    const d = data.detail;
    if (!d) return [];
    const links = entityLinks.map((link) => ({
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
      { label: $t('Provider'), value: d.served_provider, mono: true },
      { label: $t('Requested model'), value: d.requested_model, mono: true, whole: true },
      { label: $t('Served model'), value: d.final_model, mono: true, whole: true },
      {
        label: $t('Request body'),
        value: formatBytes(d.request_body_bytes),
        valueTestid: 'request-body-size',
      },
    ];
  });
  const throughput = $derived(
    data.detail
      ? [
          {
            label: $t('TPS'),
            value: formatTps(data.detail.tps, (value) => $t('{value} tok/s', { value })),
            valueTestid: 'tps',
          },
          {
            label: $t('Generation time'),
            value:
              data.detail.generation_ms === null
                ? '—'
                : formatDurationMs(data.detail.generation_ms),
            valueTestid: 'generation-ms',
          },
        ]
      : [],
  );
</script>

<!-- The recovered-from-session notice and the one-line description that go with the
     request body, shown above whichever lens (conversation / raw) is open. -->
{#snippet requestIntro()}
  {#if data.payload?.source === 'session' || transcriptLoaded}
    <div class="mb-3">
      <Callout tone="warn" testid="session-recovery-warning">
        {$t(
          'This content was recovered from the session transcript. It is not the original HTTP request and cannot be retried exactly.',
        )}
      </Callout>
    </div>
  {/if}
  <p class="field-help mb-3">
    {#if transcriptLoaded}
      {$t(
        'Rebuilt from the session transcript in your browser — semantically equal to the original request, not the exact HTTP body.',
      )}
    {:else if upstreamDiffers}
      {$t(
        'The request body as received from the client — before memory injection and translation.',
      )}
    {:else if hasUpstream}
      {$t(
        'Payload capture is available for this call. Large bodies are loaded only when you open a section.',
      )}
    {:else}
      {$t('Payload capture is available for this call. Large bodies are loaded on demand.')}
    {/if}
  </p>
{/snippet}

{#snippet contentPanel(d: RequestDetail, tab: ContentTab)}
  {#if tab === 'conversation'}
    <div class="text-body">
      {@render requestIntro()}
      {#if !requestLoaded || (hasPayloadPart('response') && !responseLoaded)}
        <div class="flex flex-col items-start gap-2">
          <p class="field-help mb-2">
            {$t('Load the captured request and response only when you need the transcript.')}
          </p>
          <button
            type="button"
            data-testid="load-conversation"
            class="btn-secondary"
            disabled={payloadStatus.request === 'loading' || payloadStatus.response === 'loading'}
            onclick={loadConversation}
            >{payloadStatus.request === 'loading' || payloadStatus.response === 'loading'
              ? $t('Loading')
              : $t('Load conversation')}</button
          >
          {#if payloadErrors.request || payloadErrors.response}
            <p class="text-body text-danger-fg">
              {payloadErrors.request ?? payloadErrors.response}
            </p>
          {/if}
        </div>
      {:else}
        <Conversation
          request={payloadValues.request}
          response={payloadValues.response}
          testid="conversation"
        />
      {/if}
    </div>
  {:else if tab === 'request'}
    <!-- Request: full captured body when capture_payloads is on, else metadata. -->
    <div class="text-body">
      {#if data.payload?.captured || transcriptLoaded}
        {@render requestIntro()}
        {#if !requestLoaded}
          <div class="flex flex-col items-start gap-2">
            <p class="field-help mb-2">
              {$t('Load the raw request body only when you need to inspect it.')}
            </p>
            <button
              type="button"
              data-testid="load-request-body"
              class="btn-secondary"
              disabled={payloadStatus.request === 'loading'}
              onclick={() => loadPayloadPart('request')}
              >{payloadStatus.request === 'loading'
                ? $t('Loading')
                : $t('Load request body')}</button
            >
            {#if payloadErrors.request}
              <p class="text-body text-danger-fg">{payloadErrors.request}</p>
            {/if}
          </div>
        {:else}
          <JsonViewer value={payloadValues.request} testid="request-body" />
        {/if}
      {:else}
        <p class="field-help mb-2">
          {$t(
            'Request metadata recorded for this call (redacted — no message content or secrets).',
          )}
        </p>
        <JsonViewer value={d.request_meta} />
        <p data-testid="payload-summary" class="mt-2 italic text-ink-muted">
          {#if data.payload?.reason === 'session_unavailable'}
            {$t('The session transcript is unavailable or has been cleaned up.')}
          {:else if data.payload?.reason === 'session_incomplete'}
            {$t('The session transcript is incomplete and this request cannot be recovered.')}
          {:else if data.payload?.reason === 'session_recovery_limited'}
            {$t('The session transcript is too large to rebuild on the server.')}
          {:else if data.payload?.reason === 'no_session'}
            {$t('This request has no captured Session ID, so no session transcript is available.')}
          {:else}
            {$t('Full request/response not recorded (payload capture was off for this request).')}
          {/if}
        </p>
        <!-- Before rebuild: offer the button. On success transcriptLoaded flips and the
             captured-path branch above reuses the normal Conversation/Raw lenses. -->
        {#if data.payload?.reason === 'session_recovery_limited' && data.payload.browser_recoverable === true}
          <div class="mt-3 flex flex-col items-start gap-2">
            <p class="field-help mb-2">
              {$t('Rebuild the transcript in your browser instead of on the server.')}
            </p>
            <button
              type="button"
              data-testid="load-transcript"
              class="btn-secondary"
              disabled={payloadStatus.request === 'loading'}
              onclick={loadTranscript}
              >{payloadStatus.request === 'loading' ? $t('Loading') : $t('Load transcript')}</button
            >
            {#if payloadErrors.request}
              <p class="text-body text-danger-fg">{payloadErrors.request}</p>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {:else if tab === 'upstream'}
    <!-- Forwarded upstream request: the EXACT body sent to the provider, AFTER
         memory injection + protocol translation. -->
    <div class="text-body">
      <p class="field-help mb-2">
        {$t(
          'The exact request sent to the provider — after memory injection and protocol translation. This is what the model actually received.',
        )}
      </p>
      {#if !upstreamLoaded || !requestLoaded}
        <div class="flex flex-col items-start gap-2">
          <p class="field-help mb-2">
            {$t('Load this only when you need to compare the client body with the provider body.')}
          </p>
          <button
            type="button"
            data-testid="load-upstream-request"
            class="btn-secondary"
            disabled={payloadStatus.upstream_request === 'loading' ||
              payloadStatus.request === 'loading'}
            onclick={loadUpstreamRequest}
            >{payloadStatus.upstream_request === 'loading' || payloadStatus.request === 'loading'
              ? $t('Loading')
              : $t('Load upstream request')}</button
          >
          {#if payloadErrors.upstream_request || payloadErrors.request}
            <p class="text-body text-danger-fg">
              {payloadErrors.upstream_request ?? payloadErrors.request}
            </p>
          {/if}
        </div>
      {:else if upstreamDiffers}
        <JsonViewer value={payloadValues.upstream_request} testid="upstream-request-body" />
      {:else}
        <p class="field-help italic">
          {$t('The forwarded upstream body matched the client request body.')}
        </p>
      {/if}
    </div>
  {:else if tab === 'response'}
    <!-- Final response meta or structured error -->
    {#if d.error}
      <Callout tone="danger" title={$t('Error')} testid="request-error">
        <div class="flex flex-col gap-1">
          <p>
            {$t('Error type')}:
            <span title={d.error.error_class}>{$t(attemptCodeLabel(d.error.error_class))}</span>
          </p>
          <p>
            {$t('Provider')}
            {$t('HTTP status')}:
            <span class="font-mono"
              >{d.error.upstream_status === null ? '—' : d.error.upstream_status}</span
            >
          </p>
          <p>{$t('Message')}: {d.error.message}</p>
          <p class="text-caption">
            {$t('Raw provider response')}: {d.error.provider_raw === null
              ? $t('redacted')
              : JSON.stringify(d.error.provider_raw)}
          </p>
        </div>
      </Callout>
    {:else if (data.payload?.captured && hasPayloadPart('response')) || (transcriptLoaded && responseLoaded)}
      <div class="text-body">
        {#if !responseLoaded}
          <div class="flex flex-col items-start gap-2">
            <p class="field-help mb-2">
              {$t('Load the full response body only when you need to inspect it.')}
            </p>
            <button
              type="button"
              data-testid="load-response-body"
              class="btn-secondary"
              disabled={payloadStatus.response === 'loading'}
              onclick={() => loadPayloadPart('response')}
              >{payloadStatus.response === 'loading'
                ? $t('Loading')
                : $t('Load response body')}</button
            >
            {#if payloadErrors.response}
              <p class="text-body text-danger-fg">{payloadErrors.response}</p>
            {/if}
          </div>
        {:else if isSseStream(payloadValues.response)}
          <!-- Streaming call: the stored body is the raw SSE wire text. Render it
               stream-aware (assembled final message / per-chunk table / raw). -->
          <p class="field-help mb-2">
            {$t('Streaming response — assembled from the recorded SSE stream.')}
          </p>
          <StreamViewer raw={payloadValues.response as string} testid="response-body" />
        {:else}
          <p class="field-help mb-2">{$t('Full response body recorded for this call.')}</p>
          <JsonViewer value={payloadValues.response} testid="response-body" />
        {/if}
      </div>
    {:else if d.response_meta}
      <div class="text-body">
        <p class="field-help mb-2">
          {$t('Response metadata recorded for this call (redacted — no message content).')}
        </p>
        <JsonViewer value={d.response_meta} />
      </div>
    {/if}
  {:else if tab === 'images'}
    <!-- Media overview: one scan-at-a-glance gallery of every image in this call —
         sent (request) and generated (response) — so the operator never has to expand
         a JSON tree to find a picture. -->
    <div data-testid="media-overview" class="text-body">
      <p class="field-help mb-3">
        {$t(
          'All images sent in the request and returned in the response — click any to view full size.',
        )}
      </p>
      <div class="flex flex-col gap-4">
        {#each mediaGroups as group (group.label)}
          <div data-testid="media-group">
            <p class="mb-2 text-caption font-medium text-ink-muted">
              {group.label}
            </p>
            <div class="flex flex-wrap gap-3">
              {#each group.images as img (img.url)}
                <ImagePreview
                  src={img.url}
                  label={`${group.label} · ${img.path}`}
                  variant="thumb"
                />
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet retryAction(d: RequestDetail)}
  <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
    {#if !canRetry}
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
      disabled={!canRetry || payloadStatus.request === 'loading'}
      aria-describedby={canRetry ? undefined : 'retry-reason'}
      onclick={openRetry}
      >{payloadStatus.request === 'loading' ? $t('Loading') : $t('Retry')}</button
    >
  </div>
{/snippet}

{#snippet neighborNav()}
  {#if neighbors}
    <div class="flex items-center gap-1" data-testid="request-neighbors">
      {#if neighbors.prev}
        <a
          data-testid="prev-request"
          class="btn-secondary"
          href={neighborLink(neighbors.prev)}
          aria-label={$t('Previous request')}
          title={$t('Previous request')}>‹</a
        >
      {:else}
        <span
          class="btn-secondary pointer-events-none opacity-50"
          aria-disabled="true"
          aria-label={$t('Previous request')}>‹</span
        >
      {/if}
      {#if neighbors.next}
        <a
          data-testid="next-request"
          class="btn-secondary"
          href={neighborLink(neighbors.next)}
          aria-label={$t('Next request')}
          title={$t('Next request')}>›</a
        >
      {:else}
        <span
          class="btn-secondary pointer-events-none opacity-50"
          aria-disabled="true"
          aria-label={$t('Next request')}>›</span
        >
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet pageMeta(d: RequestDetail)}
  <span>{formatTimestamp(d.ts, $locale) || $t('time not recorded')}</span>
  <span class="inline-flex items-center gap-1">
    <code data-testid="trace-id" class="font-mono" title={d.trace_id}
      >{d.trace_id.length > 24 ? shortenIdentifier(d.trace_id, 8, 4) : d.trace_id}</code
    >
    <button
      type="button"
      data-testid="copy-trace"
      class="btn-icon -my-3"
      aria-label={copied ? $t('Copied') : $t('Copy trace ID')}
      title={copied ? $t('Copied') : $t('Copy trace ID')}
      onclick={copyTrace}
    >
      <svg
        viewBox="0 0 20 20"
        class="size-4"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        {#if copied}
          <path d="m4.5 10.5 3.5 3.5 7.5-8" />
        {:else}
          <rect x="7" y="7" width="9" height="9" rx="1.5" />
          <path
            d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"
          />
        {/if}
      </svg>
    </button>
  </span>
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
  <Page title={$t('Request trail')} testid="request-detail" canvas>
    {#snippet meta()}{@render pageMeta(d)}{/snippet}
    {#snippet secondary()}{@render neighborNav()}{/snippet}
    {#snippet primary()}{@render retryAction(d)}{/snippet}

    {#if showRetry && replayBody && typeof replayBody === 'object'}
      <RetryDialog
        requestId={d.request_id}
        initialRequest={replayBody}
        onclose={() => (showRetry = false)}
      />
    {/if}

    {#if conclusion}
      <RequestHero tone={conclusion.tone} text={conclusion.text} note={conclusion.note} {stats} />
    {/if}

    <!-- Canvas + cards: the routing stage first (the page's answer to "why did it go there"),
         then the facts and the cost side by side on a wide page, then the content. -->
    <CardGrid>
      <Card title={$t('How it was routed')} meta={routeNote(d, $t)} testid="route-panel">
        <div class="flex flex-col gap-4">
          <RoutingSummary detail={d} headline={false} />
          <DecisionChain detail={d} links={chainLinks} />
          {#if d.memory}
            {#key d.request_id}<MemoryTrace
                memory={d.memory}
                labels={memoryTraceLabels($t)}
                formatNumber={(value) => formatNumber(value, $locale)}
              />{/key}
          {/if}
        </div>
      </Card>

      <Card title={$t('Details')} testid="request-summary" span={{ base: 12, lg: 6 }}>
        <FactGrid items={detailFacts} min="21rem" copyLabel={$t('Copy')} />
      </Card>

      <Card title={$t('Cost and usage')} testid="usage-summary" span={{ base: 12, lg: 6 }}>
        <div class="flex flex-col gap-6">
          <CostBreakdown
            cost={d.cost_breakdown}
            measurement={d.usage.measurement}
            apiEquivalent={d.serving_account !== null}
          />
          <TokenUsage usage={d.usage} skip={['input', 'output']}>
            <!-- Throughput: true TPS and its denominator (the generation window). Both '—' for a
                 non-streaming response, which is distinct from a measured 0. -->
            <FactGrid items={throughput} min="13rem" testid="throughput" />
          </TokenUsage>
        </div>
      </Card>

      <Card title={$t('Content')}>
        <div class="flex flex-col gap-4">
          <Tabs
            items={tabs}
            active={activeTab}
            onselect={selectTab}
            label={$t('Request content')}
            idPrefix="request-detail"
          />
          <div
            role="tabpanel"
            id="request-detail-panel"
            aria-labelledby="request-detail-tab-{activeTab}"
          >
            {@render contentPanel(d, activeTab)}
          </div>
        </div>
      </Card>
    </CardGrid>
  </Page>
{/if}
