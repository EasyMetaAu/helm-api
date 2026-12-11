import type { TelemetryStore } from "@helm/core";
import { StatsQuerySchema, TraceUsageQuerySchema } from "@helm/shared";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnv } from "../app.js";

export interface UsageStatsRouteDeps {
  telemetry: Pick<TelemetryStore, "aggregate" | "aggregateByTrace">;
  now?: () => number;
}

export function registerUsageStatsRoute(app: Hono<AppEnv>, deps: UsageStatsRouteDeps): void {
  app.get("/v1/usage/stats", async (c) => {
    const q = StatsQuerySchema.parse(c.req.query());
    const identity = c.get("identity");
    const end = q.end ?? deps.now?.() ?? Date.now();
    const start = q.start ?? 0;
    const agg = await deps.telemetry.aggregate(
      start,
      end,
      q.bucket,
      q.tzOffsetMinutes,
      identity.keyId,
    );
    const totals = agg.totals;
    const promptTokens = totals.promptTokens;
    const completionTokens = totals.completionTokens;

    return c.json(
      {
        object: "usage_stats",
        api_key_id: identity.keyId,
        range: {
          start_ms: start,
          end_ms: end,
          bucket: q.bucket,
          tz_offset_minutes: q.tzOffsetMinutes,
        },
        totals: {
          requests: totals.requests,
          ok_count: totals.okCount,
          error_count: totals.errorCount,
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
          cached_tokens: totals.cachedTokens,
          cache_creation_tokens: totals.cacheCreationTokens,
          cost_usd: totals.totalCostUsd ?? 0,
        },
      },
      200,
    );
  });

  const path = "/v1/usage/by-trace";
  const windowMs = 90 * 86_400_000;
  async function byTrace(c: Context<AppEnv>, input: unknown) {
    const parsed = TraceUsageQuerySchema.safeParse(input);
    if (!parsed.success) return c.json({ error: "Invalid trace usage query" }, 400);
    const { trace_ids, since, until } = parsed.data;
    const now = deps.now?.() ?? Date.now();
    const end = until ? Date.parse(until) : now + 1;
    const start = since ? Date.parse(since) : end - windowMs;
    if (start >= end || end - start > windowMs) {
      return c.json({ error: "Expected a positive window of at most 90 days" }, 400);
    }
    const results = await deps.telemetry.aggregateByTrace(
      c.get("identity").keyId,
      [...new Set(trace_ids)],
      start,
      end,
    );
    c.header("Cache-Control", "no-store");
    return c.json({ results, generated_at: new Date(now).toISOString() });
  }
  app.get(path, (c) => {
    const { trace_id, ...bounds } = c.req.query();
    return byTrace(c, {
      ...bounds,
      trace_ids: c.req.queries("trace_id")?.length === 1 ? [trace_id] : [],
    });
  });
  app.post(
    path,
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) => c.json({ error: "Trace batch too large" }, 400),
    }),
    async (c) => byTrace(c, await c.req.json<unknown>().catch(() => null)),
  );
}
