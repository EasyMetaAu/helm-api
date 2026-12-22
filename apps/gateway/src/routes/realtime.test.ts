import { type ProviderClient, type RealtimeCallResult, UpstreamError } from "@helm/core";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import type { ConcurrencyGatePort } from "../middleware/concurrency.js";
import { relayClientIdentityMiddleware } from "../middleware/relay-client-identity.js";
import { traceIdMiddleware } from "../middleware/trace-id.js";
import { createRealtimeCallRegistry } from "../realtime-call-registry.js";
import { registerRealtimeRoutes } from "./realtime.js";

function multipart(session: Record<string, unknown>): FormData {
  const body = new FormData();
  body.set("sdp", new Blob(["v=offer\r\n"], { type: "application/sdp" }), "sdp");
  body.set(
    "session",
    new Blob([JSON.stringify(session)], { type: "application/json" }),
    "session.json",
  );
  return body;
}

function setup(
  blockedModels: string[] = [],
  concurrencyGate?: ConcurrencyGatePort,
  weeklyBudget = false,
) {
  const sideband = {
    url: "wss://upstream.test/v1/realtime?call_id=rtc_1",
    headers: async () => ({ Authorization: "Bearer upstream" }),
  };
  const realtimeCall = vi.fn().mockResolvedValue({
    status: 201,
    sdp: "v=answer\r\n",
    contentType: "application/sdp",
    location: "/v1/realtime/calls/rtc_1",
    callId: "rtc_1",
    sideband,
  } satisfies RealtimeCallResult);
  const client = { realtimeCall } as unknown as ProviderClient;
  const registry = createRealtimeCallRegistry();
  const app = new Hono<AppEnv>();
  app.use("*", traceIdMiddleware());
  app.use("*", relayClientIdentityMiddleware());
  const recordError = vi.fn();
  registerRealtimeRoutes(app, {
    auth: {
      resolve: async (credential) =>
        credential === "helm-key"
          ? {
              keyId: "key-1",
              blockedModels,
              budget: weeklyBudget
                ? {
                    requests: null,
                    tokens: 100,
                    spendUsd: null,
                    windowSeconds: null,
                    weeklyAnchor: "2026-11-08T16:00:00Z",
                    behavior: "reject" as const,
                    degradeLane: null,
                  }
                : undefined,
            }
          : null,
    },
    resolve: (model) =>
      model === "gpt-realtime-1.5"
        ? { client, providerModel: model, alias: `openai-codex/${model}` }
        : model === "gpt-live-1-boulder-alpha"
          ? { client, providerModel: model, alias: `openai-codex/${model}` }
          : null,
    registry,
    recordError,
    concurrencyGate,
  });
  return { app, realtimeCall, registry, sideband, recordError };
}

