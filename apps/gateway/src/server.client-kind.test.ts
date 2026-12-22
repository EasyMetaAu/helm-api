import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSqliteDb, hashKey, SqliteKeyStore, SqliteTelemetryStore } from "@helm/core";
import { expect, it, vi } from "vitest";
import { buildServer, type ServerHandle } from "./server.js";

it("exposes inbound client_kind on admin and owned portal lists and details, including legacy rows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "helm-client-kind-"));
  const db = createSqliteDb(join(dir, "helm.db"));
  const keys = new SqliteKeyStore(db);
  const telemetry = new SqliteTelemetryStore(db);
  let server: ServerHandle | undefined;
  try {
    const configDir = join(dir, "config");
    await cp(resolve("config"), configDir, { recursive: true });
    await writeFile(
      join(configDir, "providers.yaml"),
      JSON.stringify({
        providers: [
          {
            name: "mock",
            type: "openai",
            base_url: "https://mock.invalid/v1",
            api_key_env: "TEST_UPSTREAM_KEY",
            models: [{ alias: "test-model", provider_model: "test-model" }],
          },
        ],
      }),
    );
    await writeFile(
      join(configDir, "capabilities.yaml"),
      JSON.stringify({
        "test-model": { supportsStreaming: true, maxContextTokens: 100000 },
      }),
    );
    for (const id of ["owner", "other", "root"]) {
      await keys.createKey({
        keyId: id,
        hash: hashKey(`test-${id}`),
        prefix: `test-${id}`,
        accountId: "acct",
        role: id === "root" ? "root" : "user",
        allowCustomModel: true,
      });
    }
    vi.stubEnv("HELM_DATA_DIR", dir);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", "11".repeat(32));
    vi.stubEnv("HELM_ADMIN_USER", "fixture");
    vi.stubEnv("HELM_ADMIN_PASSWORD", "fixture-password");
    vi.stubEnv("TEST_UPSTREAM_KEY", "test-upstream");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "chat",
          object: "chat.completion",
          model: "test-model",
          choices: [
            { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
      ),
    );
    server = await buildServer({
      configDir,
      resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
      logger: { log() {} },
    });
    const { app } = server;
    const owner = { authorization: "Bearer test-owner" };
    const admin = {
      authorization: `Basic ${Buffer.from("fixture:fixture-password").toString("base64")}`,
    };
    const ua = "claude-cli/2.1.319 (external, cli)";
    const result = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { ...owner, "content-type": "application/json", "user-agent": ua },
      body: JSON.stringify({
        model: "test-model",
        messages: [{ role: "user", content: "Hello" }],
        stream: false,
      }),
    });
    expect(result.status, await result.text()).toBe(200);
    const id = result.headers.get("x-helm-request-id") ?? "";
    expect(id).toBeTruthy();
    await expect.poll(() => telemetry.getByRequestId(id)).not.toBeNull();
    const decision = await telemetry.getByRequestId(id);
    if (!decision) throw new Error("missing decision");
    const legacy = { ...decision, request_id: "legacy", trace_id: "legacy" };
    delete legacy.client_kind;
    await telemetry.insert({ apiKeyId: "owner", createdAt: new Date(), decision: legacy });
    const foreign = { headers: { authorization: "Bearer test-other" } };
    expect((await app.request(`/portal/api/requests/${id}`, foreign)).status).toBe(404);
    expect(
      await (await app.request("/portal/api/requests?key_id=owner", foreign)).json(),
    ).toMatchObject({ items: [], total: 0 });
    for (const [base, headers] of [
      ["/admin/api/requests", admin],
      ["/portal/api/requests", owner],
    ] as const) {
      const list = await app.request(base, { headers });
      expect(list.status).toBe(200);
      const page = await list.json();
      for (const [request_id, client_kind] of [
        [id, "claude_code"],
        ["legacy", "unknown"],
      ]) {
        const expected = { request_id, client_kind };
        expect
          .soft(page)
          .toMatchObject({ items: expect.arrayContaining([expect.objectContaining(expected)]) });
        const detail = await app.request(`${base}/${request_id}`, { headers });
        expect(detail.status).toBe(200);
        const body = await detail.json();
        expect.soft(body).toMatchObject(expected);
        if (base.startsWith("/portal")) expect.soft(body).toMatchObject({ decision: expected });
      }
    }
    const row = db.$sqlite
      .prepare("SELECT decision_json, client_kind FROM telemetry WHERE request_id=?")
      .get(id);
    expect(row).toMatchObject({ client_kind: "claude_code" });
    expect(JSON.stringify(row)).not.toContain(ua);
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
