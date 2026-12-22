import { buildDecisionRecord, redact, SqliteTelemetryStore } from "@helm/core";
import { DecisionRecordSchema } from "@helm/shared";
import { afterEach, expect, it, vi } from "vitest";
import { openMaintenanceDb } from "../../../packages/core/src/store/sqlite/migrate.js";
import { createApp } from "../src/app.js";
import { basicAuth } from "../src/middleware/basic-auth.js";
import { relayClientIdentityMiddleware } from "../src/middleware/relay-client-identity.js";
import type { AdminApiDeps } from "../src/routes/admin/deps.js";
import { registerRequestsRoutes } from "../src/routes/admin/requests.js";
import { createMessagesPipeline, type RouteFn } from "../src/routes/messages-pipeline.js";
import { registerResponsesRoute } from "../src/routes/responses.js";
import { createWriteQueue } from "../src/runtime/write-queue.js";

const frame = (type: string, sequence_number: number, delta?: string) =>
  `event: ${type}\r\ndata: ${JSON.stringify({ type, sequence_number, delta, item_id: "private-item" })}\r\n\r\n`;

afterEach(() => {
  vi.useRealTimers();
});

async function serve(stream: AsyncIterable<string>, timeout = false) {
  // Exercise the actual batch writer and adapter with only the telemetry table.
  const db = openMaintenanceDb(":memory:");
  db.$sqlite.exec(`CREATE TABLE telemetry (
    id TEXT PRIMARY KEY, request_id TEXT UNIQUE, api_key_id TEXT, decision_json TEXT,
    client_kind TEXT, final_status TEXT, cost_usd REAL, latency_total_ms INTEGER, prompt_tokens INTEGER,
    completion_tokens INTEGER, cached_tokens INTEGER, cache_creation_tokens INTEGER,
    served_model TEXT, generation_ms INTEGER, created_at INTEGER)`);
  const telemetry = new SqliteTelemetryStore(db);
  vi.spyOn(telemetry, "getSessionByRef").mockResolvedValue(null);
  const session = vi.spyOn(telemetry, "upsertSessionRevision").mockResolvedValue(undefined);
  const payload = vi.spyOn(telemetry, "insertPayloads").mockResolvedValue(undefined);
  const log = vi.fn();
  const writes = createWriteQueue({ telemetry, log, flushIntervalMs: 60_000 });
  const app = createApp({
    logger: { log },
    limits: timeout ? { requestTimeoutMs: 1000 } : undefined,
  });
  app.use("*", relayClientIdentityMiddleware());
  const route: RouteFn = async (request) => ({
    decision: buildDecisionRecord({
      request,
      attempts: [],
      classification: {
        task_type: "chat",
        complexity: "simple",
        confidence: 1,
        decided_by: "rules",
        eval_cache_hit: null,
        constraints: {},
        explanation: [],
      },
      lane: { selected_lane: "balanced", candidate_chain: ["test"] },
      policy: { matched_policy_id: null, reason: "test" },
      final: { status: "ok", model_alias: "test", provider_model: "test", error_reason: null },
    }),
    final: { status: "ok", alias: "test" },
    stream,
    nativePassthrough: true,
    body: null,
    error: null,
  });
  registerResponsesRoute(app, {
    auth: { resolve: async () => ({ keyId: "k", accountId: "a" }) },
    transformer: {
      transformRequestOut: () => ({
        model: "auto",
        stream: true,
        messages: [{ role: "user", content: "test" }],
        metadata: {},
      }),
      transformResponseOut: vi.fn(),
      transformStreamOut: vi.fn(),
    },
    pipeline: createMessagesPipeline(route, "openai_responses"),
    record: { telemetry, writes, redact, now: Date.now, capturePayloads: () => timeout },
  });
  app.use("/admin/*", basicAuth({ enabled: true, username: "test", password: "test" }));
  registerRequestsRoutes(app, {
    telemetry,
    keyStore: { list: async () => [] },
  } as unknown as AdminApiDeps);
  const response = await app.request("/v1/responses", {
    method: "POST",
    headers: {
      Authorization: "Bearer synthetic",
      "Content-Type": "application/json",
      "X-Trace-Id": "client",
      Originator: "codex_cli_rs",
    },
    body: JSON.stringify({ model: "auto", stream: true, input: "test" }),
  });
  expect(response.status).toBe(200);
  const id = response.headers.get("X-Helm-Request-Id");
  const path = `/admin/api/requests/${id}`;
  return {
    response,
    session,
    payload,
    writes,
    db,
    async read() {
      await writes.flush();
      expect((await app.request(path)).status).toBe(401);
      const detail = await app.request(path, {
        headers: { Authorization: `Basic ${Buffer.from("test:test").toString("base64")}` },
      });
      expect(detail.status).toBe(200);
      const decision = DecisionRecordSchema.parse(await detail.json());
      expect(decision.request_id).toBe(id);
      expect(decision.trace_id).toBe("client");
      expect(decision.client_kind).toBe("codex");
      const stored = db.$sqlite
        .prepare("SELECT decision_json FROM telemetry WHERE request_id = ?")
        .get(id);
      expect(JSON.stringify(stored)).not.toContain("private-");
      expect(JSON.stringify(stored)).not.toContain("synthetic");
      expect(log.mock.calls.flat().join()).not.toContain("writequeue.");
      return decision;
    },
  };
}