describe("registerRealtimeRoutes", () => {
  it("creates a V1/V2 call, forwards allowed metadata, and binds its sideband", async () => {
    const { app, realtimeCall, registry, sideband } = setup();
    const response = await app.request("/v1/realtime/calls?intent=quicksilver&architecture=avas", {
      method: "POST",
      headers: {
        Authorization: "Bearer helm-key",
        "openai-alpha": "quicksilver=v1",
        "x-oai-attestation": "v1.test-attestation",
        "x-session-id": "sess-1",
        "x-secret": "do-not-forward",
      },
      body: multipart({ model: "gpt-realtime-1.5", type: "quicksilver" }),
    });

    expect(response.status).toBe(201);
    expect(await response.text()).toBe("v=answer\r\n");
    expect(response.headers.get("location")).toBe("/v1/realtime/calls/rtc_1");
    expect(realtimeCall).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "realtime",
        query: "intent=quicksilver&architecture=avas",
        sdp: "v=offer\r\n",
        session: expect.objectContaining({ model: "gpt-realtime-1.5" }),
        headers: {
          "openai-alpha": "quicksilver=v1",
          "x-oai-attestation": "v1.test-attestation",
          "x-session-id": "sess-1",
        },
      }),
      expect.anything(),
    );
    expect(registry.take("rtc_1", "key-1")).toEqual({ ok: true, target: sideband });
  });

  it("maps the Frameless endpoint and rewrites only the provider model", async () => {
    const { app, realtimeCall } = setup();
    const response = await app.request("/v1/live", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key", "openai-alpha": "quicksilver=v2" },
      body: multipart({
        model: "gpt-live-1-boulder-alpha",
        delegation: { type: "client" },
      }),
    });

    expect(response.status).toBe(201);
    expect(realtimeCall).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "live", query: "" }),
      expect.anything(),
    );
  });

  it("rejects an invalid Helm key before calling upstream", async () => {
    const { app, realtimeCall } = setup();
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      body: multipart({ model: "gpt-realtime-1.5" }),
    });
    expect(response.status).toBe(401);
    expect(realtimeCall).not.toHaveBeenCalled();
  });

  it("preserves a deterministic upstream voice-access denial", async () => {
    const { app, realtimeCall } = setup();
    realtimeCall.mockRejectedValue(
      new UpstreamError("upstream_error", "Voice session access denied.", null, 403),
    );
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key" },
      body: multipart({ model: "gpt-realtime-1.5" }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: {
        code: "upstream_error",
        message: "Voice session access denied. [upstream HTTP 403]",
      },
    });
  });

  it("enforces blocked_models against the resolved provider alias", async () => {
    const { app, realtimeCall } = setup(["openai-codex/*"]);
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key" },
      body: multipart({ model: "gpt-realtime-1.5" }),
    });
    expect(response.status).toBe(400);
    expect(realtimeCall).not.toHaveBeenCalled();
  });

  it("fails closed when the distributed concurrency lease store is unavailable", async () => {
    const concurrencyGate: ConcurrencyGatePort = {
      acquire: vi.fn().mockResolvedValue({
        ok: false,
        reason: "unavailable",
        retryAfterSeconds: 5,
      }),
    };
    const { app, realtimeCall } = setup([], concurrencyGate);
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key" },
      body: multipart({ model: "gpt-realtime-1.5" }),
    });

    expect(response.status).toBe(503);
    expect(realtimeCall).not.toHaveBeenCalled();
  });

  it("forwards distributed lease loss through the call-create signal", async () => {
    const controller = new AbortController();
    controller.abort("concurrency_lease_lost");
    const concurrencyGate: ConcurrencyGatePort = {
      acquire: vi.fn().mockResolvedValue({
        ok: true,
        signal: controller.signal,
        release: vi.fn(),
      }),
    };
    const { app, realtimeCall } = setup([], concurrencyGate);
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key" },
      body: multipart({ model: "gpt-realtime-1.5" }),
    });

    expect(response.status).toBe(201);
    const options = realtimeCall.mock.calls[0]?.[1];
    expect(options?.signal?.aborted).toBe(true);
    expect(options?.signal?.reason).toBe("concurrency_lease_lost");
  });
});

describe("Realtime multipart fidelity", () => {
  it.each([
    "extra",
    "sdp",
    "session",
  ])("rejects an unrepresentable extra %s part", async (field) => {
    const { app, realtimeCall } = setup();
    const body = multipart({ model: "gpt-realtime-1.5" });
    body.append(field, "unexpected");
    const response = await app.request("/v1/realtime/calls", {
      method: "POST",
      headers: { Authorization: "Bearer helm-key" },
      body,
    });
    expect(response.status).toBe(400);
    expect(realtimeCall).not.toHaveBeenCalled();
  });
});

it("rejects weekly token-capped realtime sessions before unmetered upstream use", async () => {
  const { app, realtimeCall } = setup([], undefined, true);
  const response = await app.request("/v1/realtime/calls", {
    method: "POST",
    headers: { Authorization: "Bearer helm-key" },
    body: multipart({ model: "gpt-realtime-1.5" }),
  });
  expect(response.status).toBe(422);
  expect(realtimeCall).not.toHaveBeenCalled();
});

it("records realtime HTTP rejection content for the owning key", async () => {
  const { app, realtimeCall, recordError } = setup();
  realtimeCall.mockRejectedValue(
    new UpstreamError(
      "upstream_error",
      "realtime rejected",
      { error: { message: "unsupported session", code: "invalid_session" } },
      400,
    ),
  );
  const response = await app.request("/v1/realtime/calls", {
    method: "POST",
    headers: {
      Authorization: "Bearer helm-key",
      "X-Trace-Id": "rtc-client-trace",
      "User-Agent": "curl/8.7.1",
    },
    body: multipart({ model: "gpt-realtime-1.5" }),
  });
  expect(((await response.json()) as { error: { message: string } }).error.message).toContain(
    "unsupported session",
  );
  const receipt = response.headers.get("X-Helm-Request-Id");
  expect(receipt).toBeTruthy();
  expect(recordError).toHaveBeenCalledWith(
    expect.objectContaining({
      keyId: "key-1",
      requestId: receipt,
      traceId: "rtc-client-trace",
      clientKind: "curl",
      alias: "openai-codex/gpt-realtime-1.5",
      error: expect.objectContaining({
        providerRaw: { error: { message: "unsupported session", code: "invalid_session" } },
        upstreamStatus: 400,
      }),
    }),
  );
});
