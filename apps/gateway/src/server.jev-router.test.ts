import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type CreateKeyInput,
  createRuntimeMemoryCoordinator,
  createSqliteDb,
  hashKey,
  SqliteKeyStore,
} from "@helm/core";
import { expect, it, vi } from "vitest";
import { buildServer, type ServerHandle } from "./server.js";

it("serves the Jev Router lane with the upstream credential and enforces key restrictions before dispatch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "helm-jev-router-"));
  const db = createSqliteDb(join(directory, "helm.db"));
  const keys = new SqliteKeyStore(db);
  const model = "typesafe/jev-router";
  let server: ServerHandle | undefined;
  try {
    for (const [keyId, restrictions] of [
      ["app", {}],
      ["restricted", { blockedModels: ["some-vendor/*"] }],
      ["capped", { budgetSpendUsd: 1 }],
      ["other", { allowedLanes: ["economy"], allowCustomModel: true }],
    ] satisfies [string, Partial<CreateKeyInput>][]) {
      await keys.createKey({
        keyId,
        prefix: "test",
        accountId: "test",
        role: "user",
        hash: hashKey(keyId),
        allowedLanes: [model],
        allowCustomModel: false,
        ...restrictions,
      });
    }
    vi.stubEnv("HELM_DATA_DIR", directory);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", Buffer.alloc(32, 11).toString("base64"));
    vi.stubEnv("OPENROUTER_API_KEY", "synthetic-upstream-key");
    vi.stubEnv("HELM_PROVIDER_BASE_URL", "https://mock.invalid/v1");
    const upstream = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://mock.invalid/v1/chat/completions");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-upstream-key");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(model);
      expect(body.reasoning_effort).toBeUndefined();
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: "selected/model",
        choices: [
          { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5, cost: 0.0001 },
      });
    });
    vi.stubGlobal("fetch", upstream);
    server = await buildServer({
      configDir: resolve("config"),
      memoryCoordinator: createRuntimeMemoryCoordinator({
        capacityBytes: () => Number.MAX_SAFE_INTEGER,
      }),
      resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
      logger: { log() {} },
    });
    const discovery = await server.app.request("/v1/models", {
      headers: { authorization: "Bearer app" },
    });
    expect(await discovery.json()).toMatchObject({
      data: expect.arrayContaining([expect.objectContaining({ id: model, type: "lane" })]),
    });
    for (const [keyId, status] of [
      ["app", 200],
      ["other", 400],
      ["restricted", 422],
      ["capped", 422],
    ] as const) {
      const response = await server.app.request("/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${keyId}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "Say OK." }] }),
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(status);
      if (status === 200)
        expect(result).toMatchObject({
          model: "selected/model",
          choices: [{ message: { content: "OK" } }],
          usage: { cost: 0.0001 },
        });
    }
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
