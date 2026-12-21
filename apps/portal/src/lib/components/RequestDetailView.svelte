<script lang="ts">
  import {
    buildConclusion,
    ConclusionBar,
    DetailTabs,
    EntityLinks,
    findNeighbors,
    mediaQuery,
    neighborHref,
    PageHeader,
    parseFromTarget,
    resolveDetailTab,
    shortenIdentifier,
    tabSearch,
    tooltip,
    visibleTabs,
    type ContentTab,
    type DetailTab,
    type EntityLink,
    type Neighbors,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import {
    accountPseudonym,
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { base } from '$app/paths';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import { getRequests } from '$lib/api/portal.js';
  import { portalNeighborArgs } from '$lib/request-neighbors.js';
  import { requestsBackTo } from '$lib/requests-filters.js';
  import {
    getRequestPayloadPart,
    rebuildSessionTranscript,
    type RequestDetail,
    type RequestPayloadPartName,
    type RequestPayloadView,
  } from '$lib/api/request-trail.js';
  import { deepEqual } from '$lib/deep-equal.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import {
    formatBytes,
    formatDurationMs,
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
  import ReplayDialog from '$lib/components/ReplayDialog.svelte';
  import TokenUsage from '$lib/components/TokenUsage.svelte';
  import ImagePreview from '$lib/components/ImagePreview.svelte';
  import { type CollectedImage, collectImages } from '$lib/components/imageData';
  import JsonViewer from '$lib/components/JsonViewer.svelte';
  import StreamViewer from '$lib/components/StreamViewer.svelte';
  import { isSseStream } from '$lib/sse';

  let {
    data,
    onRefresh,
  }: {
    data: {
      detail: RequestDetail | null;
      payload: RequestPayloadView | null;
      requestId: string;
      backTo?: string;
      session: { ref: string; label?: string } | null;
      replayable: boolean;
      state: 'loading' | 'pending' | 'refresh' | 'ready' | 'notFound' | 'error';
    };
    onRefresh: () => void;
  } = $props();

  // Return to the originating list (carries its filters/page via the loader's
  // `from`); falls back to the bare list when opened directly / via a stale link.
  const backTo = $derived(data.backTo ?? `${base}/requests`);

  let copied = $state(false);
  let detachedMedia = $state(false);
  let showReplay = $state(false);
  const canReplay = $derived(data.replayable && hasPayloadPart('request'));
  const displayAccount = $derived((id: string) => $t('Account {id}', { id }));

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
    detachedMedia ||= res.detached_media === true;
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
  // One plain sentence + the numbers that matter, built from the recorded trail only.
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
                ? servingAccountLabel(data.detail.serving_account, displayAccount)
                : '—'
              : null,
        })
      : null,
  );
  const metrics = $derived.by(() => {
    const d = data.detail;
    if (!d) return [];
    const total = d.cost_breakdown.total_usd;
    const cost =
      total === null
        ? '—'
        : `${d.usage.measurement === 'estimated_partial' ? '≈' : ''}${formatUsd(total)}`;
    return [
      {
        label: $t('Duration'),
        value: d.latency_ms === null ? '—' : formatDurationMs(d.latency_ms),
        testid: 'metric-duration',
      },
      {
        label: $t('First token'),
        value: d.ttfb_ms === null ? '—' : formatDurationMs(d.ttfb_ms),
        testid: 'metric-first-token',
      },
      { label: $t('Cost'), value: cost, testid: 'metric-cost' },
      {
        label: $t('Tokens'),
        value:
          d.usage.input === null && d.usage.output === null
            ? '—'
            : $t('{input} in · {output} out', {
                input: formatTokens(d.usage.input),
                output: formatTokens(d.usage.output),
              }),
        testid: 'metric-tokens',
      },
    ];
  });

  // ── Related pages: the Portal only has the session list to point at ──────────
  const entityLinks = $derived.by((): EntityLink[] => {
    const session = data.session;
    if (!session) return [];
    const filter = session.label ?? session.ref;
    return [
      {
        label: $t('Session'),
        text: session.label ?? session.ref,
        href: `${base}/requests?session=${encodeURIComponent(filter)}&range=all`,
        title: session.ref,
        testid: 'link-session',
      },
    ];
  });

  // ── Previous / next request (only when opened from the requests list) ───────
  // `?from=` is the list the key holder came from; the arrows walk that list in its own
  // order. Anything that is not the Portal requests list shows no arrows.
  const fromList = $derived.by(() => {
    const raw = $page.url.searchParams.get('from');
    return raw && requestsBackTo(raw, `${base}/requests`) === raw ? raw : null;
  });
  let neighbors = $state<Neighbors | null>(null);
  $effect(() => {
    const from = fromList;
    const requestId = data.requestId;
    neighbors = null;
    const target = parseFromTarget(from, { base, keys: false });
    if (!from || !target || target.kind !== 'requests') return;
    let cancelled = false;
    const { query, startPage } = portalNeighborArgs(target.search, Date.now());
    void findNeighbors(requestId, {
      startPage,
      maxPages: 5,
      fetchPage: async (pageNo) => {
        const res = await getRequests({ ...query, page: pageNo });
        return { items: res.items, total: res.total, page: res.page, pageSize: res.page_size };
      },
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
  const isPhone = mediaQuery('(max-width: 639.98px)');
  const hasBody = $derived(data.payload?.captured === true || transcriptLoaded);
  const tabIds = $derived(
    visibleTabs({
      conversation: hasBody,
      upstream: hasUpstream,
      images: mediaGroups.length > 0,
      phone: $isPhone,
    }),
  );
  let rawTab = $state<string | null>(untrack(() => $page.url.searchParams.get('tab')));
  // Follow the address bar when the page really navigated (a neighbor link, a pasted
  // link). `replaceState` leaves `page.url` untouched and re-emits the store with the old
  // URL, so only a changed search string counts; otherwise the chosen tab would reset.
  let seenSearch = untrack(() => $page.url.search);
  $effect(() => {
    const search = $page.url.search;
    if (search === seenSearch) return;
    seenSearch = search;
    rawTab = $page.url.searchParams.get('tab');
  });
  const activeTab = $derived(
    resolveDetailTab(rawTab, {
      available: tabIds.filter((id): id is ContentTab => id !== 'overview' && id !== 'route'),
      phone: $isPhone,
    }),
  );
  function selectTab(id: string): void {
    rawTab = id;
    replaceState(tabSearch($page.url.search, id as DetailTab), {});
  }
  const tabLabels = $derived<Record<DetailTab, string>>({
    overview: $t('Overview'),
    route: $t('Route'),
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
  const replayReason = $derived($t('Replay unavailable — no replayable request was recorded.'));
</script>

<!-- Request summary: identity + routing at a glance (the same fields as the list
     row) so an operator can read/copy WHO called and WHAT was asked without
     bouncing back to the list. Key/prefix only — never the plaintext key
     (Principle 7); each value degrades to an em-dash, never blank/fabricated. -->
{#snippet summaryPanel(d: RequestDetail)}
  <div class="flex flex-col gap-4">
    <section data-testid="request-summary" class="card @container text-sm">
      <h2 class="section-header mb-3">{$t('Request summary')}</h2>
      <dl
        data-testid="request-summary-list"
        class="grid grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-x-6 gap-y-3 [&>div]:min-w-0"
      >
        <div>
          <dt class="text-caption text-ink-muted">{$t('Key')}</dt>
          <dd class="mt-0.5 text-ink-body">
            {#if d.key_name}
              <span class="text-ink-strong">{d.key_name}</span>
              {#if d.key_prefix}
                <code class="ml-1 font-mono text-xs text-ink-muted">{d.key_prefix}</code>
              {/if}
            {:else if d.key_prefix}
              <code class="font-mono text-ink-strong">{d.key_prefix}</code>
            {:else}
              —
            {/if}
          </dd>
        </div>
        {#if data.session}
          <div>
            <dt class="text-caption text-ink-muted">{$t('Session')}</dt>
            <dd class="mt-0.5 text-ink-body">
              {#if data.session.label}
                <span class="text-ink-strong">{data.session.label}</span>
              {/if}
              <code class="font-mono text-xs text-ink-muted" title={data.session.ref}
                >{shortenIdentifier(data.session.ref, 8, 6)}</code
              >
            </dd>
          </div>
        {/if}
        <div>
          <dt class="text-caption text-ink-muted">{$t('Status')}</dt>
          <dd class="mt-0.5">
            {#if d.stream_outcome === 'incomplete' || d.stream_outcome === 'client_aborted' || d.stream_outcome === 'truncated'}
              <span class="badge-neutral">{$t('partial')}</span>
              <span class="ml-1 text-xs text-ink-muted">
                {d.stream_outcome === 'client_aborted'
                  ? $t('client aborted')
                  : d.stream_outcome === 'truncated'
                    ? $t('truncated')
                    : $t('incomplete')}
              </span>
            {:else if d.status === 'error'}
              <span class="badge-error">{$t('error')}</span>
            {:else}
              <span class="badge-ok">{$t('ok')}</span>
            {/if}
          </dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Provider')}</dt>
          <dd class="mt-0.5 font-mono text-ink-body">{d.served_provider ?? '—'}</dd>
        </div>
        <div class={d.serving_account?.selection ? 'col-span-full' : ''}>
          <dt class="text-caption text-ink-muted">
            {$t(d.serving_account?.kind === 'api_key' ? 'Upstream API key' : 'Upstream account')}
          </dt>
          <dd
            class="mt-0.5 truncate font-mono text-ink-body"
            title={d.serving_account?.account}
          >
            {d.serving_account ? servingAccountLabel(d.serving_account, displayAccount) : '—'}
          </dd>
          {#if d.serving_account?.selection}
            {@const selection = d.serving_account.selection}
            <details class="mt-2 text-sm">
              <summary class="cursor-pointer">{$t('Why this account?')}</summary>
              <p>
                {selection.strategy} · {selection.reason} · {formatTimestamp(
                  selection.captured_at_ms,
                  $locale,
                )}
              </p>
              <div class="cards-table-frame compact">
                <table class="cards-table">
                  <thead class="table-head">
                    <tr>
                      <th class="px-3 py-2">{$t('Account')}</th>
                      <th class="px-3 py-2">{$t('Reason')}</th>
                      <th class="px-3 py-2">{$t('Quota used')}</th>
                      <th class="px-3 py-2">{$t('First output')}</th>
                    </tr>
                  </thead>
                  <tbody
                    >{#each selection.candidates as candidate}<tr>
                        <td data-label={$t('Account')} class="px-3 py-2" title={candidate.account}
                          >{accountPseudonym(candidate.account, displayAccount)}</td
                        >
                        <td data-label={$t('Reason')} class="px-3 py-2"
                          >{candidate.selected
                            ? $t('Selected')
                            : (candidate.exclusion ?? $t('Eligible'))}</td
                        >
                        <td data-label={$t('Quota used')} class="px-3 py-2"
                          >{candidate.quota_fresh && candidate.quota_pressure !== null
                            ? `${candidate.quota_pressure}%`
                            : $t('Unknown')}</td
                        >
                        <td data-label={$t('First output')} class="px-3 py-2"
                          >{candidate.ttft_ms === null
                            ? $t('Unknown')
                            : `${Math.round(candidate.ttft_ms)} ms`}</td
                        >
                      </tr>{/each}</tbody
                  >
                </table>
              </div>
              {#if selection.omitted_candidates > 0}<p>
                  {selection.omitted_candidates}
                  {$t('additional candidates omitted')}
                </p>{/if}
            </details>
          {/if}
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Served model')}</dt>
          <dd class="mt-0.5 truncate font-mono text-ink-body" title={d.final_model ?? undefined}>
            {d.final_model ?? '—'}
          </dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Requested model')}</dt>
          <dd class="mt-0.5 truncate font-mono text-ink-body" title={d.requested_model ?? undefined}>
            {d.requested_model ?? '—'}
          </dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Reasoning effort')}</dt>
          <dd data-testid="reasoning-effort" class="mt-0.5 font-mono text-ink-body">
            {$t(enumLabel('effort', d.reasoning_effort))}
          </dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Lane')}</dt>
          <dd class="mt-0.5 text-ink-body">{$t(enumLabel('lane', d.lane))}</dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Latency')}</dt>
          <dd class="mt-0.5 tabular-nums text-ink-body">
            {d.latency_ms === null ? '—' : formatDurationMs(d.latency_ms)}
          </dd>
        </div>
        <div>
          <dt class="text-caption text-ink-muted">{$t('Request body')}</dt>
          <dd data-testid="request-body-size" class="mt-0.5 tabular-nums text-ink-body">
            {formatBytes(d.request_body_bytes)}
          </dd>
        </div>
      </dl>
    </section>

    <!-- Usage & performance: cost, tokens and throughput as ONE compact card with three
         mini-sections — the three numbers an operator checks first. -->
    <section data-testid="usage-summary" class="card @container">
      <div class="grid grid-cols-1 gap-x-8 gap-y-5 @min-[36rem]:grid-cols-3">
        <div>
          <h3 class="mb-2 text-body font-semibold text-ink">{$t('Cost')}</h3>
          <CostBreakdown
            cost={d.cost_breakdown}
            measurement={d.usage.measurement}
            apiEquivalent={d.serving_account !== null}
          />
        </div>
        <div>
          <h3 class="mb-2 text-body font-semibold text-ink">{$t('Token usage')}</h3>
          <TokenUsage usage={d.usage} />
        </div>
        <!-- Throughput: true TPS + its denominator (generation window) + the companion
             time-to-first-token. All '—' for a non-streaming response (no measurable
             generation window), distinct from a measured 0. -->
        <div>
          <h3 class="mb-2 text-body font-semibold text-ink">{$t('Throughput')}</h3>
          <p class="mb-2 text-xs text-ink-muted">{$t('Measured only for streamed responses.')}</p>
          <dl data-testid="throughput" class="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <dt class="text-ink-muted">{$t('TPS')}</dt>
            <dd data-testid="tps" class="text-right tabular-nums text-ink-strong">
              {formatTps(d.tps, (value) => $t('{value} tok/s', { value }))}
            </dd>

            <dt class="text-ink-muted">{$t('Time to first token')}</dt>
            <dd data-testid="ttfb" class="text-right tabular-nums text-ink-strong">
              {d.ttfb_ms === null ? '—' : formatDurationMs(d.ttfb_ms)}
            </dd>

            <dt class="text-ink-muted">{$t('Generation time')}</dt>
            <dd data-testid="generation-ms" class="text-right tabular-nums text-ink-strong">
              {d.generation_ms === null ? '—' : formatDurationMs(d.generation_ms)}
            </dd>
          </dl>
        </div>
      </div>
    </section>
  </div>
{/snippet}

{#snippet routePanel(d: RequestDetail)}
  <section class="card flex flex-col gap-3" data-testid="route-panel">
    <h2 class="section-header">{$t('How it was routed')}</h2>
    <RoutingSummary detail={d} headline={false} />
    <!-- Decision chain (classification -> eval -> policy -> lanes -> attempts) -->
    <DecisionChain detail={d} />
  </section>
{/snippet}

<!-- The recovered-from-session notice and the one-line description that go with the
     request body, shown above whichever lens (conversation / raw) is open. -->
{#snippet requestIntro()}
  {#if data.payload?.source === 'session' || transcriptLoaded}
    <p
      data-testid="session-recovery-warning"
      class="mb-3 rounded border border-amber-200 bg-amber-50 p-3 text-amber-800"
    >
      {$t(
        'This content was recovered from the session transcript. It is not the original HTTP request and cannot be retried exactly.',
      )}
    </p>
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

{#snippet contentPanel(d: RequestDetail, tab: DetailTab)}
  {#if tab === 'conversation'}
    <div class="text-sm">
      {@render requestIntro()}
      {#if !requestLoaded || (hasPayloadPart('response') && !responseLoaded)}
        <div class="rounded border border-dashed border-border bg-canvas p-3">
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
            <p class="mt-2 text-sm text-danger">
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
    <div class="text-sm">
      {#if data.payload === null}
        <p class="field-help">{$t('Loading')}</p>
      {:else if data.payload.captured || transcriptLoaded}
        {@render requestIntro()}
        {#if !requestLoaded}
          <div class="rounded border border-dashed border-border bg-canvas p-3">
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
              <p class="mt-2 text-sm text-danger">{payloadErrors.request}</p>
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
          <div class="mt-3 rounded border border-dashed border-border bg-canvas p-3">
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
              <p class="mt-2 text-sm text-danger">{payloadErrors.request}</p>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {:else if tab === 'upstream'}
    <!-- Show the portal projection of the forwarded body. The duplicate panel
         collapses when the projected body matches the inbound body. -->
    <div class="text-sm">
      <p class="field-help mb-2">
        {$t(
          'The request sent to the provider after routing and any memory updates. Private account and installation details are removed.',
        )}
      </p>
      {#if !upstreamLoaded || !requestLoaded}
        <div class="rounded border border-dashed border-border bg-canvas p-3">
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
            <p class="mt-2 text-sm text-danger">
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
      <section data-testid="request-error" role="alert" class="alert-error text-sm">
        <h2 class="section-header text-danger-fg">{$t('Error')}</h2>
        <div>
          {$t('Error type')}:
          <span title={d.error.error_class}>{$t(attemptCodeLabel(d.error.error_class))}</span>
        </div>
        <div>
          {$t('Provider')}
          {$t('HTTP status')}:
          <span class="font-mono"
            >{d.error.upstream_status === null ? '—' : d.error.upstream_status}</span
          >
        </div>
        <div>{$t('Message')}: {d.error.message}</div>
        <div class="mt-1 text-xs text-danger">
          {$t('Raw provider response')}: {d.error.provider_raw === null
            ? $t('redacted')
            : JSON.stringify(d.error.provider_raw)}
        </div>
      </section>
    {:else if (data.payload?.captured && hasPayloadPart('response')) || (transcriptLoaded && responseLoaded)}
      <div class="text-sm">
        {#if !responseLoaded}
          <div class="rounded border border-dashed border-border bg-canvas p-3">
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
              <p class="mt-2 text-sm text-danger">{payloadErrors.response}</p>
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
      <div class="text-sm">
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
    <div data-testid="media-overview" class="text-sm">
      <p class="field-help mb-3">
        {$t(
          'All images sent in the request and returned in the response — click any to view full size.',
        )}
      </p>
      <div class="flex flex-col gap-4">
        {#each mediaGroups as group (group.label)}
          <div data-testid="media-group">
            <p class="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">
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

<section class="flex w-full flex-col gap-4">
  <a href={backTo} data-testid="back-to-requests" class="link-inline text-sm"
    >&larr; {$t('Back to requests')}</a
  >

  {#if data.state === 'loading'}
    <p class="empty-state">{$t('Loading')}</p>
  {:else if data.state === 'pending' || data.state === 'refresh'}
    <div class="alert-warn" role="status">
      <p>{$t('This request is still being recorded')}</p>
      {#if data.state === 'refresh'}
        <button type="button" class="btn-secondary mt-3" onclick={onRefresh}>{$t('Refresh')}</button
        >
      {/if}
    </div>
  {:else if data.state === 'notFound'}
    <p class="empty-state" data-testid="detail-not-found">
      {$t(
        'Request not found — it may have been cleaned up by the retention policy or belong to another key.',
      )}
    </p>
  {:else if !data.detail}
    <div data-testid="detail-error" role="alert" class="alert-error text-center">
      <p class="font-medium">{$t('Could not load this request.')}</p>
      <button
        type="button"
        data-testid="detail-retry"
        class="btn-secondary mt-3"
        onclick={onRefresh}>{$t('Retry')}</button
      >
    </div>
  {:else}
    {@const d = data.detail}
    <PageHeader
      title={$t('Request trail')}
      description={$t('Follow how this request was classified, routed, and billed — step by step.')}
    >
      {#snippet meta()}
        <span>{formatTimestamp(d.ts, $locale) || $t('time not recorded')}</span>
        <code class="rounded bg-neutral-soft px-2 py-0.5 font-mono text-xs text-neutral-fg"
          >{d.trace_id}</code
        >
      {/snippet}
    </PageHeader>

    {#if showReplay}
      <ReplayDialog requestId={data.requestId} {backTo} onclose={() => (showReplay = false)} />
    {/if}

    {#if detachedMedia}
      <p class="card text-sm text-ink-muted" data-testid="detached-media-notice">
        {$t(
          'Some archived images could not be loaded. Their references are still visible in the request or response.',
        )}
      </p>
    {/if}

    <div class="@container flex flex-col gap-4" data-testid="request-detail">
      {#if conclusion}
        <ConclusionBar
          tone={conclusion.tone}
          text={conclusion.text}
          note={conclusion.note}
          {metrics}
        >
          {#snippet nav()}
            {#if neighbors}
              <div class="flex items-center gap-1" data-testid="request-neighbors">
                {#if neighbors.prev}
                  <a
                    data-testid="prev-request"
                    class="btn-secondary"
                    href={neighborLink(neighbors.prev)}>‹ {$t('Previous request')}</a
                  >
                {:else}
                  <span class="btn-secondary pointer-events-none opacity-50" aria-disabled="true"
                    >‹ {$t('Previous request')}</span
                  >
                {/if}
                {#if neighbors.next}
                  <a
                    data-testid="next-request"
                    class="btn-secondary"
                    href={neighborLink(neighbors.next)}>{$t('Next request')} ›</a
                  >
                {:else}
                  <span class="btn-secondary pointer-events-none opacity-50" aria-disabled="true"
                    >{$t('Next request')} ›</span
                  >
                {/if}
              </div>
            {/if}
          {/snippet}
          {#snippet actions()}
            <button type="button" data-testid="copy-trace" class="btn-secondary" onclick={copyTrace}
              >{copied ? $t('Copied') : $t('Copy trace ID')}</button
            >
            {#if canReplay || data.payload === null}
              <button
                type="button"
                data-testid="replay-request"
                class="btn-primary"
                disabled={!canReplay}
                onclick={() => (showReplay = true)}>{$t('Replay')}</button
              >
            {:else}
              <!-- A disabled button gets no pointer events, so the reason sits on the
                   wrapper and is also reachable by keyboard. -->
              <span
                class="inline-flex"
                role="group"
                tabindex="0"
                aria-label={replayReason}
                use:tooltip={{ text: replayReason, placement: 'bottom' }}
              >
                <button
                  type="button"
                  data-testid="replay-request"
                  class="btn-primary"
                  disabled
                  tabindex="-1">{$t('Replay')}</button
                >
              </span>
            {/if}
          {/snippet}
        </ConclusionBar>
      {/if}

      <EntityLinks items={entityLinks} label={$t('Related pages')} />

      {#if $isPhone}
        <DetailTabs
          {tabs}
          active={activeTab}
          onselect={selectTab}
          label={$t('Request detail sections')}
          idPrefix="request-detail"
        />
        <div
          role="tabpanel"
          id="request-detail-panel"
          aria-labelledby="request-detail-tab-{activeTab}"
        >
          {#if activeTab === 'overview'}
            {@render summaryPanel(d)}
          {:else if activeTab === 'route'}
            {@render routePanel(d)}
          {:else}
            <section class="card">{@render contentPanel(d, activeTab)}</section>
          {/if}
        </div>
      {:else}
        <div
          data-testid="request-detail-grid"
          class="grid grid-cols-1 gap-4 @min-[56rem]:grid-cols-[5fr_7fr] @min-[140rem]:grid-cols-[minmax(22rem,28rem)_minmax(26rem,36rem)_minmax(0,1fr)]"
        >
          <div class="min-w-0">{@render summaryPanel(d)}</div>
          <div class="min-w-0">{@render routePanel(d)}</div>
          <section class="card min-w-0 @min-[56rem]:col-span-2 @min-[140rem]:col-span-1">
            <DetailTabs
              {tabs}
              active={activeTab}
              onselect={selectTab}
              label={$t('Request content')}
              idPrefix="request-detail"
            />
            <div
              role="tabpanel"
              id="request-detail-panel"
              aria-labelledby="request-detail-tab-{activeTab}"
              class="pt-4"
            >
              {@render contentPanel(d, activeTab)}
            </div>
          </section>
        </div>
      {/if}
    </div>
  {/if}
</section>