it("round-trips bounded progress and native bytes, including repeated and out-of-order wire deltas", async () => {
  const text = "response.output_text.delta";
  const wire = [
    frame("response.created", 0),
    frame(text, 1, "文 \t"),
    ": private-keepalive\r\n\r\n",
    frame(text, 2, "文 \t"),
    frame(text, 2, "文 \t"),
    frame(text, 1, ""),
    frame(text, 4, " \n"),
    frame("response.reasoning_text.delta", 5, "private-thought"),
    frame("response.reasoning_summary_text.delta", 6, "private-summary"),
    frame("response.function_call_arguments.delta", 7, "private-args"),
    frame("response.custom_tool_call_input.delta", 8, "private-tool"),
    frame("response.code_interpreter_call_code.delta", 9, "private-code"),
    frame("response.refusal.delta", 10, "private-refusal"),
    frame("response.output_item.done", 11),
    frame("private-unknown", 12, "private-data"),
    'event: response.completed\ndata: {"type":"response.completed","sequence_number":13,"response":{"status":"completed","usage":{"input_tokens":4,"output_tokens":2}}}\n\n',
  ].join("");
  const run = await serve(
    (async function* () {
      for (let i = 0; i < wire.length; i += 37) yield wire.slice(i, i + 37);
    })(),
  );
  try {
    expect(await run.response.text()).toBe(wire);
    const decision = await run.read();
    expect(decision.usage).toMatchObject({ prompt_tokens: 4, completion_tokens: 2 });
    expect(decision.stream_diagnostics).toMatchObject({
      received_events: 16,
      written_events: 16,
      terminal_event: "response.completed",
      terminal_write_succeeded: true,
      progress: {
        frames: {
          keepalive: 1,
          other: 1,
          [text]: 5,
          "response.output_item.done": 1,
          "response.completed": 1,
        },
        last_event_type: "response.completed",
        last_sequence_number: 13,
        sequence_gaps: 1,
        sequence_duplicates: 1,
        sequence_regressions: 1,
        completed_items: 1,
        last_progress_elapsed_ms: expect.any(Number),
        deltas: {
          [text]: {
            bytes: 17,
            whitespace_bytes: 8,
            whitespace_ratio: 8 / 17,
            empty: 1,
            whitespace_only: 1,
            repeats: 2,
            longest_run: 3,
          },
          "response.reasoning_text.delta": { bytes: 15 },
          "response.reasoning_summary_text.delta": { bytes: 15 },
          "response.function_call_arguments.delta": { bytes: 12 },
          "response.custom_tool_call_input.delta": { bytes: 12 },
          "response.code_interpreter_call_code.delta": { bytes: 12 },
          "response.refusal.delta": { bytes: 15 },
        },
      },
    });
    const legacy = JSON.parse(JSON.stringify(decision));
    delete legacy.stream_diagnostics.progress;
    expect(DecisionRecordSchema.parse(legacy)).toEqual(legacy);
  } finally {
    await run.writes.stop();
    run.db.$sqlite.close();
  }
});

it("persists a long unterminated stream before a pending upstream read unwinds and discards the timeout body", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const blocked = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<void>();
  const text = "response.output_text.delta";
  const run = await serve(
    (async function* () {
      for (let i = 0; i < 50_000; i++) yield frame(text, i, "private-repeat");
      yield ": still here\n\n";
      drained.resolve();
      await blocked.promise;
      yield frame("response.completed", 50_000);
    })(),
    true,
  );
  try {
    const body = run.response.text();
    await Promise.race([
      drained.promise,
      body.then(() => {
        throw Error("stream ended before deadline");
      }),
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await body).endsWith(": still here\n\n")).toBe(true);
    const decision = await run.read();
    expect(run.session.mock.calls[0]?.[0].responseJson).toBeNull();
    expect(run.payload.mock.calls[0]?.[0][0]?.responseJson).toBeNull();
    expect(decision.final.error_reason).toBe("timeout");
    expect(decision.stream_diagnostics).toMatchObject({
      abort_source: "request_timeout",
      failure_phase: "upstream_read",
      terminal_event: null,
      terminal_write_succeeded: false,
      received_events: 50001,
      written_events: 50001,
      last_write_elapsed_ms: expect.any(Number),
      progress: {
        last_event_type: "keepalive",
        last_sequence_number: 49999,
        frames: { keepalive: 1, [text]: 50000 },
        deltas: { [text]: { bytes: 700000, repeats: 49999, longest_run: 50000 } },
      },
    });
    expect(JSON.stringify(decision.stream_diagnostics).length).toBeLessThan(1500);
    blocked.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await run.read()).toEqual(decision);
  } finally {
    blocked.resolve();
    await run.writes.stop();
    run.db.$sqlite.close();
  }
});

it("records a disconnect after keepalives without inventing progress or storing abort details", async () => {
  const blocked = Promise.withResolvers<void>();
  const run = await serve(
    (async function* () {
      yield ': private-server\n\nevent: ping\ndata: {}\n\ndata: {"type":"ping"}\n\n';
      await blocked.promise;
    })(),
  );
  try {
    if (!run.response.body) throw Error("Missing stream");
    const reader = run.response.body.getReader();
    for (let i = 0; i < 3; i++) expect((await reader.read()).done).toBe(false);
    await reader.cancel("private-disconnect");
    await vi.waitFor(() => expect(run.writes.depth).toBeGreaterThan(0));
    const decision = await run.read();
    expect(decision.stream_diagnostics).toMatchObject({
      received_events: 3,
      abort_source: "downstream_disconnect",
      terminal_event: null,
      terminal_write_succeeded: false,
      progress: {
        frames: { keepalive: 3 },
        last_sequence_number: null,
        last_progress_elapsed_ms: null,
        deltas: {},
      },
    });
  } finally {
    blocked.resolve();
    await run.writes.stop();
    run.db.$sqlite.close();
  }
});
