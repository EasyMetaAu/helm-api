import type { TraceUsage } from "@helm/shared";
import { type SQL, sql } from "drizzle-orm";

// Both adapters read one indexed telemetry window. Only the trace, billed marker
// and decimal aggregate expressions differ between dialects.
export function traceUsageProjection(trace: SQL<string>, billed: SQL, cost: SQL<string | null>) {
  return {
    trace_id: trace,
    request_count: sql`count(*)`.mapWith(Number),
    cost_usd: cost,
    cost_null_count: sql`count(*) - count(cost_usd)`.mapWith(Number),
    billed_count:
      sql`count(*) filter (where cost_usd is not null and ${billed} is not null)`.mapWith(Number),
    prompt_tokens: sql`coalesce(sum(prompt_tokens), 0)`.mapWith(Number),
    cached_tokens: sql`coalesce(sum(cached_tokens), 0)`.mapWith(Number),
    cache_creation_tokens: sql`coalesce(sum(cache_creation_tokens), 0)`.mapWith(Number),
    completion_tokens: sql`coalesce(sum(completion_tokens), 0)`.mapWith(Number),
    firstMs: sql`min(created_at)`.mapWith(Number),
    lastMs: sql`max(created_at)`.mapWith(Number),
  };
}

type TraceUsageRow = Omit<
  TraceUsage,
  "estimated_count" | "first_at" | "last_at" | "pending_count"
> & {
  firstMs: number;
  lastMs: number;
};

export function traceUsageResults(
  traceIds: readonly string[],
  rows: TraceUsageRow[],
): TraceUsage[] {
  const byTrace = new Map(rows.map((row) => [row.trace_id, row]));
  return [...new Set(traceIds)].map((trace_id) => {
    const row = byTrace.get(trace_id);
    const [whole, fraction = ""] = row?.cost_usd?.split(".") ?? [];
    return {
      trace_id,
      request_count: row?.request_count ?? 0,
      cost_usd:
        whole === undefined ? null : `${whole}.${fraction.replace(/0+$/, "").padEnd(6, "0")}`,
      cost_null_count: row?.cost_null_count ?? 0,
      billed_count: row?.billed_count ?? 0,
      estimated_count: row ? row.request_count - row.cost_null_count - row.billed_count : 0,
      prompt_tokens: row?.prompt_tokens ?? 0,
      cached_tokens: row?.cached_tokens ?? 0,
      cache_creation_tokens: row?.cache_creation_tokens ?? 0,
      completion_tokens: row?.completion_tokens ?? 0,
      first_at: row ? new Date(row.firstMs).toISOString() : null,
      last_at: row ? new Date(row.lastMs).toISOString() : null,
      pending_count: null,
    };
  });
}
