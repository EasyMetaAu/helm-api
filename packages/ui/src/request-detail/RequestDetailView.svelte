<script lang="ts">
  import type { Snippet } from 'svelte';
  import { untrack } from 'svelte';
  import Callout from '../Callout.svelte';
  import Card from '../Card.svelte';
  import CardGrid from '../CardGrid.svelte';
  import Conversation from '../conversation/Conversation.svelte';
  import FactGrid, { type Fact } from '../FactGrid.svelte';
  import { shortenIdentifier } from '../identifier.js';
  import { attemptCodeLabel } from '../lib/attempt-codes.js';
  import { deepEqual } from '../lib/deep-equal.js';
  import { locale, t } from '../lib/env.js';
  import {
    formatBytes,
    formatDurationMs,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from '../lib/format.js';
  import { type CollectedImage, collectImages } from '../lib/imageData.js';
  import { isCodexCreditPromoRestriction } from '../lib/serving-account.js';
  import { isSseStream } from '../lib/sse.js';
  import Page from '../Page.svelte';
  import Tabs from '../Tabs.svelte';
  import ImagePreview from '../viewer/ImagePreview.svelte';
  import JsonViewer from '../viewer/JsonViewer.svelte';
  import StreamViewer from '../viewer/StreamViewer.svelte';
  import { buildConclusion } from './conclusion.js';
  import CostBreakdown from './CostBreakdown.svelte';
  import DecisionChain from './DecisionChain.svelte';
  import { resolveDetailTab, tabSearch, visibleTabs, type ContentTab } from './detail-tabs.js';
  import { neighborHref, type Neighbors } from './neighbors.js';
  import RequestHero from './RequestHero.svelte';
  import { routeNote } from './route-sentence.js';
  import RoutingSummary from './RoutingSummary.svelte';
  import TokenUsage from './TokenUsage.svelte';
  import type {
    DetailController,
    DetailDeps,
    DetailView,
    PayloadPartName,
    PayloadPartResult,
    PayloadView,
    RebuiltTranscript,
  } from './view-types.js';

  // One request, the whole page, for the admin and for the portal: the hero sentence and its
  // numbers, the routing stage, the facts, the cost and token figures, and the content tabs
  // (conversation, raw request, upstream request, response, images). Read-only: it renders the
  // recorded trail and recomputes nothing (Principle 1). Principle 5: classification and
  // execution fallback stay separate (DecisionChain).
  //
  // What differs between the apps comes in as props and snippets, never as `if admin`:
  //   - `deps`          how upstream accounts are named, the words for recorded values, links;
  //   - `facts`         the leading rows of "Details" (the admin links its key, account and lane;
  //                     the portal shows plain facts and a session link);
  //   - `loadPart`, `rebuildTranscript`  where the bodies come from;
  //   - `neighborsLoader`  the previous / next arrows (only when opened from a list);
  //   - `action`, `dialogs`  the app's own button (Retry with an editable body, or Replay with a
  //                     confirmation) and its dialog;
  //   - `memoryTrace`   how the memory the request used is drawn.
  let {
    detail: d,
    payload,
    requestId,
    deps,
    facts,
    loadPart,
    rebuildTranscript,
    neighborsLoader = null,
    fromList = null,
    base,
    navKey = undefined,
    replaceSearch,
    action,
    dialogs,
    memoryTrace,
  }: {
    detail: DetailView;
    /** What was captured; `null` while the app has not read it yet. */
    payload: PayloadView | null;
    requestId: string;
    deps: DetailDeps;
    facts: Fact[];
    loadPart: (part: PayloadPartName) => Promise<PayloadPartResult>;
    rebuildTranscript: () => Promise<RebuiltTranscript>;
    neighborsLoader?: ((requestId: string) => Promise<Neighbors | null>) | null;
    /** The list this page was opened from (carried on the arrows' links). */
    fromList?: string | null;
    /** The app's base path, for the arrows' links. */
    base: string;
    /** Changes on every navigation (the page store): the chosen tab is re-read from the address. */
    navKey?: unknown;
    /** Write the query string without a navigation (the tab choice). */
    replaceSearch: (search: string) => void;
    action?: Snippet<[DetailController]>;
    dialogs?: Snippet<[DetailController]>;
    memoryTrace?: Snippet<[DetailView]>;
  } = $props();

  let copied = $state(false);
  let detachedMedia = $state(false);

  type PartStatus = 'idle' | 'loading' | 'loaded' | 'error';
  type PayloadValues = Partial<Record<PayloadPartName, unknown>>;
  type PayloadStatuses = Record<PayloadPartName, PartStatus>;

  function hasOwn(obj: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function initialPayloadValues(p: PayloadView): PayloadValues {
    return {
      ...(hasOwn(p, 'request') ? { request: p.request } : {}),
      ...(hasOwn(p, 'response') ? { response: p.response } : {}),
      ...(hasOwn(p, 'upstream_request') ? { upstream_request: p.upstream_request } : {}),
    };
  }

  function initialPayloadStatuses(p: PayloadView): PayloadStatuses {
    return {
      request: hasOwn(p, 'request') ? 'loaded' : 'idle',
      response: hasOwn(p, 'response') ? 'loaded' : 'idle',
      upstream_request: hasOwn(p, 'upstream_request') ? 'loaded' : 'idle',
    };
  }

  // The bodies the page was opened with (if any); the rest load when a tab asks for them.
  let payloadValues = $state<PayloadValues>(
    initialPayloadValues(untrack(() => payload) ?? { captured: false }),
  );
  let payloadStatus = $state<PayloadStatuses>(
    initialPayloadStatuses(untrack(() => payload) ?? { captured: false }),
  );
  let payloadErrors = $state<Partial<Record<PayloadPartName, string>>>({});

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
      const rebuilt = await rebuildTranscript();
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

  function hasPayloadPart(part: PayloadPartName): boolean {
    if (payload?.captured !== true) return false;
    if (payload.parts) return payload.parts[part];
    return hasOwn(payload, part);
  }

  async function loadPayloadPart(part: PayloadPartName): Promise<unknown> {
    if (!hasPayloadPart(part)) return null;
    if (payloadStatus[part] === 'loaded') return payloadValues[part];
    if (payloadStatus[part] === 'loading') return payloadValues[part];
    payloadStatus[part] = 'loading';
    payloadErrors[part] = undefined;
    const res = await loadPart(part);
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

  const controller: DetailController = {
    has: hasPayloadPart,
    load: loadPayloadPart,
    loading: (part) => payloadStatus[part] === 'loading',
    value: (part) => payloadValues[part],
  };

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
      await navigator.clipboard?.writeText(d.trace_id ?? requestId);
      copied = true;
    } catch {
      // clipboard unavailable — degrade silently, never surface secrets in errors
    }
  }

  // The forwarded-upstream body is worth a SEPARATE panel only when it actually
  // differs from the inbound client body (memory injection / protocol translation /
  // model patch). When they are structurally identical — e.g. a no-memory request to
  // an OpenAI-shaped provider — a second panel is pure noise, so we collapse to one.
  const hasUpstream = $derived(payload?.captured === true && hasPayloadPart('upstream_request'));
  const requestLoaded = $derived(payloadStatus.request === 'loaded');
  const responseLoaded = $derived(payloadStatus.response === 'loaded');
  const upstreamLoaded = $derived(payloadStatus.upstream_request === 'loaded');
  const upstreamDiffers = $derived(
    hasUpstream &&
      requestLoaded &&
      upstreamLoaded &&
      !deepEqual(payloadValues.request, payloadValues.upstream_request),
  );

  // Media overview: every image in this call surfaced up front, so the pictures SENT and
  // GENERATED show without expanding a JSON tree to a deep base64 leaf. `collectImages` walks
  // the parsed body (OpenAI `image_url` data: URLs, Anthropic `source.data`, Gemini
  // `inlineData.data`); a streamed SSE response is a raw string and yields nothing (it is
  // still shown by StreamViewer). De-duped by URL so the upstream copy of an inbound image
  // never doubles it. The JSON tree and its in-tree "View image" button are untouched.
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
    payload?.captured === true && requestLoaded
      ? dedupeByUrl([
          ...collectImages(payloadValues.request),
          ...(upstreamDiffers ? collectImages(payloadValues.upstream_request) : []),
        ])
      : [],
  );
  const responseImages = $derived(
    payload?.captured === true && responseLoaded ? collectImages(payloadValues.response) : [],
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
    d.provider_attempts.find((attempt) =>
      isCodexCreditPromoRestriction(attempt.error_detail ?? null),
    ),
  );
  const conclusion = $derived(
    buildConclusion(d, {
      t: $t,
      errorLabel: (errorClass) => $t(attemptCodeLabel(errorClass)),
      restrictedAccount:
        d.status === 'error' && restrictedAttempt
          ? d.serving_account
            ? deps.naming.label(d.serving_account)
            : '—'
          : null,
    }),
  );
  // The numbers of the hero band. Each appears once on the page: the details and the
  // cost sections below do not repeat them.
  const stats = $derived.by(() => {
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
        value: $t(deps.enumLabel('effort', d.reasoning_effort)),
        testid: 'reasoning-effort',
      },
      ...(cacheHit
        ? [{ key: 'cache', label: $t('Cache hit'), value: cacheHit, testid: 'metric-cache-hit' }]
        : []),
    ];
  });

  // ── Previous / next request (only when opened from a list) ─────────────────
  // The app knows which lists qualify and how to read them; the arrows walk that list in its
  // own order.
  let neighbors = $state<Neighbors | null>(null);
  $effect(() => {
    const load = neighborsLoader;
    const id = requestId;
    neighbors = null;
    if (!load) return;
    let cancelled = false;
    void load(id).then((found) => {
      if (!cancelled) neighbors = found;
    });
    return () => {
      cancelled = true;
    };
  });
  function neighborLink(id: string): string {
    return neighborHref({ base, requestId: id, from: fromList ?? '', tab: rawTab });
  }

  // ── Content tabs (`?tab=`) ──────────────────────────────────────────────────
  const hasBody = $derived(payload?.captured === true || transcriptLoaded);
  const tabIds = $derived(
    visibleTabs({
      conversation: hasBody,
      upstream: hasUpstream,
      images: mediaGroups.length > 0,
    }),
  );
  // The chosen tab follows the address bar (a neighbor link, a pasted link, Back from another
  // page). The address bar (`location`), not the router's page store, is the source: the shallow
  // `replaceState` writes it at once but leaves the store on the OLD address. Our own click
  // already matches the address, so re-reading after it is a no-op.
  const addressTab = (): string | null => new URLSearchParams(location.search).get('tab');
  let rawTab = $state<string | null>(addressTab());
  $effect(() => {
    void navKey; // fires after every navigation, shallow or real
    rawTab = addressTab();
  });
  const activeTab = $derived(resolveDetailTab(rawTab, { available: tabIds }));
  function selectTab(id: string): void {
    rawTab = id;
    replaceSearch(tabSearch(location.search, id as ContentTab));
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

  // ── Details: the app's rows first (links, who), then the plain facts. Nothing here
  //    repeats the hero. ──
  const detailFacts = $derived<Fact[]>([
    ...facts,
    { label: $t('Provider'), value: d.served_provider, mono: true },
    { label: $t('Requested model'), value: d.requested_model, mono: true, whole: true },
    { label: $t('Served model'), value: d.final_model, mono: true, whole: true },
    {
      label: $t('Request body'),
      value: formatBytes(d.request_body_bytes),
      valueTestid: 'request-body-size',
    },
  ]);
  const throughput = $derived([
    {
      label: $t('TPS'),
      value: formatTps(d.tps, (value) => $t('{value} tok/s', { value })),
      valueTestid: 'tps',
    },
    {
      label: $t('Generation time'),
      value: d.generation_ms === null ? '—' : formatDurationMs(d.generation_ms),
      valueTestid: 'generation-ms',
    },
  ]);
</script>

<!-- The recovered-from-session notice and the one-line description that go with the
     request body, shown above whichever lens (conversation / raw) is open. -->
{#snippet requestIntro()}
  {#if payload?.source === 'session' || transcriptLoaded}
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

{#snippet contentPanel(tab: ContentTab)}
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
      {#if payload?.captured || transcriptLoaded}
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
          {#if payload?.reason === 'session_unavailable'}
            {$t('The session transcript is unavailable or has been cleaned up.')}
          {:else if payload?.reason === 'session_incomplete'}
            {$t('The session transcript is incomplete and this request cannot be recovered.')}
          {:else if payload?.reason === 'session_recovery_limited'}
            {$t('The session transcript is too large to rebuild on the server.')}
          {:else if payload?.reason === 'no_session'}
            {$t('This request has no captured Session ID, so no session transcript is available.')}
          {:else}
            {$t('Full request/response not recorded (payload capture was off for this request).')}
          {/if}
        </p>
        <!-- Before rebuild: offer the button. On success transcriptLoaded flips and the
             captured-path branch above reuses the normal Conversation/Raw lenses. -->
        {#if payload?.reason === 'session_recovery_limited' && payload.browser_recoverable === true}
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
    {:else if (payload?.captured && hasPayloadPart('response')) || (transcriptLoaded && responseLoaded)}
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
         sent (request) and generated (response) — so nobody has to expand a JSON tree to
         find a picture. -->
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

{#snippet pageMeta()}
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

<Page title={$t('Request trail')} testid="request-detail" canvas>
  {#snippet meta()}{@render pageMeta()}{/snippet}
  {#snippet secondary()}{@render neighborNav()}{/snippet}
  {#snippet primary()}{@render action?.(controller)}{/snippet}

  {@render dialogs?.(controller)}

  {#if detachedMedia}
    <Callout tone="info" testid="detached-media-notice">
      {$t(
        'Some archived images could not be loaded. Their references are still visible in the request or response.',
      )}
    </Callout>
  {/if}

  <RequestHero tone={conclusion.tone} text={conclusion.text} note={conclusion.note} {stats} />

  <!-- Canvas + cards: the routing stage first (the page's answer to "why did it go there"),
       then the facts and the cost side by side on a wide page, then the content. -->
  <CardGrid>
    <Card title={$t('How it was routed')} meta={routeNote(d, $t)} testid="route-panel">
      <div class="flex flex-col gap-4">
        <RoutingSummary detail={d} naming={deps.naming} headline={false} />
        <DecisionChain detail={d} {deps} />
        {#if d.memory && memoryTrace}
          {#key d.request_id}{@render memoryTrace(d)}{/key}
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
          {@render contentPanel(activeTab)}
        </div>
      </div>
    </Card>
  </CardGrid>
</Page>
