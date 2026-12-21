import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestDetail, RequestListItem } from '$lib/api/requests.js';
import DetailPage from './[traceId]/+page.svelte';
import { safeBackTo } from '$lib/nav.js';
import { load as loadDetail } from './[traceId]/+page.js';

// The Debug UI is a READ-ONLY consumer of /admin/api/* — it renders the trail the
// backend recorded and re-computes nothing (docs/07, Principle 1). The list/detail
// clients are mocked; we assert docs/07 list/detail fields, the Principle 5 separation of
// classification-stage vs execution-stage fallback, and Principle 7 redaction.

const getRequest = vi.fn();
const getRequestPayload = vi.fn();
const getRequestPayloadMeta = vi.fn();
const getRequestPayloadPart = vi.fn();
const rebuildSessionTranscript = vi.fn();
const replayRequest = vi.fn();
const listRequests = vi.fn();
const listKeys = vi.fn();
vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...args: unknown[]) => listRequests(...args),
  getRequest: (...args: unknown[]) => getRequest(...args),
  getRequestPayload: (...args: unknown[]) => getRequestPayload(...args),
  getRequestPayloadMeta: (...args: unknown[]) => getRequestPayloadMeta(...args),
  getRequestPayloadPart: (...args: unknown[]) => getRequestPayloadPart(...args),
  rebuildSessionTranscript: (...args: unknown[]) => rebuildSessionTranscript(...args),
  replayRequest: (...args: unknown[]) => replayRequest(...args),
}));
vi.mock('$lib/api/keys.js', () => ({
  listKeys: (...args: unknown[]) => listKeys(...args),
}));

function item(traceId: string, overrides: Partial<RequestListItem> = {}): RequestListItem {
  return {
    request_id: traceId,
    trace_id: traceId,
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: null,
    session: null,
    requested_model: 'gpt-4o',
    requested_reasoning_effort: 'low',
    reasoning_effort: 'xhigh',
    task_type: 'coding',
    complexity: 'high',
    decided_by: 'rules',
    lane: 'premium',
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    final_model: 'claude-x',
    fallback_count: 1,
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 460,
    cost_usd: 0.0123,
    request_body_bytes: null,
    usage: {
      measurement: 'reported',
      input: 1200,
      output: 340,
      cached: 800,
      cacheCreation: 64,
      nonCached: 400,
      total: 1540,
    },
    tps: 200,
    ...overrides,
  };
}

function detail(overrides: Partial<RequestDetail> = {}): RequestDetail {
  return {
    request_id: 'req_1',
    trace_id: 'tr_1',
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: 'Production backend',
    key_id: null,
    session: null,
    requested_model: 'gpt-4o',
    reasoning_effort: null,
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    account_trail: [],
    final_model: 'claude-x',
    lane: 'premium',
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 460,
    request_body_bytes: null,
    request_meta: { requested_model: 'gpt-4o' },
    payload_summary: 'payload withheld (redacted — only routing metadata is stored)',
    classifier_output: {
      task_type: 'coding',
      complexity: 'high',
      confidence: 0.91,
      decided_by: 'rules',
      rules_confidence: 0.91,
      matched_dimensions: ['has_code_fence'],
      constraints: { require_tools: true },
    },
    eval_triggered: false,
    eval_cache_hit: null,
    eval_model: null,
    eval_latency_ms: null,
    eval_fallback_reason: null,
    matched_policy: 'policy_x',
    policy_reason: null,
    lane_candidates: ['premium', 'balanced'],
    provider_attempts: [
      {
        model: 'claude-x',
        provider: 'anthropic',
        provider_model: 'claude-x',
        serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
        outcome: 'success',
        latency_ms: 340,
        error_detail: null,
      },
    ],
    response_meta: { model_alias: 'claude-x' },
    error: null,
    cost_breakdown: {
      routing_usd: 0.0001,
      eval_usd: 0.0002,
      completion_usd: 0.01,
      total_usd: 0.0103,
    },
    usage: {
      measurement: 'reported',
      input: 1200,
      output: 340,
      cached: 800,
      cacheCreation: 64,
      nonCached: 400,
      total: 1540,
    },
    tps: 200,
    generation_ms: 1700,
    ttfb_ms: 460,
    ...overrides,
  };
}

