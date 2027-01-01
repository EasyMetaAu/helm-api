import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import { outboundPrivacyMiddleware } from "./outbound-privacy.js";

const secret = `sk-${"y".repeat(30)}`;
describe("privacy across the HTTP inference boundary", () => {
  it.each([
    "/v1/messages",
    "/v1/responses",
    "/v1/chat/completions",
    "/v1beta/models/m:generateContent",
  ])("masks before handlers and restores the %s JSON response", async (path) => {
    const app = new Hono<AppEnv>();
    const upstream = vi.fn();
    app.use("*", outboundPrivacyMiddleware("mask"));
    app.post(path, async (c) => {
      const body = await c.req.json();
      upstream(body);
      return c.json({ text: body.input });
    });
    const response = await app.request(path, {
      method: "POST",
      body: JSON.stringify({ input: secret }),
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBe(200);
    expect(JSON.stringify(upstream.mock.calls)).not.toContain(secret);
    expect(await response.json()).toEqual({ text: secret });
  });
  it("never invokes a handler for unsupported continuation or media paths", async () => {
    const app = new Hono<AppEnv>();
    const upstream = vi.fn();
    app.use("*", outboundPrivacyMiddleware("mask"));
    app.all("*", (c) => {
      upstream();
      return c.json({});
    });
    for (const path of [
      "/v1/responses/compact",
      "/v1/images/generations",
      "/v1/responses/r1",
      "/v1/tts",
      "/v1/3d/generations",
    ]) {
      expect((await app.request(path, { method: "POST", body: "{}" })).status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });
  it("cancels a stalled source before waiting for its generator to finish", async () => {
    const app = new Hono<AppEnv>();
    let cancelled = false;
    app.use("*", outboundPrivacyMiddleware("mask"));
    app.post("/v1/messages", async (c) => {
      await c.req.json();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"safe"}}\n\n',
              ),
            );
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const response = await app.request("/v1/messages", {
      method: "POST",
      body: JSON.stringify({ input: secret }),
    });
    if (!response.body) throw new Error("Missing test response body");
    const reader = response.body.getReader();
    await reader.read();
    const pending = reader.read();
    await reader.cancel();
    await pending;
    expect(cancelled).toBe(true);
  }, 1000);
  it("leaves normal authorization in force", async () => {
    const app = new Hono<AppEnv>();
    const upstream = vi.fn();
    app.use("*", outboundPrivacyMiddleware("mask"));
    app.use("*", async (c) => c.json({ error: "unauthorized" }, 401));
    app.post("/v1/messages", (c) => {
      upstream();
      return c.json({});
    });
    expect(
      (
        await app.request("/v1/messages", {
          method: "POST",
          body: JSON.stringify({ input: secret }),
        })
      ).status,
    ).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });
});

it("round trips signed Claude traffic while isolating sessions, API keys and installations", async () => {
  const app = new Hono<AppEnv>();
  const seen: string[] = [];
  app.use("*", outboundPrivacyMiddleware("mask"));
  app.post("/v1/messages", async (c) => {
    const body = await c.req.json();
    seen.push(body.system);
    return c.json({ content: [{ type: "tool_use", id: "a", input: { path: body.system } }] });
  });
  for (const [key, device, session] of [
    ["a", "one", "same"],
    ["a", "one", "same"],
    ["b", "one", "same"],
    ["a", "two", "same"],
    ["a", "one", "different"],
  ] as const) {
    const response = await app.request("/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key },
      body: JSON.stringify({
        system: "/Users/alice/code",
        metadata: { user_id: JSON.stringify({ device_id: device, session_id: session }) },
        messages: [
          {
            role: "assistant",
            content: [{ type: "thinking", thinking: "ok", signature: "signed" }],
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      content: [{ input: { path: "/Users/alice/code" } }],
    });
  }
  expect(seen[0]).toBe(seen[1]);
  expect(new Set(seen).size).toBe(4);
  expect(seen.join("")).not.toContain("alice");
});

it("audits distinct counts with no originals or aliases", async () => {
  const app = new Hono<AppEnv>();
  const log = vi.fn();
  app.use("*", async (c, next) => {
    c.set("logger", { log });
    c.set("trace_id", "trace");
    await next();
  });
  app.use("*", outboundPrivacyMiddleware("mask"));
  app.post("/v1/messages", async (c) => c.json(await c.req.json()));
  const res = await app.request("/v1/messages", {
    method: "POST",
    body: JSON.stringify({
      system: "/Users/alice/code /Users/alice/other\nHostname: office-mac\npassword=private",
    }),
  });
  expect(res.status).toBe(200);
  expect(log).toHaveBeenCalledWith("info", "privacy.masked", {
    trace_id: "trace",
    categories: { username: 1, hostname: 1, secret: 1 },
  });
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/alice|office-mac|private|zqhp/);
});

it("keeps the same home on the resolved Claude device across sessions, counts and restarts", async () => {
  const { createAnthropicClient, createAnthropicAccountProfileResolver } = await import(
    "@helm/core"
  );
  const store = new Map<string, string>();
  const uuid = "11111111-1111-4111-8111-111111111111";
  const directory = (user: string) => "/home/" + user + "/Projects/Team One/demo";
  const file = (user: string) => directory(user) + "/src/index.ts";
  const send = async (
    session: string | undefined,
    {
      count = false,
      arch = "x64",
      account = uuid,
      tenant = "owner",
      key = 1,
      user = "alice",
    }: {
      user?: string;
      count?: boolean;
      arch?: "x64" | "arm64";
      account?: string;
      tenant?: string;
      key?: number;
    } = {},
  ) => {
    const sample = file(user) + "\nHostname: buildbox\nTimezone: Asia/Shanghai";
    // Recreate the middleware and resolver for each request, sharing only persisted state.
    const app = new Hono<AppEnv>();
    app.use(
      "*",
      outboundPrivacyMiddleware("off", Buffer.alloc(32, key), async () => ({
        mode: "mask",
        contacts: false,
        projects: true,
        terms: [],
      })),
    );
    let sent = "";
    let device = "";
    let ingress = "";
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        currentMetadata: () => ({ anthropicAccountUuid: account }),
        resolveAccountProfile: createAnthropicAccountProfileResolver({
          get: async (k) => store.get(k) ?? null,
          set: async (k, v) => {
            store.set(k, v);
          },
          compareAndSet: async (k, expected, v) => {
            if ((store.get(k) ?? null) !== expected) return false;
            store.set(k, v);
            return true;
          },
        }),
      },
      fetch: async (_url, init) => {
        const wire = JSON.parse(String(init?.body));
        sent = wire.messages[0].content;
        device = JSON.parse(wire.metadata.user_id).device_id;
        return Response.json(
          count
            ? { input_tokens: 3 }
            : {
                id: "m",
                type: "message",
                role: "assistant",
                content: [{ type: "text", text: sent }],
                stop_reason: "end_turn",
                usage: { input_tokens: 1, output_tokens: 1 },
              },
        );
      },
    });
    app.post("*", async (c) => {
      const body = await c.req.json();
      ingress = body.messages[0].content;
      const opts = {
        anthropicIdentityContext: {
          owner: [tenant, "key"] as [string, string],
          requestId: "r",
          sessionId: null,
          platform: { os: "linux" as const, arch },
        },
      };
      if (count) await client.countTokens?.(body, opts);
      else await client.nativePassthrough?.(body, opts);
      return c.json({ content: [{ type: "tool_use", input: { path: sent } }] });
    });
    const res = await app.request(count ? "/v1/messages/count_tokens" : "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": "a" },
      body: JSON.stringify({
        model: "claude-test",
        max_tokens: 8,
        system: " - Primary working directory: " + directory(user),
        metadata: { user_id: JSON.stringify({ device_id: "client", session_id: session }) },
        messages: [{ role: "user", content: sample }],
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ content: [{ input: { path: sample } }] });
    expect(ingress).toMatch(/^\/home\/zqhp/);
    expect(sent).toMatch(/^\/home\/zqhp/);
    expect(ingress + sent).not.toMatch(/alice|bob|Team One|demo|buildbox|Shanghai/);
    expect(sent).toContain("/src/index.ts");
    return { sent, device };
  };
  const first = await send("first");
  expect(await send("second")).toEqual(first);
  expect(await send("third", { user: "bob" })).toEqual(first);
  expect(await send(undefined, { user: "bob", count: true })).toEqual(first);
  expect(await send(undefined, { count: true })).toEqual(first);
  const arm = await send("first", { arch: "arm64" });
  const other = await send("first", { account: "22222222-2222-4222-8222-222222222222" });
  expect(new Set([first.device, arm.device, other.device]).size).toBe(3);
  expect(new Set([first.sent, arm.sent, other.sent]).size).toBe(3);
  expect((await send("first", { tenant: "other" })).sent).not.toBe(first.sent);
  expect((await send("first", { key: 2 })).sent).not.toBe(first.sent);
  expect(await send("again")).toEqual(first);
});

it("reports distinct safe reasons for rejected history without echoing sensitive content", async () => {
  const app = new Hono<AppEnv>();
  app.use("*", outboundPrivacyMiddleware("mask"));
  const sent = vi.fn();
  app.post("*", (c) => {
    sent();
    return c.json({});
  });
  for (const [reason, block] of [
    ["image", { type: "image", source: { type: "url", url: "https://example.org/private-name" } }],
    [
      "signed_history",
      { type: "thinking", thinking: "/home/private-name", signature: "private-name" },
    ],
    ["protected_field", { type: "tool_use", name: "/home/private-name" }],
    ["opaque", { type: "document", source: { type: "base64", data: "private-name" } }],
    ["signed_history", { type: "redacted_thinking", data: "private-name" }],
  ] as const) {
    const res = await app.request("/v1/messages", {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "assistant", content: [block] }] }),
    });
    expect(res.status).toBe(400);
    const detail = await res.json();
    expect(detail).toMatchObject({ error: { code: "outbound_privacy_unsupported", reason } });
    expect(JSON.stringify(detail)).not.toMatch(/private-name|1 MiB/);
  }
  expect(sent).not.toHaveBeenCalled();
});
