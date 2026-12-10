import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createAnthropicClient } from "./anthropic.js";
import { anthropicOAuthProvider, refreshAnthropicToken } from "./oauth/anthropic.js";
import { createOAuthPoolClient } from "./oauth/pool.js";
import { UpstreamError } from "./openai.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const request = (account: string = A) => ({
  model: "claude-test",
  max_tokens: 32,
  messages: [{ role: "user", content: "hello" }],
  metadata: {
    user_id: JSON.stringify({ account_uuid: account, device_id: "device", session_id: "session" }),
  },
});
const response = () =>
  Response.json({
    id: "m",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  });

describe("Anthropic authenticated account boundary", () => {
  it("preserves a matching source identity through translation", async () => {
    const source = request();
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).metadata).toEqual(source.metadata);
      return response();
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        currentMetadata: () => ({ anthropicAccountUuid: A }),
        metadataUserId: JSON.stringify({ account_uuid: "", device_id: "gateway-device" }),
      },
      fetch: fetcher,
    });
    await client.chatCompletion(source);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not erase explicit account assertions through OAuth translation", async () => {
    const fetcher = vi.fn(async () => response());
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        currentMetadata: () => ({ anthropicAccountUuid: B }),
      },
      fetch: fetcher,
    });
    await expect(client.chatCompletion(request())).rejects.toMatchObject({
      name: "AnthropicIdentityError",
    });
    await expect(
      (async () => {
        for await (const _ of client.chatCompletionStream(request())) {
        }
      })(),
    ).rejects.toMatchObject({ name: "AnthropicIdentityError" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("retains token account.uuid separately from organization.uuid", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        access_token: "a",
        refresh_token: "r",
        expires_in: 3600,
        account: { uuid: A },
        organization: { uuid: B },
      }),
    );
    expect(await refreshAnthropicToken("r", fetcher)).toMatchObject({ anthropicAccountUuid: A });
  });

  it("preserves verified identity when refresh omits it; rejects changed identity", async () => {
    const previous = { access: "a", refresh: "r", expires: 0, anthropicAccountUuid: A };
    const refresh = (account?: { uuid: string }) =>
      vi.fn(async () =>
        Response.json({ access_token: "new-a", refresh_token: "new-r", expires_in: 3600, account }),
      );
    expect(await anthropicOAuthProvider.refreshToken(previous, refresh())).toMatchObject({
      anthropicAccountUuid: A,
    });
    await expect(
      anthropicOAuthProvider.refreshToken(previous, refresh({ uuid: B })),
    ).rejects.toThrow(/identity changed/);
    await expect(
      anthropicOAuthProvider.refreshToken(previous, refresh({ uuid: "invalid" })),
    ).rejects.toThrow();
  });

  it.each([
    B,
    undefined,
    "invalid",
  ])("rejects asserted account against credential %s before dispatch", async (uuid) => {
    const fetcher = vi.fn(async () => response());
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        currentMetadata: () => ({ anthropicAccountUuid: uuid }),
      },
      fetch: fetcher,
    });
    await expect(client.nativePassthrough?.(request())).rejects.toMatchObject({
      name: "AnthropicIdentityError",
    });
    await expect(client.countTokens?.(request())).rejects.toMatchObject({
      name: "AnthropicIdentityError",
    });
    await expect(
      (async () => {
        for await (const _ of client.nativePassthroughStream?.(request()) ?? []) {
          /* consume */
        }
      })(),
    ).rejects.toMatchObject({ name: "AnthropicIdentityError" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("checks identity after lazy auth loading and preserves matching raw bytes", async () => {
    let uuid: string | undefined;
    const body = request();
    const raw = JSON.stringify(body, null, 2);
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(init?.body).toBe(raw);
      return response();
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => {
          uuid = A;
          return "Bearer test";
        },
        currentMetadata: () => ({ anthropicAccountUuid: uuid }),
      },
      fetch: fetcher,
    });
    await client.nativePassthrough?.({
      protocol: "anthropic_messages",
      body,
      raw_body: raw,
      headers: {},
      mutations: {},
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "native",
    "translated",
  ])("rechecks %s identity after 401 refresh without sending to the changed account", async (mode) => {
    let calls = 0;
    const fetcher = vi.fn(async () =>
      Response.json(
        { error: { type: "authentication_error", message: "expired" } },
        { status: 401 },
      ),
    );
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => {
          calls++;
          return "Bearer test";
        },
        currentMetadata: () => ({ anthropicAccountUuid: calls === 1 ? A : B }),
        onUnauthorized: () => {},
      },
      fetch: fetcher,
    });
    await expect(
      mode === "native" ? client.nativePassthrough?.(request()) : client.chatCompletion(request()),
    ).rejects.toMatchObject({
      name: "AnthropicIdentityError",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("leaves static API-key and opaque metadata users compatible", async () => {
    const fetcher = vi.fn(async () => response());
    await createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "test" },
      fetch: fetcher,
    }).nativePassthrough?.(request());
    await createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer test" },
      fetch: fetcher,
    }).nativePassthrough?.({ ...request(), metadata: { user_id: "opaque-application-user" } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("selects the asserted account before dispatch and cannot fail over to another UUID", async () => {
    const served: string[] = [];
    let fail = false;
    const members = [B, A].map((uuid) => ({
      account: uuid,
      priority: 50,
      schedulable: true,
      anthropicAccountUuid: uuid,
      client: {
        nativeProtocolProfile: "anthropic_messages" as const,
        chatCompletion: async () => {
          served.push(uuid);
          if (fail) throw new UpstreamError("upstream_error", "busy", null, 429);
          return {};
        },
        chatCompletionStream: async function* () {
          served.push(uuid);
          yield await Promise.reject(new UpstreamError("upstream_error", "busy", null, 503));
        },
        nativePassthrough: async () => {
          served.push(uuid);
          if (fail) throw new UpstreamError("upstream_error", "busy", null, 429);
          return {};
        },
        nativePassthroughStream: async function* () {
          served.push(uuid);
          yield await Promise.reject(new UpstreamError("upstream_error", "busy", null, 503));
        },
      },
    }));
    const pool = createOAuthPoolClient({ members, now: () => 1 });
    await pool.nativePassthrough?.(request());
    fail = true;
    await expect(pool.nativePassthrough?.(request())).rejects.toBeDefined();
    expect(served).toEqual([A, A]);
    const fresh = createOAuthPoolClient({
      members: members.map((m) => ({ ...m, usageLimitedUntilMs: null })),
      now: () => 1,
    });
    await expect(
      (async () => {
        for await (const _ of fresh.nativePassthroughStream?.(request()) ?? []) {
        }
      })(),
    ).rejects.toBeDefined();
    expect(served).toEqual([A, A, A]);
    await expect(
      pool.nativePassthrough?.(request("33333333-3333-4333-8333-333333333333")),
    ).rejects.toMatchObject({ name: "AnthropicIdentityError" });
    const translated = createOAuthPoolClient({
      members: members.map((m) => ({ ...m, usageLimitedUntilMs: null })),
      now: () => 1,
    });
    await expect(translated.chatCompletion(request())).rejects.toBeDefined();
    const translatedStream = createOAuthPoolClient({
      members: members.map((m) => ({ ...m, usageLimitedUntilMs: null })),
      now: () => 1,
    });
    await expect(
      (async () => {
        for await (const _ of translatedStream.chatCompletionStream(request())) {
        }
      })(),
    ).rejects.toBeDefined();
    expect(served).toEqual([A, A, A, A, A]);
  });
});