describe('requests detail page', () => {
  beforeEach(() => {
    getRequest.mockReset();
    getRequestPayload.mockReset();
    getRequestPayloadMeta.mockReset();
    getRequestPayloadPart.mockReset();
    replayRequest.mockReset();
  });

  it('leaves the way back to the header breadcrumb (no in-page back link)', () => {
    // The parent crumb ("Requests ›") is rendered by the shell from the loader's backTo,
    // with the same ?from= destination — see layout-sidebar.test.ts and lib/shell.test.ts.
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: false },
        requestId: 'tr_1',
        backTo: '/requests?status=error&page=2',
      },
    });
    expect(screen.queryByTestId('back-to-requests')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Request trail' })).toBeInTheDocument();
  });

  it('uses request_id for Replay while keeping the client trace visible and copyable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    replayRequest.mockResolvedValue({ trace_id: 'req_replay_new' });
    render(DetailPage, {
      data: {
        detail: detail({ request_id: 'req_internal_1', trace_id: 'client_shared_trace' }),
        payload: {
          captured: true,
          exact: true,
          request: { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
        },
        requestId: 'req_internal_1',
      },
    });

    expect(screen.getByText('client_shared_trace')).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('copy-trace'));
    expect(writeText).toHaveBeenCalledWith('client_shared_trace');
    await fireEvent.click(screen.getByTestId('retry-request'));
    await fireEvent.click(screen.getByTestId('retry-send'));
    await vi.waitFor(() =>
      expect(replayRequest).toHaveBeenCalledWith(
        'req_internal_1',
        expect.any(Object),
        expect.any(AbortSignal),
      ),
    );
  });

  it('renders the decision chain, cost breakdown (incl. eval) and a not-recorded notice when capture is off', () => {
    render(DetailPage, {
      data: { detail: detail(), payload: { captured: false }, requestId: 'tr_1' },
    });
    // Decision chain present.
    expect(screen.getByTestId('chain-classifier')).toBeInTheDocument();
    expect(screen.getByTestId('chain-lanes')).toBeInTheDocument();
    expect(screen.getByTestId('chain-attempts')).toBeInTheDocument();
    // Cost breakdown shows all four parts, including eval self-cost.
    const cost = screen.getByTestId('cost-breakdown');
    expect(within(cost).getByTestId('cost-routing')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-eval')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-completion')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-total')).toBeInTheDocument();
    // Capture was off → a clear not-recorded notice instead of the full body.
    expect(screen.getByTestId('payload-summary')).toHaveTextContent(/not recorded/i);
  });

  it('shows the upstream API key name and suffix instead of the routing identity', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          serving_account: {
            provider_id: 'openai',
            account: 'opaque-key@generation',
            kind: 'api_key',
            label: 'OpenAI work · ••••1234',
          },
        }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    expect(summary).toHaveTextContent('Upstream API key');
    expect(summary).toHaveTextContent('OpenAI work · ••••1234');
    expect(summary).not.toHaveTextContent('opaque-key@generation');
    expect(summary).not.toHaveTextContent('Subscription account');
  });

  it('renders the details with identity, routing, the hero latency, and request body size', () => {
    render(DetailPage, {
      data: {
        detail: detail({ latency_ms: 6911, request_body_bytes: 1_572_864 }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    expect(summary).toHaveTextContent('Production backend'); // key name
    expect(summary).toHaveTextContent('helm_live_ab12'); // key prefix (traceability)
    expect(summary).toHaveTextContent('anthropic'); // concrete provider
    expect(summary).toHaveTextContent('claude-team-a'); // concrete subscription account
    expect(summary).toHaveTextContent('gpt-4o'); // requested model
    expect(summary).toHaveTextContent('claude-x'); // served model
    expect(summary).toHaveTextContent('premium'); // lane
    // The latency lives in the hero band, once, not in the details.
    expect(screen.getByTestId('metric-duration')).toHaveTextContent('6.9s');
    expect(within(summary).getByText('Request body')).toBeInTheDocument();
    expect(within(summary).getByTestId('request-body-size')).toHaveTextContent('1.5 MB');
  });

  it('shows a partial stream status and approximate cost/usage provenance on detail', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          status: 'error',
          stream_outcome: 'client_aborted',
          usage: { ...detail().usage, measurement: 'estimated_partial' },
        }),
        payload: { captured: false },
        requestId: 'tr_partial',
      },
    });

    expect(screen.getByTestId('conclusion-bar')).toHaveTextContent(/client disconnected/i);
    expect(screen.getByTestId('cost-completion')).toHaveTextContent('≈$0.01');
    expect(screen.getAllByTestId('usage-measurement').at(-1)).toHaveTextContent(/estimated/i);
  });

  it('falls back to the prefix (and "—") in the summary for an unnamed/legacy record', () => {
    render(DetailPage, {
      data: {
        detail: detail({ key_name: null, key_prefix: null, final_model: null, latency_ms: null }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    // No key name and no prefix → the key cell degrades to the em-dash, never blank
    // and never a fabricated value (Principle 7).
    expect(summary).toHaveTextContent('—');
    expect(summary).not.toHaveTextContent('Production backend');
    expect(within(summary).getByTestId('request-body-size')).toHaveTextContent('—');
  });

  it('renders the throughput facts: true TPS and the generation window (first token is in the hero)', () => {
    render(DetailPage, {
      data: {
        detail: detail({ ttfb_ms: 11_626, generation_ms: 90_000 }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const tp = screen.getByTestId('throughput');
    expect(within(tp).getByTestId('tps')).toHaveTextContent('200 tok/s');
    expect(screen.getByTestId('metric-first-token')).toHaveTextContent('11.6s');
    expect(within(tp).getByTestId('generation-ms')).toHaveTextContent('1.5min');
  });

  it('renders the throughput card as not-measured for a non-streaming request', () => {
    render(DetailPage, {
      data: {
        detail: detail({ tps: null, generation_ms: null, ttfb_ms: null }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const tp = screen.getByTestId('throughput');
    expect(within(tp).getByTestId('tps')).toHaveTextContent('—');
    expect(screen.getByTestId('metric-first-token')).toHaveTextContent('—');
    expect(within(tp).getByTestId('generation-ms')).toHaveTextContent('—');
  });

  it('renders the full captured request and response bodies when capture is on', async () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: true, request: { model: 'auto' }, response: { ok: true } },
        requestId: 'tr_1',
      },
    });
    // The content tabs default to the Conversation; the raw request and the response each
    // have their own tab. Open them to assert the verbatim bodies.
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.getByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    await fireEvent.click(screen.getByTestId('tab-response'));
    expect(screen.getByTestId('response-body')).toHaveTextContent(/"ok": true/);
  });

  it('loads captured bodies lazily from the payload part API', async () => {
    getRequestPayloadPart.mockResolvedValueOnce({
      captured: true,
      part: 'request',
      value: { model: 'auto' },
      created_at: 1234,
    });
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          parts: { request: true, response: false, upstream_request: false },
          created_at: 1234,
        },
        requestId: 'tr_lazy',
      },
    });

    expect(getRequestPayloadPart).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.queryByTestId('request-body')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('load-request-body'));

    expect(await screen.findByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    expect(getRequestPayloadPart).toHaveBeenCalledWith('tr_lazy', 'request');
  });

  it('rebuilds a too-large transcript without duplicating the Session timeline', async () => {
    rebuildSessionTranscript.mockResolvedValueOnce({
      request: { model: 'auto', messages: [{ role: 'user', content: 'question' }] },
      response: { ok: true },
      timeline: [
        {
          recorded_at: '2026-08-10T01:00:00.000Z',
          sequence: 1,
          request: [{ role: 'user', content: 'question' }],
          response: { ok: true },
        },
      ],
    });
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          reason: 'session_recovery_limited',
          browser_recoverable: true,
        },
        requestId: 'tr_big',
      },
    });

    // Not loaded up front — the rebuild button is present, while body controls stay lazy.
    expect(rebuildSessionTranscript).not.toHaveBeenCalled();
    expect(screen.queryByTestId('request-view-raw')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('load-transcript'));
    expect(rebuildSessionTranscript).toHaveBeenCalledWith('tr_big');

    // Client rebuilding changes only where the body came from. The normal Conversation
    // and Raw lenses must remain identical to server-side Session recovery.
    expect(await screen.findByTestId('conversation')).toHaveTextContent('question');
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.getByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    await fireEvent.click(screen.getByTestId('tab-response'));
    expect(screen.getByTestId('response-body')).toHaveTextContent(/"ok": true/);
    expect(screen.queryByTestId('session-timeline')).not.toBeInTheDocument();
  });

  // A 1×1 PNG (bare base64) — the form a generated/input image takes inside a body.
  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('surfaces a generated response image in the Images tab (Response group only)', async () => {
    // The exact Gemini image-gen shape: image buried at
    // candidates[0].content.parts[0].inlineData.data. The overview makes it visible
    // without expanding the JSON tree. Request is text-only → no Request group.
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          request: { contents: [{ role: 'user', parts: [{ text: 'draw a strawberry' }] }] },
          response: {
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } },
            ],
          },
        },
        requestId: 'tr_img',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-images'));
    const overview = screen.getByTestId('media-overview');
    const groups = within(overview).getAllByTestId('media-group');
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveTextContent('Response');
    const img = within(groups[0]).getByRole('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`data:image/png;base64,${PNG_B64}`);
  });

  it('groups SENT and RECEIVED images separately (Request input image + Response image)', async () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          // Anthropic vision input shape: messages[].content[].source.data (base64).
          request: {
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/png', data: PNG_B64 },
                  },
                ],
              },
            ],
          },
          response: {
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } },
            ],
          },
        },
        requestId: 'tr_both',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-images'));
    const groups = within(screen.getByTestId('media-overview')).getAllByTestId('media-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent('Request');
    expect(groups[1]).toHaveTextContent('Response');
  });

  it('hides the Images tab entirely when no body carries an image', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: true, request: { model: 'auto' }, response: { ok: true } },
        requestId: 'tr_noimg',
      },
    });
    expect(screen.queryByTestId('tab-images')).not.toBeInTheDocument();
    expect(screen.queryByTestId('media-overview')).not.toBeInTheDocument();
  });

  it('enables Retry for exact captured protocol bodies and disables it when nothing was captured', () => {
    // Responses (input[]) and Gemini (contents[]) bodies have NO `messages` array —
    // the old gate wrongly disabled Retry for them. The server now recovers the
    // protocol and re-issues natively, so the button is enabled whenever a body was
    // captured (regression: the GPT/Codex requests that were stuck disabled).
    const responses = render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          exact: true,
          request: { model: 'gpt-5.5', input: 'hi' },
          response: {},
        },
        requestId: 'tr_resp',
      },
    });
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
    responses.unmount();

    const gemini = render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          exact: true,
          request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
          response: {},
        },
        requestId: 'tr_gem',
      },
    });
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
    gemini.unmount();

    // Capture off → no body to re-issue → the button stays disabled.
    render(DetailPage, {
      data: { detail: detail(), payload: { captured: false }, requestId: 'tr_off' },
    });
    expect(screen.getByTestId('retry-request')).toBeDisabled();
  });

  it('marks a session-recovered request as non-exact and keeps Retry disabled', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          source: 'session',
          exact: false,
          fidelity: 'semantic',
          request: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
          response: null,
          upstream_request: null,
        },
        requestId: 'tr_session',
      },
    });

    expect(screen.getByTestId('session-recovery-warning')).toBeInTheDocument();
    expect(screen.getByTestId('retry-request')).toBeDisabled();
  });

  it('offers a client-side transcript rebuild when Session recovery exceeds the server limit', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_recovery_limited',
          browser_recoverable: true,
        },
        requestId: 'tr_session_limited',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is too large to rebuild on the server.',
    );
    // The server-side payload-part buttons stay absent (nothing captured); the
    // client-side transcript rebuild button is offered instead.
    expect(screen.queryByTestId('load-conversation')).not.toBeInTheDocument();
    expect(screen.queryByTestId('load-request-body')).not.toBeInTheDocument();
    expect(screen.getByTestId('load-transcript')).toBeInTheDocument();
  });

  it('hides transcript loading when the browser cannot safely page the recorded Session', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_recovery_limited',
          browser_recoverable: false,
        },
        requestId: 'tr_session_browser_limited',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is too large to rebuild on the server.',
    );
    expect(screen.queryByTestId('load-transcript')).not.toBeInTheDocument();
  });

  it('hides transcript loading when the recorded Session is unavailable', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_unavailable',
        },
        requestId: 'tr_session_unavailable',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is unavailable or has been cleaned up.',
    );
    expect(screen.queryByTestId('load-transcript')).not.toBeInTheDocument();
  });

  it('surfaces a structured error with class, status, redacted message and redacted provider_raw', async () => {
    render(DetailPage, {
      data: {
        detail: detail({
          status_is_error_marker: undefined,
          error: {
            error_class: 'all_providers_failed',
            upstream_status: 502,
            message: 'all providers failed',
            provider_raw: null,
          },
        } as Partial<RequestDetail>),
        payload: { captured: false },
        requestId: 'tr_err',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-response'));
    const err = screen.getByTestId('request-error');
    expect(err).toHaveTextContent('All providers failed');
    expect(err).toHaveTextContent('502');
    expect(err).toHaveTextContent(/all providers failed/);
    // trace_id is copyable.
    expect(screen.getByTestId('copy-trace')).toBeInTheDocument();
  });

  it('shows an in-stream failure without inventing HTTP 0 or claiming every attempt failed', async () => {
    render(DetailPage, {
      data: {
        detail: detail({
          error: {
            error_class: 'upstream_error',
            upstream_status: null,
            message: 'The prompt is invalid.',
            provider_raw: { error: { code: 'invalid_prompt' } },
          },
        }),
        payload: { captured: false },
        requestId: 'tr_stream_err',
      },
    });

    await fireEvent.click(screen.getByTestId('tab-response'));
    const err = screen.getByTestId('request-error');
    expect(err).toHaveTextContent('The prompt is invalid.');
    expect(err).toHaveTextContent('Provider HTTP status: —');
    expect(err).not.toHaveTextContent('Provider HTTP status: 0');
    expect(err).not.toHaveTextContent('all attempts');
  });

  it('shows reasoning effort metadata when full payload capture is off', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          reasoning_effort: 'xhigh',
          request_meta: {
            requested_model: 'gpt-4o',
            reasoning_effort: 'xhigh',
            policy_reason: null,
          },
        }),
        payload: { captured: false },
        requestId: 'tr_reasoning',
      },
    });

    expect(screen.getByText('Reasoning effort')).toBeInTheDocument();
    expect(screen.getByTestId('reasoning-effort')).toHaveTextContent('Extra high');
    expect(screen.getByTestId('payload-summary')).toBeInTheDocument();
  });

  it('shows a friendly error state when the trace cannot be loaded (no white screen)', () => {
    render(DetailPage, {
      data: {
        detail: null,
        payload: { captured: false },
        requestId: 'missing',
        loadError: 'not found',
      },
    });
    expect(screen.getByTestId('detail-error')).toBeInTheDocument();
  });
});

