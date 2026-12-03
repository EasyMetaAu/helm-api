import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createRuntimeMemoryCoordinator,
  createSqliteDb,
  hashKey,
  SqliteKeyStore,
} from "@helm/core";
import { DecisionsEnvelopeSchema } from "@helm/shared";
import { expect, it, vi } from "vitest";
import { buildServer, type ServerHandle } from "./server.js";

it("wires Decisions through the real server and stores metadata without any payload/session rows", async () => {
  const directory = await mkdtemp(join(tmpdir(), "helm-jev-test-"));
  const db = createSqliteDb(join(directory, "helm.db"));
  let server: ServerHandle | undefined;
  const logs: unknown[] = [];
  try {
    await new SqliteKeyStore(db).createKey({
      keyId: "jev-test",
      hash: hashKey("synthetic-test-key"),
      prefix: "helm_test",
      accountId: "test",
      role: "root",
      allowCustomModel: true,
      requestContentMode: "payload",
      budgetRequests: 6,
    });
    vi.stubEnv("HELM_DATA_DIR", directory);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", Buffer.alloc(32, 11).toString("base64"));
    vi.stubEnv("OPENROUTER_API_KEY", "synthetic-upstream-key");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-openai-key");
    vi.stubEnv("GEMINI_API_KEY", "synthetic-google-key");
    vi.stubEnv("HELM_PROVIDER_BASE_URL", "https://mock.invalid");
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      if (String(url) === "https://mock.invalid/decisions") {
        if (body.model === "gpt-6-luna") {
          expect(headers.get("authorization")).toBe("Bearer synthetic-openai-key");
          return Response.json({
            model: body.model,
            answers: [{ name: "q", type: "predicate", probability: 0.9 }],
          });
        }
        expect(body.model).toBe("gemini-decision-1");
        expect(headers.get("x-goog-api-key")).toBe("synthetic-google-key");
        return Response.json({ answers: { q: { type: "noul", noul: 0.9 } } });
      }
      if (String(url) !== "https://mock.invalid/alpha/decisions")
        throw new Error("Unexpected external request");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-upstream-key");
      if (body.state === "PRIVATE_ERROR_MARKER")
        return new Response("PRIVATE_UPSTREAM_MARKER", { status: 500 });
      return Response.json({
        model: body.model === "~typesafe/jev-latest" ? "typesafe/jev-1.13-20260917" : body.model,
        answers: { q: { type: "noul", noul: 0.9 } },
      });
    });
    vi.stubGlobal("fetch", fetcher);
    server = await buildServer({
      configDir: resolve("config"),
      memoryCoordinator: createRuntimeMemoryCoordinator({
        capacityBytes: () => Number.MAX_SAFE_INTEGER,
      }),
      resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
      logger: {
        log: (...args) => {
          logs.push(args);
        },
      },
    });
    for (const [model, state, status] of [
      ["~typesafe/jev-latest", "PRIVATE_OK_MARKER", 200],
      ["jev-decision", "PRIVATE_LANE", 200],
      ["gpt-6-luna", "PRIVATE_OPENAI", 200],
      ["gemini-decision-1", "PRIVATE_GOOGLE", 200],
      ["openai/gpt-6-luna-decisions", "PRIVATE_ROUTED_OPENAI", 200],
      ["~typesafe/jev-latest", "PRIVATE_ERROR_MARKER", 502],
      ["gpt-6-luna", "PRIVATE_CAP_MARKER", 429],
    ] as const) {
      const res = await server.app.request("/v1/decisions", {
        method: "POST",
        headers: {
          Authorization: "Bearer synthetic-test-key",
          "content-type": "application/json",
          "x-session-id": "PRIVATE_SESSION_MARKER",
        },
        body: JSON.stringify({
          model,
          state,
          questions: { q: { type: "noul", instructions: "PRIVATE_QUESTION_MARKER" } },
        }),
      });
      expect(
        res.status,
        model + " requests: " + fetcher.mock.calls.map(([url]) => String(url)).join(", "),
      ).toBe(status);
      const result = await res.json();
      if (model === "jev-decision")
        expect(result).toMatchObject({
          requested_model: model,
          model: "typesafe/jev-1.14-20261014",
        });
      if (model === "gemini-decision-1") expect(result).toMatchObject({ model_source: "request" });
      if (status === 200)
        expect(DecisionsEnvelopeSchema.parse(result).usage).toEqual({
          input_tokens: null,
          output_tokens: null,
          cost: null,
        });
    }
    expect(fetcher).toHaveBeenCalledTimes(6);
    const rows = db.$sqlite
      .prepare("SELECT decision_json FROM telemetry WHERE api_key_id = ?")
      .all("jev-test");
    expect(rows).toHaveLength(7);
    expect(JSON.stringify([rows, logs])).not.toMatch(
      /PRIVATE_|synthetic-(test|upstream|openai|google)-key/,
    );
    for (const table of [
      "request_payloads",
      "sessions",
      "session_revisions",
      "session_revision_body_chunks",
    ]) {
      expect(db.$sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
