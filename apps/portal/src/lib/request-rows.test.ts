import { describe, expect, it } from "vitest";
import type { PortalRequestRow } from "./api/portal";
import { portalRequestsContext, toPortalRequestRow } from "./request-rows";

function row(overrides: Partial<PortalRequestRow> = {}): PortalRequestRow {
  return {
    request_id: "req_0123456789abcdef",
    trace_id: "trace_1",
    created_at: Date.parse("2026-12-23T00:55:12Z"),
    requested_model: "gpt-astra",
    served_model: "openai-codex/gpt-6.3-astra",
    lane: "gpt-astra",
    status: "ok",
    error_reason: null,
    latency_ms: 3000,
    cost_usd: 0.0244,
    usage: {
      prompt_tokens: 29_100,
      completion_tokens: 292,
      cached_tokens: 29_000,
      cache_creation_tokens: null,
    },
    requested_reasoning_effort: "high",
    reasoning_effort: "high",
    generation_ms: 5000,
    tps: 51.6,
    ttfb_ms: 800,
    attempts: [],
    decided_by: "default",
    fallback_count: 0,
    stream_outcome: "completed",
    partial: false,
    serving_provider: "openai-codex",
    session_ref: "01a29eaa-50fd-7153-9d43-55ae7f97e42c",
    session_label: null,
    client_kind: "codex",
    ...overrides,
  };
}

const identity = (key: string) => key;

describe("toPortalRequestRow", () => {
  it("names the recognised client as who, with its own logo", () => {
    const mapped = toPortalRequestRow(row());
    expect(mapped.who).toEqual({
      name: "Codex",
      icon: "codex",
      clientKind: "codex",
    });
  });

  it("shows no one for a client the gateway could not recognise", () => {
    expect(toPortalRequestRow(row({ client_kind: "unknown" })).who).toBeNull();
    expect(toPortalRequestRow(row({ client_kind: null })).who).toBeNull();
    expect(toPortalRequestRow(row({ client_kind: undefined })).who).toBeNull();
  });

  it("never carries a key id or a real upstream account", () => {
    const mapped = toPortalRequestRow(row());
    expect(mapped.keyId).toBeNull();
    expect(mapped.accountLabel).toBeNull();
  });

  it("keeps the session reference for the detail page and the tooltip, never as a label of its own", () => {
    expect(toPortalRequestRow(row()).session).toEqual({
      ref: "01a29eaa-50fd-7153-9d43-55ae7f97e42c",
      label: "01a29eaa-50fd-7153-9d43-55ae7f97e42c",
    });
    expect(
      toPortalRequestRow(row({ session_label: "Support case 42" })).session
        ?.label,
    ).toBe("Support case 42");
    expect(toPortalRequestRow(row({ session_ref: null })).session).toBeNull();
  });

  it("treats a partial stream as a partial stream and a plain failure as not served", () => {
    const partial = toPortalRequestRow(
      row({ status: "error", partial: true, stream_outcome: "incomplete" }),
    );
    expect(partial.streamOutcome).toBe("incomplete");
    const failed = toPortalRequestRow(
      row({ status: "error", stream_outcome: null, error_reason: "timeout" }),
    );
    expect(failed.streamOutcome).toBeNull();
    expect(failed.errorClass).toBe("timeout");
  });

  it("derives the token view and the cost without recomputing them", () => {
    const mapped = toPortalRequestRow(row());
    expect(mapped.usage).toMatchObject({
      input: 29_100,
      output: 292,
      cached: 29_000,
      nonCached: 100,
      estimated: false,
    });
    expect(mapped.costUsd).toBe(0.0244);
    expect(mapped.latencyMs).toBe(3000);
    expect(mapped.id).toBe("req_0123456789abcdef");
  });
});

describe("portalRequestsContext", () => {
  it("prints figures with the same formatters as the admin rows", () => {
    const ctx = portalRequestsContext(identity, "en");
    expect(ctx.formatCost(0.0244)).toBe("$0.0244");
    expect(ctx.formatCost(null)).toBe("—");
    expect(ctx.formatDuration(3000)).toBe("3s");
    expect(ctx.formatTokens(29_100)).toBe("29.1K");
    expect(ctx.shortId("req_0123456789abcdef")).toBe("req_0123…cdef");
  });

  it("wraps throughput with the localized unit and labels recorded values", () => {
    const ctx = portalRequestsContext(
      (key, vars) => key.replace("{value}", String(vars?.value ?? "")),
      "en",
    );
    expect(ctx.formatTps(51.6)).toBe("51.6 tok/s");
    expect(ctx.label("decidedBy", "default")).toBe("default");
    expect(ctx.label("error", "timeout").length).toBeGreaterThan(0);
  });
});