describe('requests detail loader (payload fails open, detail is fatal)', () => {
  // The loader only reads params.traceId + url.searchParams — a minimal stub is enough.
  // `PageLoad` widens the return to `void | …`; narrow it back to the real object shape.
  async function runLoad(
    traceId: string,
  ): Promise<Exclude<Awaited<ReturnType<typeof loadDetail>>, void>> {
    const event = {
      params: { traceId },
      url: new URL(`http://localhost/requests/${traceId}`),
    } as unknown as Parameters<typeof loadDetail>[0];
    return (await loadDetail(event)) as Exclude<Awaited<ReturnType<typeof loadDetail>>, void>;
  }

  beforeEach(() => {
    getRequest.mockReset();
    getRequestPayload.mockReset();
    getRequestPayloadMeta.mockReset();
    getRequestPayloadPart.mockReset();
  });

  it('still returns the detail when the payload fetch fails — a body error must not sink the page', async () => {
    getRequest.mockResolvedValue(detail());
    getRequestPayloadMeta.mockRejectedValue(new Error('payload timeout'));
    const data = await runLoad('tr_1');
    // The decision trail renders; the payload merely fails open to "not captured".
    expect(data.detail).not.toBeNull();
    expect(data.payload).toEqual({ captured: false });
    expect(data.loadError).toBeUndefined();
    expect(data.requestId).toBe('tr_1');
    expect('traceId' in data).toBe(false);
    expect(getRequestPayload).not.toHaveBeenCalled();
  });

  it('surfaces a retryable error state only when the detail itself fails', async () => {
    getRequest.mockRejectedValue(new Error('not found'));
    getRequestPayloadMeta.mockResolvedValue({ captured: false });
    const data = await runLoad('missing');
    expect(data.detail).toBeNull();
    expect(data.loadError).toBe('not found');
  });
});

describe('safeBackTo (Back-link open-redirect guard)', () => {
  it('keeps a same-app relative path verbatim (filters survive)', () => {
    expect(safeBackTo('/requests?status=error&page=2', '/requests')).toBe(
      '/requests?status=error&page=2',
    );
    expect(safeBackTo('/keys/k1?range=7d', '/requests')).toBe('/keys/k1?range=7d');
  });

  it('falls back for missing / scheme / protocol-relative / backslash targets', () => {
    for (const bad of [null, '', '//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:1']) {
      expect(safeBackTo(bad, '/requests')).toBe('/requests');
    }
  });
});

describe('request detail route module', () => {
  it('exports only SvelteKit-valid names (a stray export 500s the page at runtime)', async () => {
    const mod = await import('./[traceId]/+page.js');
    const valid = new Set([
      'load',
      'prerender',
      'csr',
      'ssr',
      'trailingSlash',
      'config',
      'entries',
    ]);
    expect(Object.keys(mod).filter((k) => !valid.has(k) && !k.startsWith('_'))).toEqual([]);
  });
});