describe("Anthropic adapter header semantics", () => {
  it("does not invent Stainless SDK version, OS, retry or timeout metadata", async () => {
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect([...headers.keys()].filter((h) => h.startsWith("x-stainless-"))).toEqual([]);
      return response();
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        timeoutMs: 1234,
      },
      fetch: fetcher,
    });
    await client.chatCompletion({
      model: "claude-test",
      messages: [{ role: "user", content: "hello" }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves actual relay SDK metadata and reviewed optional fields without inventing absent ones", async () => {
    const unreviewedMemoryAndFileFields = [
      // New in Claude Code 2.1.341 (remote worker / memory string pool): not Messages identity.
      "x-claude-code-memory-binding",
      "x-claude-code-memory-asked-from",
      "x-tfs-fedauthredirect",
      "x-ms-continuationtoken",
      "x-next-page",
      "anthropic-ratelimit-unified-overage-group",
      "x-amz-signature",
      "x-served-file-picture-pages",
      "x-takes-edits",
      "x-cc-thread-turn",
      "x-ccr-tool-container-look-only",
      "x-ccr-tool-container-repo-wait",
      "x-ccr-tool-container-setup-cause",
      "x-served-file-delete-requested",
      "x-toolbox-error-code",
      "anthropic-ratelimit-unified-slow-",
      "x-ccr-file-ref-path",
      "x-ccr-keep-under-mcp-lock",
      "x-ccr-under-mcp-lock",
      "x-ccs-sealed-request-token",
      "anthropic-ratelimit-requests-remaining",
      "anthropic-ratelimit-tokens-reset",
      "x-anthropic-attachment-refill",
      "x-ccr-relay-refusal",
      "x-ccr-tool-container-large-tools",
      "x-comparison-fork-ticket",
      "x-ccr-installed-mods-marked",
      "x-ccr-notices",
      "x-ccs-start-ticket",
      "x-ccr-file-save",
      "x-asks-for-saves",
      "x-claude-code-upload-ahead",
      "x-ccr-shared-tool-request",
      "x-forwarded-server",
      "x-host",
      "x-http-host-override",
      "x-original-host",
      "x-goog-api-key",
      "x-memory-chat-byte-budget",
      "x-memory-filters-held",
      "x-memory-held",
      "x-memory-holds-laid-files",
      "x-memory-inject-models",
      "x-memory-inject-wait-ms",
      "x-memory-cleared-at",
      "x-memory-laid-files-models",
      "x-memory-pick-pending-for",
      "x-memory-reads-prefetched",
      "x-memory-takes-provisional",
      "x-served-file-from-connector",
      "x-served-file-original",
      "x-served-file-uploaded-by-caller",
    ];
    const fields = {
      "anthropic-version": "future-version",
      "anthropic-beta": "future-beta,oauth-2025-04-20",
      "x-app": "cli-bg",
      "x-stainless-package-version": "0.128.0",
      "x-stainless-os": "MacOS",
      "x-claude-code-prompt-id": A,
      "x-claude-code-request-class": "compaction",
      "x-claude-code-agent-type": "custom",
      "x-anthropic-additional-protection": "true",
      "x-client-app": "actual-client",
      "x-claude-code-compaction": "true",
      "x-claude-code-context-compacted": "true",
      "x-claude-code-prev-tool-durations": "1",
    };
    const system = [
      {
        type: "text",
        text: "x-anthropic-billing-header: cc_version=2.1.304.test; cc_entrypoint=cli; cc_gateway=env; cc_project=test-project; cc_project_src=git;",
      },
    ];
    const review = JSON.parse(readFileSync("config/claude-protocol-review.json", "utf8")) as {
      reviewedHeaders: string[];
    };
    expect(review.reviewedHeaders.every((name) => name in fields)).toBe(true);
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      for (const [key, value] of Object.entries(fields)) expect(headers.get(key), key).toBe(value);
      expect(headers.get("x-unrelated-token")).toBeNull();
      expect(headers.get("x-claude-code-wiggly-dove")).toBeNull();
      expect(headers.get("x-claude-code-upload-lane")).toBeNull();
      for (const name of [
        ...unreviewedMemoryAndFileFields,
        "x-claude-code-route-final-answer",
        "x-claude-code-sandy-plover",
        "x-cowork-enrollment",
        "x-ccr-upload-attempt",
        "x-ccr-ticket-rev",
        "x-ccr-ticket-session",
        "x-ccr-ticket-seq",
        "x-ccr-ticket-mcp",
        "x-ccr-sse-long-poll-seconds",
        "x-served-file-page-count",
        "x-amzn-bedrock-trace",
        "x-gateway-upstream-cloud-request-id",
        "x-ssr-client-ip",
        "x-ssr-client-ip-sig",
        "x-self-hosted-runner-capabilities",
        "x-tunnel-peer",
        "x-mcp-features",
        "x-download-token",
        "x-mcp-error-code",
        "x-ccr-tool-container-restart",
        "x-ccr-tool-container-stops-soon",
        "x-claude-code-hook-deny",
        "x-ccr-connector-download",
        "x-ccr-tool-container-call-owed",
        "x-claude-1p-request-class",
        "x-claude-code-auxiliary-type",
        "x-claude-remote-chat-conversation-uuid",
        "x-memory-reason",
        "anthropic-client-os",
      ]) {
        expect(headers.get(name), name).toBeNull();
      }
      expect(headers.get("cookie")).toBeNull();
      expect(headers.get("x-claude-remote-container-id")).toBeNull();
      expect(JSON.parse(String(init?.body)).system).toEqual(system);
      return response();
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://relay.example.test", apiKey: "test" },
      fetch: fetcher,
    });
    await client.nativePassthrough?.({
      protocol: "anthropic_messages",
      body: { ...request(), system },
      headers: {
        ...fields,
        ...Object.fromEntries(
          unreviewedMemoryAndFileFields.map((name) => [name, "private-client-value"]),
        ),
        "x-unrelated-token": "secret",
        "x-claude-code-wiggly-dove": "opaque-client-value",
        "x-claude-code-upload-lane": "private-upload-route",
        "x-claude-code-route-final-answer": "private-route",
        "x-claude-code-sandy-plover": '[{"name":"private-tool"}]',
        "x-cowork-enrollment": "private-enrollment",
        "x-ccr-upload-attempt": "private-attempt",
        "x-ccr-ticket-rev": "private-revision",
        "x-ccr-ticket-session": "private-session",
        "x-ccr-ticket-seq": "private-sequence",
        "x-ccr-ticket-mcp": "private-mcp-ticket",
        "x-ccr-sse-long-poll-seconds": "30",
        "x-served-file-page-count": "2",
        "x-amzn-bedrock-trace": "private-guardrail-trace",
        "x-gateway-upstream-cloud-request-id": "private-request",
        "x-ssr-client-ip": "192.0.2.1",
        "x-ssr-client-ip-sig": "private-signature",
        "x-self-hosted-runner-capabilities": "private-capability",
        "x-tunnel-peer": "tool-server",
        "x-mcp-features": "private-feature",
        "x-download-token": "private-download-token",
        "x-ccr-tool-container-stops-soon": "1",
        "x-claude-code-hook-deny": "local-hook-marker",
        "x-ccr-connector-download": "private-download-context",
        "x-ccr-tool-container-call-owed": "1",
        "x-claude-1p-request-class": "auxiliary",
        "x-claude-code-auxiliary-type": "memory_save",
        "x-claude-remote-chat-conversation-uuid": "private-conversation",
        "x-memory-reason": "private-memory-state",
        "x-mcp-error-code": "private-mcp-error",
        "x-ccr-tool-container-restart": "private-container-state",
        "anthropic-client-os": "private-platform",
        cookie: "secret",
        "x-claude-remote-container-id": "private",
      },
      mutations: {},
    });
  });
});
