import type { Page } from "@playwright/test";

// A filled portal Overview: the API answers are built here so the page can be measured and
// photographed with every part present (numbers, budget, eight models, requests).

const HOUR = 3_600_000;

export function usageFixture() {
  const now = Date.now();
  const models = Array.from({ length: 8 }, (_, i) => ({
    model: `provider/model-name-${i + 1}`,
    requests: 100 - i * 10,
    prompt_tokens: 900_000 - i * 100_000,
    completion_tokens: 10_000,
    total_tokens: 910_000 - i * 100_000,
    cost_usd: 1.5 - i * 0.1,
  }));
  return {
    object: "usage_stats",
    api_key_id: "k_portal",
    range: { start_ms: now - 24 * HOUR, end_ms: now, bucket: "hour", tz_offset_minutes: 0 },
    totals: {
      requests: 480,
      ok_count: 470,
      error_count: 10,
      prompt_tokens: 4_000_000,
      completion_tokens: 80_000,
      total_tokens: 4_080_000,
      cached_tokens: 3_000_000,
      cache_creation_tokens: 0,
      cost_usd: 12.34,
      avg_latency_ms: 2300,
      avg_tps: 61.2,
      cache_hit_rate: 0.75,
    },
    series: Array.from({ length: 12 }, (_, i) => ({
      bucket_start_ms: now - (12 - i) * HOUR,
      requests: 40,
      prompt_tokens: 300_000 + i * 10_000,
      completion_tokens: 6_000,
      cached_tokens: 200_000,
      cache_creation_tokens: 0,
      cost_usd: 1,
    })),
    by_model: models,
    budget: {
      requests: null,
      tokens: null,
      spend_usd: 50,
      window_seconds: null,
      weekly_anchor: "2026-12-14T00:00:00.000Z",
      current_cycle: {
        period_start: "2026-12-14T00:00:00.000Z",
        resets_at: "2026-12-21T00:00:00.000Z",
        requests: null,
        tokens: null,
        spend_usd: { limit: 50, used: 12.5, remaining: 37.5 },
      },
      behavior: "reject",
    },
  };
}

function requestRow(id: string, status: "ok" | "error") {
  return {
    request_id: id,
    trace_id: `trace-${id}`,
    requested_model: "auto",
    served_model: "provider/model-name-1",
    lane: "balanced",
    status,
    error_reason: status === "error" ? "upstream_rejected" : null,
    latency_ms: 1800,
    cost_usd: 0.02,
    usage: {
      prompt_tokens: 1200,
      completion_tokens: 80,
      cached_tokens: 900,
      cache_creation_tokens: 0,
    },
    requested_reasoning_effort: null,
    reasoning_effort: null,
    generation_ms: 900,
    tps: 55,
    ttfb_ms: 400,
    attempts: [{ outcome: status === "ok" ? "success" : "error", latency_ms: 1800 }],
    created_at: Date.now() - 5 * 60_000,
    decided_by: "default",
    fallback_count: 0,
    stream_outcome: "completed",
    partial: false,
    serving_provider: "provider",
    session_ref: null,
    session_label: null,
  };
}

export async function mockPortal(page: Page, usage: unknown = usageFixture()) {
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_portal_fixture"),
  );
  await page.route("**/portal/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/portal/api/usage/stats**", (route) => route.fulfill({ json: usage }));
  await page.route("**/portal/api/requests**", (route) =>
    route.fulfill({
      json: {
        items: [requestRow("r1", "ok"), requestRow("r2", "error")],
        total: 2,
        page: 1,
        page_size: 8,
      },
    }),
  );
}
