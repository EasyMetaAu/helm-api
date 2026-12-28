import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { transformRequestOut as anthropicToIRRequest } from "../protocol/anthropic/request.js";
import { createRuntimeMemoryCoordinator } from "../runtime/memory-budget.js";
import {
  createResponseWorkAdmission,
  runtimeResponseWorkAdmission,
} from "../runtime/response-work-admission.js";
import { preOutputClassifierFor } from "./failover-guard.js";
import { DEFAULT_OPENAI_CODEX_CLIENT_VERSION } from "./oauth/codex-client-version.generated.js";
import type { CodexModelInfo } from "./oauth/codex-model-info.js";
import { createOAuthPoolClient } from "./oauth/pool.js";
import { UpstreamError } from "./openai.js";
import {
  aggregateResponsesStream,
  CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER,
  CodexResponsesWebSocketConnectError,
  type CodexResponsesWebSocketConnectInput,
  type CodexResponsesWebSocketConnection,
  CodexResponsesWebSocketNotOpenError,
  codexAccountIdFromToken,
  createCodexResponsesClient,
  createGenericOpenAIResponsesClient,
  hoistResponsesInstructions,
  openaiToGenericResponsesRequest,
  openaiToResponsesRequest,
  optimizeCodexInlineImages,
  readResponsesEvents,
  readResponsesSSERaw,
  sanitizeCodexResponsesNativeBody,
  translateResponsesSSE,
} from "./openai-responses.js";

beforeEach(() => {
  runtimeResponseWorkAdmission(
    createRuntimeMemoryCoordinator({ capacityBytes: () => 64 * 1024 * 1024 }),
  );
});

// A fake access-token JWT carrying the chatgpt_account_id claim (header.payload.sig).
function jwt(accountId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
  ).toString("base64url");
  return `eyJhbGciOiJSUzI1NiJ9.${payload}.sig`;
}

// Codex Responses SSE: one `data: {json}` block per event.
function sseResponse(events: object[]): Response {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function rawSSEResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function responseThatErrorsAfter(body: string, error: Error, contentType: string): Response {
  let pulled = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (!pulled) {
          pulled = true;
          controller.enqueue(new TextEncoder().encode(body));
        } else {
          controller.error(error);
        }
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, { status: 200, headers: { "Content-Type": contentType } });
}

function isolatedResponseWorkAdmission() {
  return createResponseWorkAdmission({
    capacityBytes: 1_000_000,
    jsonAmplification: 1,
    minChargeBytes: 1,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function codexModelInfo(
  overrides: Partial<{
    use_responses_lite: boolean;
    support_verbosity: boolean;
    default_verbosity: string | null;
    supports_reasoning_summaries: boolean;
    default_reasoning_summary: "auto" | "concise" | "detailed" | "none";
    default_reasoning_level: string | null;
    supported_reasoning_levels: Array<{ effort: string; description: string }>;
    service_tiers: Array<{ id: string; name: string; description: string }>;
    supports_parallel_tool_calls: boolean;
    experimental_supported_tools: string[];
  }> = {},
): CodexModelInfo {
  return {
    use_responses_lite: false,
    support_verbosity: true,
    default_verbosity: "low",
    supports_reasoning_summaries: true,
    default_reasoning_summary: "auto",
    default_reasoning_level: "medium",
    supported_reasoning_levels: [
      { effort: "low", description: "low" },
      { effort: "medium", description: "medium" },
      { effort: "high", description: "high" },
    ],
    service_tiers: [{ id: "priority", name: "Fast", description: "Priority" }],
    supports_parallel_tool_calls: true,
    ...overrides,
  } as CodexModelInfo;
}

describe("codexAccountIdFromToken", () => {
  it("decodes the chatgpt_account_id claim from the JWT payload", () => {
    expect(codexAccountIdFromToken(jwt("acct_42"))).toBe("acct_42");
  });
  it("returns '' for a non-JWT / claim-less token", () => {
    expect(codexAccountIdFromToken("opaque")).toBe("");
    expect(codexAccountIdFromToken(`eyJ.${Buffer.from("{}").toString("base64url")}.s`)).toBe("");
  });

  it("returns '' when the payload segment is not valid JSON (decode/parse throws)", () => {
    // A 3-part token whose middle segment decodes to non-JSON bytes -> JSON.parse throws
    // -> the catch returns "" (lines 87-89).
    const garbage = Buffer.from("not-json-at-all").toString("base64url");
    expect(codexAccountIdFromToken(`hdr.${garbage}.sig`)).toBe("");
  });

  it("returns '' when the auth claim is present but chatgpt_account_id is not a string", () => {
    const payload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: 42 } }),
    ).toString("base64url");
    expect(codexAccountIdFromToken(`hdr.${payload}.sig`)).toBe("");
  });
});

describe("openaiToResponsesRequest", () => {
  it("maps system -> instructions, user/assistant -> input, sets Codex request defaults", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
      ],
      temperature: 0.3,
      max_tokens: 256,
    });
    expect(body.model).toBe("gpt-5.5");
    expect(body.store).toBe(false);
    expect(body.stream).toBe(true);
    expect(body.instructions).toBe("Be terse.");
    expect(body.temperature).toBeUndefined();
    // Codex/ChatGPT-account contract (ported from openclaw): NO max_output_tokens
    // or temperature, and a store:false request MUST request encrypted reasoning
    // back + set verbosity.
    expect(body.max_output_tokens).toBeUndefined();
    expect(body.include).toEqual(["reasoning.encrypted_content"]);
    expect(body.text).toEqual({ verbosity: "low" });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input[0]).toMatchObject({ type: "message", role: "user" });
    expect((input[0]?.content as Array<{ type: string }>)[0]).toMatchObject({ type: "input_text" });
    expect(input[1]).toMatchObject({ type: "message", role: "assistant" });
    expect((input[1]?.content as Array<{ type: string }>)[0]).toMatchObject({
      type: "output_text",
    });
  });

  it("forwards reasoning_effort to the Codex body as reasoning.effort (incl. xhigh)", () => {
    // Load-bearing: the Codex subscription speaks Responses; without this map the
    // client's effort was silently dropped and the backend ran at its default.
    const withEffort = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "Hi" }],
      reasoning_effort: "xhigh",
    });
    expect(withEffort.reasoning).toEqual({ effort: "xhigh" });
    // Absent -> no reasoning key (preserve the existing Codex contract).
    const without = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(without.reasoning).toBeUndefined();
    expect(without.text).toEqual({ verbosity: "low" });
  });

  it("uses the Responses Lite input contract for GPT-5.6 model metadata", () => {
    const body = openaiToResponsesRequest(
      {
        model: "gpt-5.6-sol",
        messages: [
          { role: "system", content: "Use the workspace carefully." },
          { role: "user", content: "Fix it" },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "exec_command",
              description: "Run a command",
              parameters: { type: "object" },
            },
          },
        ],
        reasoning_effort: "high",
        verbosity: "medium",
        service_tier: "priority",
        parallel_tool_calls: true,
      },
      {
        modelInfo: codexModelInfo({
          use_responses_lite: true,
          default_reasoning_level: "low",
        }),
      },
    );

    expect(body.instructions).toBeUndefined();
    expect(body.tools).toBeUndefined();
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.reasoning).toEqual({
      effort: "high",
      summary: "auto",
      context: "all_turns",
    });
    expect(body.text).toEqual({ verbosity: "medium" });
    expect(body.service_tier).toBe("priority");
    expect(body.input).toEqual([
      {
        type: "additional_tools",
        role: "developer",
        tools: [
          {
            type: "function",
            name: "exec_command",
            description: "Run a command",
            parameters: { type: "object" },
            strict: false,
          },
        ],
      },
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "Use the workspace carefully." }],
      },
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Fix it" }],
      },
    ]);
  });

  it("keeps effort independent from summary support and maps the ultra UI label to max", () => {
    const body = openaiToResponsesRequest(
      {
        model: "gpt-5.6-terra",
        messages: [{ role: "user", content: "Hi" }],
        reasoning_effort: "ultra",
        service_tier: "unsupported",
        parallel_tool_calls: true,
      },
      {
        modelInfo: codexModelInfo({
          use_responses_lite: false,
          default_reasoning_level: "medium",
          supported_reasoning_levels: [
            { effort: "medium", description: "medium" },
            { effort: "max", description: "max" },
          ],
          supports_parallel_tool_calls: false,
        }),
      },
    );
    expect(body.reasoning).toEqual({ effort: "max", summary: "auto" });
    expect(body.text).toEqual({ verbosity: "low" });
    expect(body.service_tier).toBeUndefined();
    expect(body.parallel_tool_calls).toBe(false);

    const unsupported = openaiToResponsesRequest(
      {
        model: "no-reasoning",
        messages: [{ role: "user", content: "Hi" }],
        reasoning_effort: "high",
        verbosity: "high",
        service_tier: "default",
      },
      {
        modelInfo: codexModelInfo({
          supports_reasoning_summaries: false,
          default_reasoning_summary: "detailed",
          support_verbosity: false,
          default_verbosity: null,
          service_tiers: [],
        }),
      },
    );
    expect(unsupported.reasoning).toEqual({ effort: "high" });
    expect(unsupported.text).toBeUndefined();
    expect(unsupported.include).toEqual(["reasoning.encrypted_content"]);
    expect(unsupported.service_tier).toBeUndefined();

    const withoutMetadata = openaiToResponsesRequest({
      model: "gpt-5.6",
      messages: [{ role: "user", content: "Hi" }],
      reasoning_effort: "ultra",
    });
    expect(withoutMetadata.reasoning).toEqual({ effort: "max" });
  });

  it("falls back unsupported reasoning effort to the lower median supported level", () => {
    const body = openaiToResponsesRequest(
      {
        model: "gpt-5.6-terra",
        messages: [{ role: "user", content: "Hi" }],
        reasoning_effort: "max",
      },
      {
        modelInfo: codexModelInfo({
          default_reasoning_level: "high",
          supported_reasoning_levels: [
            { effort: "minimal", description: "minimal" },
            { effort: "low", description: "low" },
            { effort: "medium", description: "medium" },
            { effort: "high", description: "high" },
          ],
        }),
      },
    );

    expect(body.reasoning).toMatchObject({ effort: "low" });
  });

  it("sets prompt_cache_key from a stable sessionId (omitted when absent)", () => {
    const withSession = openaiToResponsesRequest(
      { model: "gpt-5.5", messages: [{ role: "user", content: "Hi" }] },
      { sessionId: "sess-123" },
    );
    expect(withSession.prompt_cache_key).toBe("sess-123");
    const without = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(without.prompt_cache_key).toBeUndefined();
  });

  it("preserves client prompt_cache_key and prompt_cache_retention over the session fallback", () => {
    const body = openaiToResponsesRequest(
      {
        model: "gpt-5.5",
        messages: [{ role: "user", content: "Hi" }],
        prompt_cache_key: "client-thread",
        prompt_cache_retention: "24h",
      },
      { sessionId: "sess-123" },
    );
    expect(body.prompt_cache_key).toBe("client-thread");
    expect(body.prompt_cache_retention).toBe("24h");
  });

  it("preserves complete PTC input, callers, tools, reasoning, and cache controls on translated Responses fallback", () => {
    const input = [
      {
        type: "program",
        id: "prog_1",
        call_id: "call_program",
        code: "const result = await tools.lookup({id: 1}); return result;",
      },
      {
        type: "function_call",
        call_id: "call_lookup",
        name: "lookup",
        arguments: '{"id":1}',
        caller: { type: "program", caller_id: "call_program" },
      },
      {
        type: "function_call_output",
        call_id: "call_lookup",
        output: '{"ok":true}',
        caller: { type: "program", caller_id: "call_program" },
      },
      {
        type: "program_output",
        call_id: "call_program",
        result: '{"ok":true}',
      },
    ];
    const tools = [
      { type: "programmatic_tool_calling" },
      {
        type: "function",
        name: "lookup",
        description: "Lookup one record",
        parameters: { type: "object" },
        allowed_callers: ["programmatic_tool_calling"],
      },
    ];

    const body = openaiToResponsesRequest(
      {
        model: "gpt-5.6-sol",
        messages: [{ role: "user", content: "continue" }],
        responses_input_items: input,
        responses_tools: tools,
        reasoning_config: { effort: "high", mode: "pro", context: "all_turns" },
        prompt_cache_options: { mode: "explicit", ttl: "30m" },
      } as never,
      { modelInfo: codexModelInfo({ use_responses_lite: false }) },
    );

    expect(body.input).toEqual(input);
    expect(body.tools).toEqual(tools);
    expect(body.reasoning).toEqual({
      effort: "high",
      mode: "pro",
      context: "all_turns",
      summary: "auto",
    });
    expect(body.prompt_cache_options).toEqual({ mode: "explicit", ttl: "30m" });
  });

  it("maps assistant tool_calls -> function_call items and tool results -> function_call_output", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "get", arguments: '{"x":1}' } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "result" },
      ],
      tools: [{ type: "function", function: { name: "get", parameters: { type: "object" } } }],
    });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input[0]).toMatchObject({
      type: "function_call",
      call_id: "call_1",
      name: "get",
      arguments: '{"x":1}',
    });
    expect(input[1]).toMatchObject({
      type: "function_call_output",
      call_id: "call_1",
      output: "result",
    });
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: "function",
      name: "get",
    });
  });

  it("normalizes Chat tool_choice to the Responses top-level-name shape", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "weather?" }],
      tools: [
        { type: "function", function: { name: "get_weather", parameters: { type: "object" } } },
      ],
      tool_choice: { type: "function", function: { name: "get_weather" } },
    });

    expect(body.tool_choice).toEqual({ type: "function", name: "get_weather" });
  });

  it("defaults instructions when no system message is present", () => {
    const body = openaiToResponsesRequest({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(body.instructions).toBe("You are a helpful assistant.");
  });

  it("maps multimodal user content (text + image_url) to Responses input_text / input_image parts", () => {
    // inputPartsFromContent array branch: text -> input_text, image_url -> input_image.
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "describe" },
            { type: "image_url", image_url: { url: "https://img/x.png" } },
            // Unknown part shapes are dropped.
            { type: "audio", data: "..." },
          ],
        },
      ],
    });
    const input = body.input as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(input[0]?.content).toEqual([
      { type: "input_text", text: "describe" },
      { type: "input_image", image_url: "https://img/x.png" },
    ]);
  });

  it("joins assistant array content via plainText when building Responses input", () => {
    // plainText array branch (lines 126-133): assistant content as parts is flattened.
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "part one " },
            { type: "text", text: "part two" },
            { foo: "ignored" },
          ],
        },
      ],
    });
    const input = body.input as Array<{ role?: string; content?: Array<Record<string, unknown>> }>;
    expect(input[0]?.content?.[0]).toEqual({ type: "output_text", text: "part one part two" });
  });

  it("joins multiple system messages into instructions and skips empty ones", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        { role: "system", content: "Rule A." },
        { role: "system", content: "" },
        { role: "system", content: "Rule B." },
        { role: "user", content: "hi" },
      ],
    });
    expect(body.instructions).toBe("Rule A.\n\nRule B.");
  });

  it("serializes a non-string tool result (object) to JSON in function_call_output", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "tool", tool_call_id: "c1", content: { ok: true } }],
    });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input[0]).toMatchObject({
      type: "function_call_output",
      call_id: "c1",
      output: '{"ok":true}',
    });
  });

  it("serializes non-string assistant tool_call arguments to JSON", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "run", arguments: { x: 1 } } },
          ],
        },
      ],
    });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input[0]).toMatchObject({ type: "function_call", arguments: '{"x":1}' });
  });

  it("treats a non-string, non-array user content as empty input parts", () => {
    // inputPartsFromContent final return (lines 120-121): content that is neither a
    // string nor an array (here null) yields no parts.
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: null }],
    });
    const input = body.input as Array<{ role: string; content: unknown[] }>;
    expect(input[0]).toEqual({ type: "message", role: "user", content: [] });
  });

  it("passes a non-object tool_choice (a bare string) through unchanged", () => {
    // chatToolChoiceToResponses early-return for non-object input (lines 188-190).
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      tool_choice: "required",
    });
    expect(body.tool_choice).toBe("required");
  });

  it("leaves a tool_choice that already carries a top-level name untouched", () => {
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      tool_choice: { type: "function", name: "already" } as never,
    });
    expect(body.tool_choice).toEqual({ type: "function", name: "already" });
  });

  it("passes through an object tool_choice whose type is not 'function' unchanged", () => {
    // chatToolChoiceToResponses: a non-function object (e.g. {type:"allowed_tools"})
    // returns the original (line 192).
    const choice = { type: "allowed_tools", tools: ["a"] };
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      tool_choice: choice as never,
    });
    expect(body.tool_choice).toEqual(choice);
  });

  it("passes through a function tool_choice whose nested function is not an object", () => {
    // type:"function" with no usable name and a non-object `function` -> returned as-is
    // (line 194).
    const choice = { type: "function", function: "oops" };
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      tool_choice: choice as never,
    });
    expect(body.tool_choice).toEqual(choice);
  });

  it("emits an empty call_id for a tool result missing tool_call_id", () => {
    // The `m.tool_call_id ?? ""` fallback (line 154).
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "tool", content: "orphan result" }],
    });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input[0]).toMatchObject({
      type: "function_call_output",
      call_id: "",
      output: "orphan result",
    });
  });

  it("omits an assistant text item when the assistant message has no textual content", () => {
    // plainText("") is empty -> no `message` item is pushed for the assistant, only the
    // function_call (covers the `if (text)` false arm at line 161).
    const body = openaiToResponsesRequest({
      model: "gpt-5.5",
      messages: [
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "c1", type: "function", function: { name: "run", arguments: "{}" } }],
        },
      ],
    });
    const input = body.input as Array<Record<string, unknown>>;
    expect(input).toHaveLength(1);
    expect(input[0]).toMatchObject({ type: "function_call", name: "run" });
  });
});

describe("translateResponsesSSE", () => {
  it("parses CRLF, multi-line data, event fallback, and an unterminated tail event", async () => {
    const res = rawSSEResponse(
      [
        "event: response.output_text.delta\r\n",
        'data: {"delta":"Hel"}\r\n',
        "\r\n",
        'data: {"type":"response.completed",\r\n',
        'data: "response":{"status":"completed","usage":{"input_tokens":2,"output_tokens":1}}}',
      ].join(""),
    );
    const events: Array<Record<string, unknown>> = [];
    for await (const evt of readResponsesEvents(
      res,
      0,
      createResponseWorkAdmission({
        capacityBytes: 1024 * 1024,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    ))
      events.push(evt);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "response.output_text.delta", delta: "Hel" });
    expect(events[1]).toMatchObject({
      type: "response.completed",
      response: { status: "completed", usage: { input_tokens: 2, output_tokens: 1 } },
    });
  });

  it("maps output_text deltas + completed to OpenAI chunks + finish + [DONE]", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
      { type: "response.output_text.delta", delta: "Hel" },
      { type: "response.output_text.delta", delta: "lo" },
      { type: "response.completed", response: { status: "completed", usage: {} } },
    ]);
    const chunks: string[] = [];
    for await (const c of translateResponsesSSE(res, "gpt-5.5")) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"role":"assistant"');
    expect(joined).toContain('"content":"Hel"');
    expect(joined).toContain('"content":"lo"');
    expect(joined).toContain('"finish_reason":"stop"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("maps Responses reasoning deltas to OpenAI reasoning_content chunks", async () => {
    const res = sseResponse([
      { type: "response.reasoning_summary_text.delta", delta: "plan " },
      { type: "response.reasoning_text.delta", delta: "more" },
      { type: "response.output_text.delta", delta: "Answer" },
      { type: "response.completed", response: { status: "completed", usage: {} } },
    ]);
    const chunks: string[] = [];
    for await (const c of translateResponsesSSE(res, "gpt-5.5")) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"reasoning_content":"plan "');
    expect(joined).toContain('"reasoning_content":"more"');
    expect(joined).toContain('"content":"Answer"');
  });

  // order 14: include_usage — a terminal usage chunk (choices:[] + usage) must
  // precede [DONE] so an OpenAI client and the budget settle get token counts. The
  // Responses API reports usage as input_tokens/output_tokens on response.completed.
  it("preserves Astra 12h cache writes for streamed and aggregated usage", async () => {
    const cache_write_tokens_details = { ttl_12h_tokens: 2, ttl_30m_tokens: 3 };
    const res = () =>
      sseResponse([
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: {
              input_tokens: 11,
              output_tokens: 1,
              input_tokens_details: { cache_write_tokens: 5, cache_write_tokens_details },
            },
          },
        },
      ]);
    const aggregate = await aggregateResponsesStream(res(), "gpt-6.3-astra");
    const expected = {
      prompt_tokens_details: { cache_creation_tokens: 5, cache_write_tokens_details },
    };
    expect(aggregate.usage).toMatchObject(expected);
    const chunks: string[] = [];
    for await (const chunk of translateResponsesSSE(res(), "gpt-6.3-astra")) chunks.push(chunk);
    const raw = chunks.find((s) => s.includes('"usage"'));
    expect(JSON.parse(raw?.slice(5) ?? "{}").usage).toMatchObject(expected);
  });

  it("emits a terminal usage chunk (include_usage) before [DONE]", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_text.delta", delta: "Hi" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          usage: {
            input_tokens: 9,
            output_tokens: 4,
            input_tokens_details: { cached_tokens: 3, cache_creation_input_tokens: 2 },
          },
        },
      },
    ]);
    const chunks: string[] = [];
    for await (const c of translateResponsesSSE(res, "gpt-5.5")) chunks.push(c);
    const dataFrames = chunks
      .join("")
      .trimEnd()
      .split("\n\n")
      .filter((f) => f.startsWith("data:"));
    const doneIdx = dataFrames.findIndex((f) => f.includes("[DONE]"));
    const usageFrame = dataFrames[doneIdx - 1];
    expect(usageFrame).toBeDefined();
    const parsed = JSON.parse((usageFrame as string).slice(5).trim()) as {
      choices: unknown[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number; cache_creation_tokens?: number };
      };
    };
    expect(parsed.choices).toEqual([]);
    expect(parsed.usage).toMatchObject({
      prompt_tokens: 9,
      completion_tokens: 4,
      total_tokens: 13,
      prompt_tokens_details: { cached_tokens: 3, cache_creation_tokens: 2 },
    });
  });

  it("maps a function_call (added + args deltas + completed) to tool_call deltas + finish=tool_calls", async () => {
    const res = sseResponse([
      {
        type: "response.output_item.added",
        item: { type: "function_call", call_id: "call_9", name: "lookup" },
      },
      { type: "response.function_call_arguments.delta", delta: '{"q":' },
      { type: "response.function_call_arguments.delta", delta: '"hi"}' },
      { type: "response.completed", response: { status: "completed" } },
    ]);
    const chunks: string[] = [];
    for await (const c of translateResponsesSSE(res, "m")) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"id":"call_9"');
    expect(joined).toContain('"name":"lookup"');
    // The args deltas ride inside the chunk JSON, so the inner quotes are escaped.
    expect(joined).toContain('{\\"q\\":');
    expect(joined).toContain('\\"hi\\"}');
    expect(joined).toContain('"finish_reason":"tool_calls"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("throws UpstreamError on an error event", async () => {
    const res = sseResponse([{ type: "error", code: "bad", message: "nope" }]);
    await expect(async () => {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    }).rejects.toBeInstanceOf(UpstreamError);
  });

  it("throws UpstreamError on response.failed using the nested response.error.message", async () => {
    // response.failed without a top-level message -> pull response.error.message
    // (lines 684-693). Distinct from a plain `error` event.
    const res = sseResponse([
      { type: "response.created", response: { id: "r" } },
      { type: "response.failed", response: { error: { message: "model exploded" } } },
    ]);
    let caught: unknown;
    try {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).message).toBe("model exploded");
    expect((caught as UpstreamError).providerRaw).toMatchObject({
      type: "response.failed",
      response: { error: { message: "model exploded" } },
    });
  });

  // A message-less upstream failure used to collapse to a bare "codex responses stream
  // error", hiding WHAT the upstream actually said (it cost a live debugging session:
  // two banned accounts reported only that sentence). When neither `message` nor
  // `error.message` exists, surface the event itself so the operator sees the real shape.
  it("surfaces the raw upstream event when response.failed carries no error message", async () => {
    const res = sseResponse([
      { type: "response.failed", response: { status: "failed", id: "resp_9" } },
    ]);
    let caught: unknown;
    try {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    } catch (e) {
      caught = e;
    }
    const message = (caught as UpstreamError).message;
    expect(message).toContain("codex responses stream error");
    // The operator-visible message now carries the upstream event verbatim.
    expect(message).toContain("response.failed");
    expect(message).toContain("resp_9");
    expect((caught as UpstreamError).providerRaw).toMatchObject({
      type: "response.failed",
      response: { status: "failed" },
    });
  });

  it("includes an upstream error code in the message when only a code is returned", async () => {
    const res = sseResponse([
      { type: "response.failed", response: { error: { code: "account_deactivated" } } },
    ]);
    let caught: unknown;
    try {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    } catch (e) {
      caught = e;
    }
    expect((caught as UpstreamError).message).toContain("account_deactivated");
  });

  it("throws when the stream ends without response.completed", async () => {
    const res = sseResponse([
      { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
      { type: "response.output_text.delta", delta: "partial" },
    ]);
    await expect(async () => {
      for await (const _ of translateResponsesSSE(res, "gpt-5.5")) {
        // drain
      }
    }).rejects.toMatchObject({ message: "stream closed before response.completed" });
  });

  it("throws when an empty stream reaches EOF without response.completed", async () => {
    const res = sseResponse([]);
    await expect(async () => {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    }).rejects.toMatchObject({ message: "stream closed before response.completed" });
  });

  it("includes reasoning_tokens in the terminal usage chunk when reported by the backend", async () => {
    // openaiUsageChunk reads output_tokens_details.reasoning_tokens (lines 595-597, 616-618).
    const res = sseResponse([
      { type: "response.output_text.delta", delta: "Hi" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          usage: {
            input_tokens: 8,
            output_tokens: 20,
            output_tokens_details: { reasoning_tokens: 12 },
          },
        },
      },
    ]);
    const chunks: string[] = [];
    for await (const c of translateResponsesSSE(res, "gpt-5.5")) chunks.push(c);
    const dataFrames = chunks
      .join("")
      .trimEnd()
      .split("\n\n")
      .filter((fr) => fr.startsWith("data:"));
    const doneIdx = dataFrames.findIndex((fr) => fr.includes("[DONE]"));
    const usageFrame = dataFrames[doneIdx - 1] as string;
    expect(JSON.parse(usageFrame.slice(5).trim())).toMatchObject({
      usage: { completion_tokens_details: { reasoning_tokens: 12 } },
    });
  });

  it("re-throws a non-stall reader error unchanged (translateResponsesSSE)", async () => {
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(async () => {
      for await (const _ of translateResponsesSSE(res, "m")) {
        // drain
      }
    }).rejects.toBe(boom);
  });

  it("treats response.incomplete as a length terminal", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "r" } },
      { type: "response.output_text.delta", delta: "partial" },
      {
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          usage: { input_tokens: 9, output_tokens: 4 },
        },
      },
    ]);
    const chunks: string[] = [];
    for await (const chunk of translateResponsesSSE(res, "gpt-5.5")) chunks.push(chunk);

    const joined = chunks.join("");
    expect(joined).toContain('"content":"partial"');
    expect(joined).toContain('"finish_reason":"length"');
    expect(joined).toContain('"prompt_tokens":9');
    expect(joined).toContain('"completion_tokens":4');
    expect(joined).toContain("data: [DONE]");
  });

  it("maps output_item.done function calls and buffers custom tool input deltas", async () => {
    const res = sseResponse([
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "call_fn",
          name: "lookup",
          arguments: '{"q":"done"}',
        },
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_1",
        call_id: "call_custom",
        delta: "*** Begin",
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_1",
        call_id: "call_custom",
        delta: " Patch",
      },
      {
        type: "response.output_item.done",
        item: {
          type: "custom_tool_call",
          id: "ctc_1",
          call_id: "call_custom",
          name: "apply_patch",
          input: "*** Begin Patch",
        },
      },
      { type: "response.completed", response: { status: "completed", usage: {} } },
    ]);
    const chunks: string[] = [];
    for await (const chunk of translateResponsesSSE(res, "gpt-5.6-sol")) chunks.push(chunk);
    const joined = chunks.join("");
    expect(joined).toContain('"id":"call_fn"');
    expect(joined).toContain('"name":"lookup"');
    expect(joined).toContain('{\\"q\\":\\"done\\"}');
    expect(joined).toContain('"id":"call_custom"');
    expect(joined).toContain('"name":"apply_patch"');
    expect(joined).toContain("*** Begin Patch");
    expect(joined).toContain('"finish_reason":"tool_calls"');
  });

  it("marks in-band rate limits and quota failures with upstreamStatus 429", async () => {
    for (const code of ["rate_limit_exceeded", "insufficient_quota"]) {
      const res = sseResponse([
        {
          type: "response.failed",
          response: { error: { code, message: `failed: ${code}` } },
        },
      ]);
      let caught: unknown;
      try {
        for await (const _ of translateResponsesSSE(res, "m")) {
          // drain
        }
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UpstreamError);
      expect((caught as UpstreamError).upstreamStatus).toBe(429);
    }
  });

  it("throws UpstreamError(timeout) and cancels when the stream stalls past idleMs", async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      // One event, then hang so the next read pends and the idle guard fires.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"type":"response.created","response":{}}\n\n'),
          );
        },
        cancel() {
          cancelled = true;
        },
      });
      const res = new Response(stream, { status: 200 });
      const run = (async () => {
        for await (const _ of translateResponsesSSE(res, "m", 500)) {
          // drain
        }
      })();
      const assertion = expect(run).rejects.toMatchObject({ errorClass: "timeout" });
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
      expect(cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("aggregateResponsesStream", () => {
  it("returns at response.completed without waiting on the idle guard (terminal event stops the read)", async () => {
    vi.useFakeTimers();
    try {
      const enc = new TextEncoder();
      const events = [
        'data: {"type":"response.created","response":{"id":"resp_1"}}\n\n',
        'data: {"type":"response.output_text.delta","delta":"hi"}\n\n',
        'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
      ];
      // Terminal event enqueued, then the body is held open (no close): aggregation
      // must break at response.completed, not block on the idle-guarded next read.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const e of events) controller.enqueue(enc.encode(e));
        },
      });
      const res = new Response(stream, { status: 200 });
      const p = aggregateResponsesStream(res, "m", 500);
      // A regression (no break) would pend on the next read and reject here.
      await vi.advanceTimersByTimeAsync(500);
      const out = await p;
      const msg = (out.choices as Array<Record<string, unknown>>)[0]?.message as Record<
        string,
        unknown
      >;
      expect(msg.content).toBe("hi");
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws on response.incomplete instead of returning a truncated completion", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "resp_i" } },
      { type: "response.output_text.delta", delta: "partial" },
      {
        type: "response.incomplete",
        response: {
          status: "incomplete",
          incomplete_details: { reason: "content_filter" },
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      },
    ]);
    await expect(aggregateResponsesStream(res, "m")).rejects.toMatchObject({
      message: "Incomplete response returned, reason: content_filter",
    });
  });

  it("folds text + usage into a single chat response (Codex is stream-only)", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "resp_7" } },
      { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
      { type: "response.output_text.delta", delta: "Hi " },
      { type: "response.output_text.delta", delta: "there" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          usage: {
            input_tokens: 5,
            output_tokens: 2,
            input_tokens_details: { cached_tokens: 1, cache_creation_input_tokens: 1 },
          },
        },
      },
    ]);
    const out = await aggregateResponsesStream(res, "gpt-5.5");
    expect(out.id).toBe("resp_7");
    const msg = (out.choices as Array<Record<string, unknown>>)[0]?.message as Record<
      string,
      unknown
    >;
    expect(msg.content).toBe("Hi there");
    expect((out.choices as Array<Record<string, unknown>>)[0]?.finish_reason).toBe("stop");
    expect(out.usage).toMatchObject({
      prompt_tokens: 5,
      completion_tokens: 2,
      total_tokens: 7,
      prompt_tokens_details: { cached_tokens: 1, cache_creation_tokens: 1 },
    });
  });

  it("folds Responses reasoning deltas onto message.reasoning_content", async () => {
    const res = sseResponse([
      { type: "response.reasoning_summary_text.delta", delta: "think " },
      { type: "response.reasoning_text.delta", delta: "hard" },
      { type: "response.output_text.delta", delta: "done" },
      { type: "response.completed", response: { status: "completed", usage: {} } },
    ]);
    const out = await aggregateResponsesStream(res, "m");
    const msg = (out.choices as Array<Record<string, unknown>>)[0]?.message as Record<
      string,
      unknown
    >;
    expect(msg.content).toBe("done");
    expect(msg.reasoning_content).toBe("think hard");
  });

  it("folds a function_call into tool_calls with finish_reason tool_calls", async () => {
    const res = sseResponse([
      {
        type: "response.output_item.added",
        item: { type: "function_call", call_id: "call_3", name: "run" },
      },
      { type: "response.function_call_arguments.delta", delta: '{"a":1' },
      { type: "response.function_call_arguments.done", arguments: '{"a":1}' },
      { type: "response.completed", response: { status: "completed" } },
    ]);
    const out = await aggregateResponsesStream(res, "m");
    const msg = (out.choices as Array<Record<string, unknown>>)[0]?.message as Record<
      string,
      unknown
    >;
    const calls = msg.tool_calls as Array<Record<string, unknown>>;
    expect(calls[0]).toMatchObject({
      id: "call_3",
      type: "function",
      function: { name: "run", arguments: '{"a":1}' },
    });
    expect((out.choices as Array<Record<string, unknown>>)[0]?.finish_reason).toBe("tool_calls");
  });

  it("folds output_item.done function/custom tool calls and custom input deltas", async () => {
    const res = sseResponse([
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "call_fn",
          name: "lookup",
          arguments: '{"q":"done"}',
        },
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_1",
        call_id: "call_custom",
        delta: "*** Begin",
      },
      {
        type: "response.custom_tool_call_input.delta",
        item_id: "ctc_1",
        call_id: "call_custom",
        delta: " Patch",
      },
      {
        type: "response.output_item.done",
        item: {
          type: "custom_tool_call",
          id: "ctc_1",
          call_id: "call_custom",
          name: "apply_patch",
          input: "*** Begin Patch",
        },
      },
      { type: "response.completed", response: { status: "completed", usage: {} } },
    ]);
    const out = await aggregateResponsesStream(res, "gpt-5.6-sol");
    const message = (out.choices as Array<{ message: Record<string, unknown> }>)[0]?.message;
    expect(message?.tool_calls).toEqual([
      {
        id: "call_fn",
        type: "function",
        function: { name: "lookup", arguments: '{"q":"done"}' },
      },
      {
        id: "call_custom",
        type: "function",
        function: { name: "apply_patch", arguments: "*** Begin Patch" },
      },
    ]);
  });

  it("throws when aggregation reaches EOF without response.completed", async () => {
    const res = sseResponse([{ type: "response.output_text.delta", delta: "partial" }]);
    await expect(aggregateResponsesStream(res, "m")).rejects.toMatchObject({
      message: "stream closed before response.completed",
    });
  });

  it("defaults a tool_call's arguments to '{}' when none were streamed", async () => {
    // toolOrder map: a function_call that never received argument deltas serializes to
    // "{}" (the `tc.arguments || "{}"` fallback).
    const res = sseResponse([
      {
        type: "response.output_item.added",
        item: { type: "function_call", call_id: "c0", name: "noargs" },
      },
      { type: "response.completed", response: { status: "completed" } },
    ]);
    const out = await aggregateResponsesStream(res, "m");
    const msg = (out.choices as Array<Record<string, unknown>>)[0]?.message as Record<
      string,
      unknown
    >;
    const calls = msg.tool_calls as Array<Record<string, unknown>>;
    expect((calls[0]?.function as Record<string, unknown>).arguments).toBe("{}");
  });

  it("throws UpstreamError on an error event mid-aggregation (with the event message)", async () => {
    const res = sseResponse([
      { type: "response.created", response: { id: "r" } },
      { type: "error", message: "aggregation boom" },
    ]);
    let caught: unknown;
    try {
      await aggregateResponsesStream(res, "m");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).message).toBe("aggregation boom");
  });

  it("throws UpstreamError on response.failed using the nested error message (aggregation)", async () => {
    const res = sseResponse([
      { type: "response.failed", response: { error: { message: "nested failure" } } },
    ]);
    await expect(aggregateResponsesStream(res, "m")).rejects.toMatchObject({
      message: "nested failure",
    });
  });

  it("re-throws a non-stall reader error unchanged (aggregateResponsesStream)", async () => {
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(aggregateResponsesStream(res, "m")).rejects.toBe(boom);
  });
});

// readResponsesEvents (the shared low-level SSE event reader): exercises the EOF
// trailing-buffer flush, empty-body short-circuit, and the non-stall reader-error
// re-throw arm directly (the translator + aggregator both consume it).
describe("readResponsesEvents", () => {
  it("parses a CRLF delimiter split across chunks without corrupting UTF-8", async () => {
    const wire = 'data: {"type":"response.output_text.delta","delta":"你好👋"}\r\n\r\n';
    const bytes = new TextEncoder().encode(wire);
    const emojiCut =
      new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"你好').length +
      2;
    const delimiterCut = bytes.length - 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, emojiCut));
        controller.enqueue(bytes.slice(emojiCut, delimiterCut));
        controller.enqueue(bytes.slice(delimiterCut));
        controller.close();
      },
    });
    const events: Record<string, unknown>[] = [];
    for await (const event of readResponsesEvents(
      new Response(body),
      0,
      createResponseWorkAdmission({
        capacityBytes: 1024 * 1024,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    ))
      events.push(event);
    expect(events).toEqual([{ type: "response.output_text.delta", delta: "你好👋" }]);
  });

  it("cancels an unterminated frame when the shared response-work budget is exhausted", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${"x".repeat(64)}`));
      },
      cancel() {
        cancelled = true;
      },
    });
    const admission = createResponseWorkAdmission({
      capacityBytes: 32,
      jsonAmplification: 1,
      minChargeBytes: 1,
    });

    await expect(async () => {
      for await (const _ of readResponsesEvents(new Response(stream), 0, admission)) {
        // drain
      }
    }).rejects.toMatchObject({ errorClass: "upstream_error" });
    expect(cancelled).toBe(true);
    expect(admission.reservedBytes).toBe(0);
  });

  it("flushes a final event held in the buffer when the stream ends without a trailing blank line", async () => {
    // A last frame with NO terminating \n\n stays in `buffer` until EOF; the done-branch
    // decodes + parses it (lines 512-518).
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          enc.encode('data: {"type":"response.created","response":{"id":"r"}}\n\n'),
        );
        // No trailing blank line on this final frame.
        controller.enqueue(
          enc.encode('data: {"type":"response.output_text.delta","delta":"tail"}'),
        );
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const events: Array<Record<string, unknown>> = [];
    for await (const evt of readResponsesEvents(res)) events.push(evt);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: "response.output_text.delta", delta: "tail" });
  });

  it("returns immediately on an empty body", async () => {
    const res = new Response(null, { status: 200 });
    const events: Array<Record<string, unknown>> = [];
    for await (const evt of readResponsesEvents(res)) events.push(evt);
    expect(events).toEqual([]);
  });

  it("skips frames whose data is valid JSON but not an object, and frames with malformed JSON", async () => {
    // A `data:` array (line 473 filter -> null) and a `data:` with broken JSON (the
    // JSON.parse catch -> null, lines 477-479) are both dropped; the real event survives.
    const res = rawSSEResponse(
      [
        "data: [1,2,3]\n\n", // valid JSON, not an object -> skipped
        "data: {broken json\n\n", // unparseable -> catch -> skipped
        'data: {"type":"response.created","response":{"id":"r"}}\n\n',
      ].join(""),
    );
    const events: Array<Record<string, unknown>> = [];
    for await (const evt of readResponsesEvents(res)) events.push(evt);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "response.created" });
  });

  it("ignores a trailing-buffer that is only whitespace at EOF", async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('data: {"type":"response.created","response":{}}\n\n   '));
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const events: Array<Record<string, unknown>> = [];
    for await (const evt of readResponsesEvents(res)) events.push(evt);
    expect(events).toHaveLength(1);
  });

  it("re-throws a non-stall reader error unchanged", async () => {
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(async () => {
      for await (const _ of readResponsesEvents(res)) {
        // drain
      }
    }).rejects.toBe(boom);
  });
});

describe("createCodexResponsesClient", () => {
  it("sends Bearer + account id + Codex originator without obsolete OpenAI-Beta; 401-retries once", async () => {
    let calls = 0;
    const seenAuth: string[] = [];
    let seenAccount = "";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls += 1;
      expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/responses");
      const h = new Headers(init?.headers);
      seenAuth.push(h.get("Authorization") ?? "");
      seenAccount = h.get("chatgpt-account-id") ?? "";
      expect(h.get("originator")).toBe("codex_cli_rs");
      expect(h.get("OpenAI-Beta")).toBeNull();
      const body = JSON.parse(String(init?.body)) as { store: boolean; stream: boolean };
      expect(body.store).toBe(false);
      expect(body.stream).toBe(true);
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return sseResponse([
        { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    });
    let token = jwt("acct_a");
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = jwt("acct_b");
        },
        currentSecrets: () => [token],
      },
      fetch: fetchMock as unknown as typeof fetch,
      responseWorkAdmission: isolatedResponseWorkAdmission(),
    });
    const resp = (await client.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) as Record<string, unknown>;
    expect(calls).toBe(2);
    expect(seenAuth[0]).toContain("Bearer ");
    expect(seenAccount).toBe("acct_b"); // refreshed token's account id on the retry
    expect(
      ((resp.choices as Array<Record<string, unknown>>)[0]?.message as Record<string, unknown>)
        .content,
    ).toBe("ok");
  });

  it("resolves model metadata, sends Lite/FedRAMP headers, and reports X-Models-Etag", async () => {
    let seenHeaders: Headers | null = null;
    let seenBody: Record<string, unknown> | null = null;
    const seenEtags: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seenHeaders = new Headers(init?.headers);
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        [
          `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}\n\n`,
          `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", usage: {} } })}\n\n`,
        ].join(""),
        {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "X-Models-Etag": '"models-v2"',
          },
        },
      );
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: (model) =>
          model === "gpt-5.6-sol"
            ? codexModelInfo({ use_responses_lite: true, default_reasoning_level: "low" })
            : undefined,
        onModelsEtag: (etag) => seenEtags.push(etag),
        isFedramp: true,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
    });

    const headers = seenHeaders as unknown as Headers;
    expect(headers.get("x-openai-internal-codex-responses-lite")).toBe("true");
    expect(headers.get("x-openai-fedramp")).toBe("true");
    expect(seenBody).toMatchObject({
      parallel_tool_calls: false,
      reasoning: { effort: "medium", context: "all_turns" },
    });
    expect(seenBody).not.toHaveProperty("instructions");
    expect(seenEtags).toEqual(['"models-v2"']);
  });

  it("forces service_tier=priority when per-account Fast mode is enabled", async () => {
    let sentBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        { type: "response.output_item.added", item: { type: "message", role: "assistant" } },
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        fastMode: true,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      service_tier: "default",
    });

    expect(sentBody).toEqual(expect.objectContaining({ service_tier: "priority" }));
  });

  it("fires global and per-call response metadata exactly once without perturbing streamed chunks", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          [
            `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "hel" })}\n\n`,
            `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "lo" })}\n\n`,
            `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", usage: {} } })}\n\n`,
          ].join(""),
          {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "x-codex-primary-used-percent": "7",
              "x-codex-primary-reset-after-seconds": "300",
            },
          },
        ),
    );
    const globalSeen: Headers[] = [];
    const callSeen: Headers[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        onResponseMeta: (h) => globalSeen.push(h),
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const ch of client.chatCompletionStream(
      {
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
      },
      { onResponseMeta: (headers) => callSeen.push(headers) },
    )) {
      chunks.push(ch);
    }
    // Both channels fire once, BEFORE/at stream open, with the live quota headers.
    expect(globalSeen).toHaveLength(1);
    expect(callSeen).toHaveLength(1);
    expect(globalSeen[0]?.get("x-codex-primary-used-percent")).toBe("7");
    expect(callSeen[0]?.get("x-codex-primary-used-percent")).toBe("7");
    // The streamed body is untouched: both deltas survive, in order.
    const joined = chunks.join("");
    expect(joined.indexOf("hel")).toBeGreaterThanOrEqual(0);
    expect(joined.indexOf("hel")).toBeLessThan(joined.indexOf("lo"));
  });

  it("sends the Codex session-id/thread-id headers and derives x-client-request-id from thread-id", async () => {
    let seen: Headers | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        sessionId: "sess-abc",
        threadId: "thread-abc",
        userAgent: "helm-codex/9.9.9",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.chatCompletion({ model: "gpt-5.5", messages: [{ role: "user", content: "hi" }] });
    const h = seen as unknown as Headers;
    expect(h.get("user-agent")).toMatch(/^helm-codex\/9\.9\.9 \(.+ .+; .+\) \S+$/);
    expect(h.get("user-agent")).not.toMatch(/\bnode\//i);
    expect(h.get("session-id")).toBe("sess-abc");
    expect(h.get("thread-id")).toBe("thread-abc");
    expect(h.get("x-client-request-id")).toBe("thread-abc");
    expect(h.get("session_id")).toBeNull();
  });

  it("keeps session-id independent from thread-id and x-client-request-id", async () => {
    const seen: Headers[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    });
    const sessionOnly = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        sessionId: "session-only",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const threadOnly = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        threadId: "thread-only",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await sessionOnly.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    });
    await threadOnly.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(seen[0]?.get("session-id")).toBe("session-only");
    expect(seen[0]?.get("thread-id")).toBeNull();
    expect(seen[0]?.get("x-client-request-id")).toBeNull();
    expect(seen[1]?.get("session-id")).toBeNull();
    expect(seen[1]?.get("thread-id")).toBe("thread-only");
    expect(seen[1]?.get("x-client-request-id")).toBe("thread-only");
  });

  it("emits a Codex-format default User-Agent without a Node.js token", async () => {
    let seen = new Headers();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seen = new Headers(init?.headers);
        return sseResponse([
          { type: "response.output_text.delta", delta: "ok" },
          { type: "response.completed", response: { status: "completed", usage: {} } },
        ]);
      }) as unknown as typeof fetch,
    });

    await client.chatCompletion({ model: "gpt-5.5", messages: [{ role: "user", content: "hi" }] });

    expect(seen.get("user-agent")).toContain(
      `codex_cli_rs/${DEFAULT_OPENAI_CODEX_CLIENT_VERSION} (`,
    );
    expect(seen.get("version")).toBe(DEFAULT_OPENAI_CODEX_CLIENT_VERSION);
    expect(seen.get("user-agent")).not.toMatch(/\bnode\//i);
  });

  it("redacts the access token from an echoed upstream error body", async () => {
    const token = jwt("acct_secret_value_1234");
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        currentSecrets: () => [token],
      },
      fetch: (async () =>
        jsonResponse({ error: `leaked ${token}` }, 500)) as unknown as typeof fetch,
    });
    await expect(
      client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ providerRaw: { error: expect.stringContaining("[redacted]") } });
  });

  it("requires getAuthHeader", () => {
    expect(() => createCodexResponsesClient({ config: { baseUrl: "https://x/codex" } })).toThrow(
      /getAuthHeader/,
    );
  });

  it("uses the baseUrl verbatim when it already ends in /responses (no double suffix)", async () => {
    let seenUrl = "";
    const fetchMock = vi.fn(async (url: string) => {
      seenUrl = url;
      return sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex/responses",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.chatCompletion({ model: "gpt-5.5", messages: [{ role: "user", content: "hi" }] });
    expect(seenUrl).toBe("https://chatgpt.com/backend-api/codex/responses");
  });

  it("does not replay a Responses POST after an ambiguous connect/TTFB timeout", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
        const signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      });
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
          timeoutMs: 50,
        },
        fetch: fetchMock as unknown as typeof fetch,
      });
      const run = client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
      const assertion = expect(run).rejects.toMatchObject({
        upstreamStatus: 400,
        providerRaw: {
          error: { code: "response_create_outcome_unknown" },
          http: { lifecycle_phase: "after_send_before_response" },
        },
      });
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does NOT convert an external client abort into a timeout (client disconnect is not a provider failure)", async () => {
    const ext = new AbortController();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        timeoutMs: 600_000,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const run = client.chatCompletion(
      { model: "m", messages: [{ role: "user", content: "x" }] },
      { signal: ext.signal },
    );
    ext.abort();
    const caught = await run.catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(UpstreamError);
  });

  it("does not replay a Responses POST when fetch fails before returning headers", async () => {
    // No response headers does not prove the POST was not accepted upstream.
    const boom = Object.assign(new Error("write ECANCELED"), { code: "ECANCELED" });
    const fetch = vi.fn(async () => {
      throw boom;
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        connectRetries: 2,
        connectRetryBackoffMs: [0, 0],
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(
      client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({
      errorClass: "upstream_error",
      upstreamStatus: 400,
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        http: { lifecycle_phase: "after_send_before_response" },
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("marks translated unary and streaming read failures after HTTP 200 as outcome-unknown", async () => {
    const preamble = 'data: {"type":"response.created","response":{"id":"resp-read"}}\n\n';
    for (const method of ["unary", "stream"] as const) {
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        },
        fetch: (async () =>
          responseThatErrorsAfter(
            preamble,
            new Error(`stream broke: ${method}`),
            "text/event-stream",
          )) as unknown as typeof fetch,
        responseWorkAdmission: isolatedResponseWorkAdmission(),
      });
      const run = async () => {
        if (method === "unary") {
          await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
          return;
        }
        for await (const _ of client.chatCompletionStream({
          model: "m",
          messages: [{ role: "user", content: "x" }],
        })) {
          // drain
        }
      };

      await expect(run()).rejects.toMatchObject({
        upstreamStatus: 400,
        providerRaw: {
          error: { code: "response_create_outcome_unknown" },
          http: { lifecycle_phase: "after_response_before_terminal" },
        },
      });
    }
  });

  it("marks native unary and raw-stream read failures after HTTP 200 as outcome-unknown", async () => {
    const nativeBody = { model: "m", input: [], store: false };
    for (const method of ["unary", "stream"] as const) {
      const body =
        method === "stream"
          ? 'data: {"type":"response.created","response":{"id":"resp-native-read"}}\n\n'
          : "";
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        },
        fetch: (async () =>
          responseThatErrorsAfter(
            body,
            new Error(`native stream broke: ${method}`),
            method === "stream" ? "text/event-stream" : "application/json",
          )) as unknown as typeof fetch,
        responseWorkAdmission: isolatedResponseWorkAdmission(),
      });
      const run = async () => {
        if (method === "unary") {
          await client.nativePassthrough?.(nativeBody);
          return;
        }
        for await (const _ of client.nativePassthroughStream?.({ ...nativeBody, stream: true }) ??
          []) {
          // drain
        }
      };

      await expect(run()).rejects.toMatchObject({
        upstreamStatus: 400,
        providerRaw: {
          error: { code: "response_create_outcome_unknown" },
          http: { lifecycle_phase: "after_response_before_terminal" },
        },
      });
    }
  });

  it("preserves an explicit response.failed as a safe fallback signal", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: (async () =>
        sseResponse([
          { type: "response.created", response: { id: "resp-failed" } },
          {
            type: "response.failed",
            response: { error: { code: "server_error", message: "explicit failure" } },
          },
        ])) as unknown as typeof fetch,
      responseWorkAdmission: isolatedResponseWorkAdmission(),
    });

    await expect(
      client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({
      upstreamStatus: null,
      message: "explicit failure",
      providerRaw: { type: "response.failed" },
    });
  });

  it("preserves unterminated explicit failure frames before a reader error", async () => {
    for (const method of ["unary", "stream"] as const) {
      for (const event of [
        {
          type: "response.failed",
          response: { error: { code: "server_error", message: "explicit failure" } },
        },
        { type: "error", code: "server_error", message: "explicit failure" },
      ]) {
        const client = createCodexResponsesClient({
          config: {
            baseUrl: "https://chatgpt.com/backend-api/codex",
            getAuthHeader: async () => `Bearer ${jwt("acct")}`,
          },
          fetch: (async () =>
            responseThatErrorsAfter(
              `data: ${JSON.stringify(event)}`,
              new Error("stream broke after explicit failure"),
              "text/event-stream",
            )) as unknown as typeof fetch,
          responseWorkAdmission: isolatedResponseWorkAdmission(),
        });
        const run = async () => {
          if (method === "unary") {
            await client.chatCompletion({
              model: "m",
              messages: [{ role: "user", content: "x" }],
            });
            return;
          }
          for await (const _ of client.chatCompletionStream({
            model: "m",
            messages: [{ role: "user", content: "x" }],
          })) {
            // drain
          }
        };

        await expect(run()).rejects.toMatchObject({
          upstreamStatus: null,
          message: "explicit failure",
          providerRaw: { type: event.type },
        });
      }
    }
  });

  it("keeps explicit 503/529 overload retries bounded to three attempts", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("overloaded", { status: 503 }))
        .mockResolvedValueOnce(new Response("overloaded", { status: 529 }))
        .mockResolvedValueOnce(
          sseResponse([
            { type: "response.output_text.delta", delta: "ok" },
            { type: "response.completed", response: { status: "completed", usage: {} } },
          ]),
        );
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        },
        fetch: fetchMock as unknown as typeof fetch,
        responseWorkAdmission: isolatedResponseWorkAdmission(),
      });
      const run = client.chatCompletion({
        model: "m",
        messages: [{ role: "user", content: "x" }],
      });

      await vi.advanceTimersByTimeAsync(4_000);
      await expect(run).resolves.toMatchObject({ choices: [{ message: { content: "ok" } }] });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves a non-JSON upstream error body as raw text in the UpstreamError", async () => {
    // errorFromResponse: res.text() is not JSON -> the raw string is kept (lines 388-390).
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      // 500, not 503: an overload status is deliberately re-issued after a backoff
      // (provider/retry.ts). The subject here is non-JSON body preservation.
      fetch: (async () =>
        new Response("Service Unavailable (plain text)", {
          status: 500,
        })) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    const err = caught as UpstreamError;
    expect(err.upstreamStatus).toBe(500);
    expect(err.providerRaw).toBe("Service Unavailable (plain text)");
  });

  it("swallows a throwing onResponseMeta hook (quota observability never breaks the request)", async () => {
    // fireResponseMeta wraps the hook in try/catch (lines 360-363): a throw is swallowed
    // and the streamed body is unaffected.
    const fetchMock = vi.fn(async () =>
      sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        onResponseMeta: () => {
          throw new Error("hook blew up");
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const out = (await client.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) as Record<string, unknown>;
    expect(
      ((out.choices as Array<Record<string, unknown>>)[0]?.message as Record<string, unknown>)
        .content,
    ).toBe("ok");
  });
});

// readResponsesSSERaw (issue #217, Phase 3): the BYTE-FAITHFUL Responses passthrough
// reader. It yields the upstream Responses SSE body's decoded text VERBATIM — same
// reader pattern (getReader + TextDecoder + readChunkWithIdle idle guard +
// StreamStalledError → UpstreamError("timeout")) as readResponsesEvents, but with NO
// frame splitting and NO translation. The `data:` JSON payload (reasoning.encrypted_content
// included) reaches the client untouched; this ELIMINATES the responses→IR→responses
// round trip (the reasoning/tool mangling source) instead of replacing it.
describe("readResponsesSSERaw", () => {
  it("cancels an unterminated frame when terminal detection exhausts response work", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${"x".repeat(64)}`));
      },
      cancel() {
        cancelled = true;
      },
    });
    const admission = createResponseWorkAdmission({
      capacityBytes: 32,
      jsonAmplification: 1,
      minChargeBytes: 1,
    });

    await expect(async () => {
      for await (const _ of readResponsesSSERaw(new Response(stream), 0, admission)) {
        // drain
      }
    }).rejects.toMatchObject({ errorClass: "upstream_error" });
    expect(cancelled).toBe(true);
    expect(admission.reservedBytes).toBe(0);
  });

  it("yields the upstream SSE chunks VERBATIM (no openai chunk shape, no translation)", async () => {
    // Two distinct upstream writes; each must surface unchanged (raw passthrough, not
    // re-framed per-event, not converted to chat.completion.chunk).
    const enc = new TextEncoder();
    const writes = [
      'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1"}}\n\n',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const w of writes) controller.enqueue(enc.encode(w));
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const chunks: string[] = [];
    for await (const c of readResponsesSSERaw(res)) chunks.push(c);
    // Each decoded chunk equals the upstream write byte-for-byte (no per-event split).
    expect(chunks).toEqual(writes);
    const joined = chunks.join("");
    // Native Responses event names survive; nothing got converted to OpenAI-Chat shape.
    expect(joined).toContain("response.created");
    expect(joined).toContain("response.output_text.delta");
    expect(joined).toContain("response.completed");
    expect(joined).not.toContain("chat.completion.chunk");
  });

  it("stops after response.completed and discards trailing native frames", async () => {
    const completed =
      'data: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n';
    const trailing = 'data: {"type":"response.output_text.delta","delta":"must-not-leak"}\n\n';
    const chunks: string[] = [];

    for await (const chunk of readResponsesSSERaw(rawSSEResponse(completed + trailing))) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).toBe(completed);
  });

  it("rejects an empty body because no response.completed event arrived", async () => {
    const res = new Response(null, { status: 200 });
    await expect(async () => {
      for await (const _ of readResponsesSSERaw(res)) {
        // drain
      }
    }).rejects.toMatchObject({ message: "stream closed before response.completed" });
  });

  it("rejects premature EOF after forwarding partial native events", async () => {
    const partial =
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"partial"}\n\n';
    const res = new Response(partial, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
    const chunks: string[] = [];
    let caught: unknown;

    try {
      for await (const chunk of readResponsesSSERaw(res)) chunks.push(chunk);
    } catch (error) {
      caught = error;
    }

    expect(chunks.join("")).toBe(partial);
    expect(caught).toMatchObject({ message: "stream closed before response.completed" });
  });

  it("forwards response.failed as the single terminal frame and ends normally", async () => {
    const created = 'data: {"type":"response.created","response":{"id":"resp_1"}}\n\n';
    const failed =
      'data: {"type":"response.failed","response":{"error":{"message":"subscription model failed"}}}\n\n';
    const trailing =
      'data: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n';
    const chunks: string[] = [];

    for await (const chunk of readResponsesSSERaw(rawSSEResponse(created + failed + trailing))) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).toBe(created + failed);
  });

  it("forwards response.incomplete as the single terminal frame and ends normally", async () => {
    const incomplete =
      'data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
    const trailing = 'data: {"type":"response.output_text.delta","delta":"must-not-leak"}\n\n';
    const chunks: string[] = [];

    for await (const chunk of readResponsesSSERaw(rawSSEResponse(incomplete + trailing))) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).toBe(incomplete);
  });

  it("re-throws a non-stall reader error unchanged", async () => {
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(async () => {
      for await (const _ of readResponsesSSERaw(res)) {
        // drain
      }
    }).rejects.toBe(boom);
  });

  it("throws UpstreamError(timeout) and cancels when the stream stalls past idleMs", async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      // Emit one chunk then hang (no close) so the next read pends past the deadline.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: response.created\ndata: {"type":"response.created","response":{}}\n\n',
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      });
      const res = new Response(stream, { status: 200 });
      const run = (async () => {
        for await (const _ of readResponsesSSERaw(res, 500)) {
          // drain
        }
      })();
      const assertion = expect(run).rejects.toMatchObject({ errorClass: "timeout" });
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
      expect(cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// nativePassthrough / nativePassthroughStream (issue #217, Phase 3): same-protocol
// Codex Responses passthrough. The inbound /v1/responses body is ALREADY a native
// Responses body (the real Codex CLI supplies store:false + stream:true + include +
// reasoning + tools …), so it is forwarded VERBATIM (NO openaiToResponsesRequest) and
// the upstream's native Responses SSE / JSON is relayed untranslated. The ChatGPT
// Current identity headers (Bearer + chatgpt-account-id + originator) still ride via
// the shared HTTP core, applied automatically to both methods.
describe("createCodexResponsesClient — nativePassthroughStream", () => {
  // A verbatim native Codex Responses STREAMING body, as the real Codex CLI sends it.
  // It carries store:false + stream:true + include + reasoning + tools — passthrough
  // must NOT re-derive, strip, or inject anything (no openaiToResponsesRequest).
  function nativeStreamBody(): Record<string, unknown> {
    return {
      model: "gpt-5.5",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
      instructions: "You are Codex.",
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "high" },
      store: false,
      stream: true,
      tools: [{ type: "function", name: "run", parameters: { type: "object" } }],
      tool_choice: "auto",
      parallel_tool_calls: true,
      text: { verbosity: "low" },
      prompt_cache_key: "codex-sess-1",
    };
  }

  function sseStreamResponse(writes: string[], extraHeaders?: Record<string, string>): Response {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const w of writes) controller.enqueue(enc.encode(w));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", ...extraHeaders },
    });
  }

  it("forwards the native body VERBATIM and yields upstream Responses SSE unchanged", async () => {
    const body = nativeStreamBody();
    let sentBody: unknown;
    const writes = [
      'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1"}}\n\n',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"yo"}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
    ];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return sseStreamResponse(writes);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.nativePassthroughStream?.(body) ?? []) chunks.push(c);
    // Body sent byte-for-byte equal to the input — no openaiToResponsesRequest mangling,
    // no store/stream/include injection (the native body already carries them).
    expect(sentBody).toEqual(body);
    // Each upstream chunk relayed verbatim (native Responses event names, no chat shape).
    expect(chunks).toEqual(writes);
    const joined = chunks.join("");
    expect(joined).toContain("response.created");
    expect(joined).not.toContain("chat.completion.chunk");
  });

  it("overrides native passthrough service_tier when per-account Fast mode is enabled", async () => {
    const body = { ...nativeStreamBody(), service_tier: "default" };
    let sentBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseStreamResponse([
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        fastMode: true,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    for await (const chunk of client.nativePassthroughStream?.(body) ?? []) {
      void chunk;
    }

    expect(sentBody).toEqual(expect.objectContaining({ service_tier: "priority" }));
  });

  it("does NOT call openaiToResponsesRequest (the verbatim body has no instructions rewrite)", async () => {
    // openaiToResponsesRequest would REPLACE instructions/build input from `messages`;
    // passthrough must leave the client's own `instructions` + `input` untouched.
    const body = nativeStreamBody();
    body.instructions = "VERBATIM-INSTRUCTIONS-SENTINEL";
    let sentBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return sseStreamResponse([
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.(body) ?? []) {
      // drain
    }
    expect(sentBody).toEqual(body);
    expect(sentBody?.instructions).toBe("VERBATIM-INSTRUCTIONS-SENTINEL");
  });

  it("applies the current ChatGPT identity headers via the HTTP core", async () => {
    let seen: Headers | null = null;
    let seenUrl = "";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      seenUrl = url;
      return sseStreamResponse([
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_codex")}`,
        sessionId: "sess-z",
        threadId: "thread-z",
        userAgent: "codex_cli_rs/4.5.6 (darwin 24.0; arm64) Apple_Terminal/455",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      // drain
    }
    const h = seen as unknown as Headers;
    expect(seenUrl).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(h.get("Authorization")).toContain("Bearer ");
    // account-id derived by the HTTP core from the access-token JWT claim.
    expect(h.get("chatgpt-account-id")).toBe("acct_codex");
    expect(h.get("originator")).toBe("codex_cli_rs");
    expect(h.get("OpenAI-Beta")).toBeNull();
    expect(h.get("session-id")).toBe("sess-z");
    expect(h.get("thread-id")).toBe("thread-z");
    expect(h.get("x-client-request-id")).toBe("thread-z");
    expect(h.get("version")).toBe("4.5.6");
    expect(h.get("session_id")).toBeNull();
  });

  it("uses persisted ChatGPT identity when the refreshed access token has no identity claims", async () => {
    let seen: Headers | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return sseStreamResponse([
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => "Bearer opaque-access-token",
        getAccountIdentity: () => ({ accountId: "workspace-42", isFedramp: true }),
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    for await (const _ of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      // drain
    }

    const headers = seen as unknown as Headers;
    expect(headers.get("chatgpt-account-id")).toBe("workspace-42");
    expect(headers.get("X-OpenAI-Fedramp")).toBe("true");
  });

  it("preserves Lite developer items detected from a native header or model metadata", async () => {
    const bodies: Record<string, unknown>[] = [];
    const headers: Headers[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      headers.push(new Headers(init?.headers));
      return sseStreamResponse([
        'data: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: (model) =>
          model === "gpt-5.6-terra" ? codexModelInfo({ use_responses_lite: true }) : undefined,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const liteBody = {
      model: "gpt-5.6-terra",
      input: [
        { type: "additional_tools", role: "developer", tools: [] },
        { type: "message", role: "developer", content: "Keep me in input." },
        { type: "message", role: "user", content: "hi" },
      ],
      stream: true,
      store: false,
    };

    for await (const _ of client.nativePassthroughStream?.({
      protocol: "openai_responses",
      body: liteBody,
      headers: { "x-openai-internal-codex-responses-lite": "true" },
      mutations: {},
    }) ?? []) {
      // drain
    }
    for await (const _ of client.nativePassthroughStream?.({
      protocol: "openai_responses",
      body: liteBody,
      headers: {},
      mutations: {},
    }) ?? []) {
      // drain
    }

    expect(bodies).toEqual([
      { ...liteBody, reasoning: { context: "all_turns" }, parallel_tool_calls: false },
      { ...liteBody, reasoning: { context: "all_turns" }, parallel_tool_calls: false },
    ]);
    expect(headers[0]?.get("x-openai-internal-codex-responses-lite")).toBe("true");
    expect(headers[1]?.get("x-openai-internal-codex-responses-lite")).toBe("true");
  });

  it.each([
    false,
    true,
  ])("replays encrypted reasoning without plaintext in Lite (stream=%s)", async (stream) => {
    // Redacted shape of trace 4b84107d: Lite inserts tools AND instructions,
    // so the source reasoning at input[3] becomes the rejected input[5].
    const body = {
      model: "gpt-5.6-sol",
      instructions: "Repository instructions.",
      store: false,
      stream,
      input: [
        {
          type: "message",
          role: "developer",
          content: [
            { type: "input_text", text: "Rule one." },
            { type: "input_text", text: "Rule two." },
          ],
        },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Context." }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Inspect." }] },
        {
          type: "reasoning",
          id: "rs_stable",
          summary: [],
          encrypted_content: "gAAAAAopaque",
          content: [{ type: "reasoning_text", text: "Inspect the repository." }],
        },
        {
          type: "message",
          role: "assistant",
          phase: "commentary",
          content: [{ type: "output_text", text: "I will inspect the repository." }],
        },
        { type: "function_call", call_id: "call_1", name: "exec", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: "ok" },
      ],
    };
    const snapshot = structuredClone(body);
    const sent: Array<{ input: Array<Record<string, unknown>> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return stream
        ? sseResponse([
            { type: "response.completed", response: { status: "completed", usage: {} } },
          ])
        : jsonResponse({ id: "resp_1", object: "response", status: "completed" });
    });
    for (const lite of [true, false]) {
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
          resolveModelInfo: () => codexModelInfo({ use_responses_lite: lite }),
        },
        fetch: fetchMock as unknown as typeof fetch,
      });
      const carrier = {
        protocol: "openai_responses" as const,
        body,
        raw_body: JSON.stringify(body),
        headers: {},
        mutations: {},
      };
      if (stream) {
        for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
          /* drain */
        }
      } else {
        await client.nativePassthrough?.(carrier);
      }
    }
    expect(sent[0]?.input[5]).toEqual({
      type: "reasoning",
      id: "rs_stable",
      summary: [],
      encrypted_content: "gAAAAAopaque",
      content: [],
    });
    expect(sent[0]?.input.slice(6)).toEqual(body.input.slice(4));
    expect(sent[1]?.input).toEqual(body.input);
    expect(body).toEqual(snapshot);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    false,
    true,
  ])("strips DeepSeek ciphertext before Codex Lite replay (stream=%s)", async (stream) => {
    const openaiCipher = `gAAAAA${"B".repeat(80)}`;
    const deepseekCipher = "d8b79690-1120-4bab-b9cb-f053d8ced08a-0";
    const plaintextText = "Let me check the current state of the repository...";
    const plaintext = [{ type: "reasoning_text", text: plaintextText }];
    const body = {
      model: "gpt-6-astra",
      store: false,
      stream,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] },
        {
          type: "reasoning",
          id: "rs_openai",
          summary: [],
          encrypted_content: openaiCipher,
          content: [{ type: "reasoning_text", text: "OpenAI private thought." }],
        },
        {
          type: "reasoning",
          summary: [],
          encrypted_content: deepseekCipher,
          content: plaintext,
        },
        { type: "custom_tool_call", call_id: "call_ds", name: "exec", input: "{}" },
        { type: "custom_tool_call_output", call_id: "call_ds", output: "ok" },
      ],
    };
    const snapshot = structuredClone(body);
    let sent: Record<string, unknown> | undefined;
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return stream
          ? sseResponse([
              { type: "response.completed", response: { status: "completed", usage: {} } },
            ])
          : jsonResponse({ id: "resp_1", object: "response", status: "completed" });
      }) as unknown as typeof fetch,
    });
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: {},
      mutations: {},
    };
    if (stream) {
      for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
        /* drain */
      }
    } else {
      await client.nativePassthrough?.(carrier);
    }
    expect(sent?.input).toEqual([
      { type: "additional_tools", role: "developer", tools: [] },
      body.input[0],
      {
        type: "reasoning",
        id: "rs_openai",
        summary: [],
        encrypted_content: openaiCipher,
        content: [],
      },
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: plaintextText }],
        content: [],
      },
      body.input[3],
      body.input[4],
    ]);
    expect(body).toEqual(snapshot);
  });

  it("folds leftover DeepSeek reasoning_text into summary for Lite (ffc6d4d6)", async () => {
    // After 0.29.25 stripped d8b7…8a-0, input[483].content still had
    // reasoning_text. Lite 400: array_above_max_length (max 0, got 1).
    const plaintext = "Let me check the current state of the repository and the running test.";
    const body = {
      model: "gpt-6-astra",
      store: false,
      stream: true,
      reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
      input: [
        { type: "additional_tools", role: "developer", tools: [] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] },
        {
          type: "reasoning",
          summary: [],
          content: [{ type: "reasoning_text", text: plaintext }],
        },
        { type: "custom_tool_call", call_id: "call_ds", name: "exec", input: "{}" },
      ],
    };
    const snapshot = structuredClone(body);
    let sent: Record<string, unknown> | undefined;
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseResponse([
          { type: "response.completed", response: { status: "completed", usage: {} } },
        ]);
      }) as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.({
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: {},
      mutations: {},
    }) ?? []) {
      /* drain */
    }
    expect(sent?.input).toEqual([
      body.input[0],
      body.input[1],
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: plaintext }],
        content: [],
      },
      body.input[3],
    ]);
    expect(body).toEqual(snapshot);
  });

  it.each([
    false,
    true,
  ])("preserves string input and its reminder on Responses Lite (continuation=%s)", async (continuation) => {
    const text = "归档代号？\n\n<system-reminder>历史资料 ABC-765</system-reminder>";
    const sent: Record<string, unknown>[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return jsonResponse({ id: "resp_1", object: "response", status: "completed" });
      }) as unknown as typeof fetch,
    });
    const body = {
      model: "gpt-6-luna",
      input: text,
      instructions: "Use the evidence.",
      ...(continuation ? { previous_response_id: "resp_prev" } : {}),
    };
    await client.nativePassthrough?.(body);
    const turn = { type: "message", role: "user", content: [{ type: "input_text", text }] };
    expect(sent[0]?.input).toEqual(
      continuation
        ? [turn]
        : [
            { type: "additional_tools", role: "developer", tools: [] },
            {
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text: body.instructions }],
            },
            turn,
          ],
    );
    expect(body.input).toBe(text);
  });

  it("canonicalizes a native GPT-5.6 alias request using dynamic Responses Lite metadata", async () => {
    let sentBody: Record<string, unknown> | null = null;
    let sentHeaders = new Headers();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        resolveModelInfo: (model) =>
          model === "gpt-5.6"
            ? codexModelInfo({
                use_responses_lite: true,
                default_reasoning_level: "medium",
              })
            : undefined,
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentHeaders = new Headers(init?.headers);
        return rawSSEResponse(
          'data: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        );
      }) as unknown as typeof fetch,
    });
    const input = {
      model: "gpt-5.6",
      instructions: "Use the repository instructions.",
      input: [
        {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_image",
              image_url: "https://example.test/image.png",
              detail: "high",
            },
          ],
        },
      ],
      tools: [{ type: "function", name: "run", parameters: { type: "object" } }],
      reasoning: {
        effort: "high",
        mode: "pro",
        context: "current_turn",
      },
      prompt_cache_options: { mode: "explicit", ttl: "24h" },
      parallel_tool_calls: true,
      store: true,
      stream: true,
    };

    for await (const _ of client.nativePassthroughStream?.(input) ?? []) {
      // drain
    }

    const body = sentBody as unknown as Record<string, unknown>;
    expect(body.model).toBe("gpt-5.6-sol");
    expect(body.store).toBe(false);
    expect(body).not.toHaveProperty("instructions");
    expect(body).not.toHaveProperty("tools");
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.reasoning).toEqual({
      effort: "high",
      mode: "pro",
      context: "all_turns",
    });
    expect(body.prompt_cache_options).toEqual({ mode: "explicit", ttl: "24h" });
    expect(body.input).toEqual([
      {
        type: "additional_tools",
        role: "developer",
        tools: [{ type: "function", name: "run", parameters: { type: "object" } }],
      },
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "Use the repository instructions." }],
      },
      {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_image",
            image_url: "https://example.test/image.png",
          },
        ],
      },
    ]);
    expect(sentHeaders.get("x-openai-internal-codex-responses-lite")).toBe("true");
  });

  it("uses provider client identity while preserving native session headers and raw body", async () => {
    const body = nativeStreamBody();
    const rawBody = JSON.stringify(body, null, 2);
    let sentBody = "";
    let seen: Headers | null = null;
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: rawBody,
      headers: {
        authorization: "Bearer client-secret",
        "content-type": "application/json",
        accept: "application/json",
        "openai-beta": "client-beta=1",
        "user-agent": "codex-client/9.9.9",
        version: "1.2.3",
        originator: "codex_vscode",
        "session-id": "client-session",
        "thread-id": "client-thread",
        "x-client-request-id": "client-request-id",
        "x-codex-turn-state": "turn-state-1",
        "x-client-feature": "keep-me",
        "x-helm-trace": "internal",
        "content-length": "999",
      },
      mutations: {},
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = String(init?.body);
      seen = new Headers(init?.headers);
      return sseStreamResponse([
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_carrier")}`,
        sessionId: "sess-z",
        threadId: "thread-z",
        userAgent: "codex_cli_rs/9.9.9 (darwin 24.0; arm64) node/v22.0.0",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    const h = seen as unknown as Headers;
    expect(sentBody).toBe(rawBody);
    expect(h.get("x-client-feature")).toBeNull();
    expect(h.get("Authorization")).toContain("Bearer ");
    expect(h.get("Authorization")).not.toContain("client-secret");
    expect(h.get("chatgpt-account-id")).toBe("acct_carrier");
    expect(h.get("user-agent")).toMatch(/^codex_cli_rs\/9\.9\.9 \(.+ .+; .+\) \S+$/);
    expect(h.get("user-agent")).not.toMatch(/\bnode\//i);
    expect(h.get("version")).toBe("9.9.9");
    expect(h.get("originator")).toBe("codex_cli_rs");
    expect(h.get("session-id")).toBe("client-session");
    expect(h.get("thread-id")).toBe("client-thread");
    expect(h.get("x-client-request-id")).toBe("client-request-id");
    expect(h.get("x-codex-turn-state")).toBe("turn-state-1");
    expect(h.get("session_id")).toBeNull();
    expect(h.get("content-length")).toBeNull();
    expect(h.get("x-helm-trace")).toBeNull();
    expect(h.get("accept")).toBe("application/json");
    expect(h.get("openai-beta")).toBeNull();
    expect(carrier.mutations).toMatchObject({
      auth_replaced: true,
      content_length_recomputed: true,
    });
    expect((carrier.mutations as Record<string, unknown>).headers_dropped).toEqual(
      expect.arrayContaining(["authorization", "content-length", "openai-beta", "x-helm-trace"]),
    );
    expect((carrier.mutations as Record<string, unknown>).headers_overwritten).toEqual(
      expect.arrayContaining(["originator", "user-agent", "version"]),
    );
    expect((carrier.mutations as Record<string, unknown>).headers_overwritten).toEqual(
      expect.not.arrayContaining(["session-id"]),
    );
    expect((carrier.mutations as Record<string, unknown>).headers_overwritten).not.toEqual(
      expect.arrayContaining([
        "accept",
        "session-id",
        "thread-id",
        "x-client-request-id",
        "x-codex-turn-state",
      ]),
    );
  });

  it("keeps provider client headers stable across different callers and a unary 401 retry", async () => {
    const sent: Headers[] = [];
    const audits: unknown[] = [];
    let token = jwt("acct_before_refresh");
    const userAgent = "codex_cli_rs/7.8.9 (Linux 6.8; x64) unknown private-marker";
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = jwt("acct_after_refresh");
        },
        userAgent,
        currentSecrets: () => ["private-marker"],
        installationId: "account-ref",
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        sent.push(new Headers(init?.headers));
        if (sent.length === 1) return jsonResponse({ error: "expired" }, 401);
        return jsonResponse({ id: "response", output: [] });
      }) as unknown as typeof fetch,
    });
    for (const version of ["1.2.3", "99.0.0"]) {
      await client.nativePassthrough?.(
        {
          protocol: "openai_responses",
          body: { model: "gpt-5.5", input: [] },
          headers: {
            "user-agent": `desktop/${version} (Mac OS 15.5; arm64) terminal`,
            version,
            originator: "codex_vscode",
          },
          mutations: {},
        },
        {
          onOutboundRequest: (audit) => {
            audits.push(audit);
            throw new Error("observer unavailable");
          },
        },
      );
    }
    expect(audits).toHaveLength(3);
    expect(audits[2]).toMatchObject({
      transport: "http",
      endpoint: "responses",
      user_agent: userAgent.replace("private-marker", "[redacted]"),
      version: "7.8.9",
      originator: "codex_cli_rs",
      account_ref: "account-ref",
      auth_scheme: "bearer",
      account_header_present: true,
      session_source: "absent",
    });
    expect(JSON.stringify(audits)).not.toContain("acct_after_refresh");
    expect(JSON.stringify(audits)).not.toContain("Bearer");
    expect(JSON.stringify(audits)).not.toContain(token);
    expect(JSON.stringify(audits)).not.toContain("private-marker");
    expect(sent).toHaveLength(3);
    for (const headers of sent) {
      expect(headers.get("user-agent")).toBe(userAgent);
      expect(headers.get("version")).toBe("7.8.9");
      expect(headers.get("originator")).toBe("codex_cli_rs");
    }
    expect(sent[0]?.get("chatgpt-account-id")).toBe("acct_before_refresh");
    expect(sent[1]?.get("chatgpt-account-id")).toBe("acct_after_refresh");
  });

  it("throws UpstreamError with the real upstreamStatus + scrubbed body before the first chunk on a non-2xx", async () => {
    const token = jwt("acct_secret_value_1234");
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        currentSecrets: () => [token],
      },
      fetch: (async () =>
        new Response(JSON.stringify({ error: `rate_limit ${token}` }), {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "42",
            "X-Codex-Primary-Used-Percent": "100",
            "X-Request-Id": `req-${token}`,
            "CF-Ray": "ray-429",
          },
        })) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      for await (const _ of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
        // should never yield
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    const err = caught as UpstreamError;
    expect(err.upstreamStatus).toBe(429);
    expect(err.providerRaw).toEqual({
      body: { error: "rate_limit [redacted]" },
      headers: {
        "cf-ray": "ray-429",
        "retry-after": "42",
        "x-codex-primary-used-percent": "100",
        "x-request-id": "req-[redacted]",
      },
    });
  });

  it("triggers onUnauthorized and replays once on a 401 before yielding", async () => {
    let calls = 0;
    let token = jwt("acct_a");
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      seenAuth.push(new Headers(init?.headers).get("Authorization") ?? "");
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return sseStreamResponse([
        'event: response.created\ndata: {"type":"response.created","response":{"id":"m"}}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = jwt("acct_b");
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      chunks.push(c);
    }
    expect(calls).toBe(2);
    expect(seenAuth[0]).toContain("Bearer ");
    expect(chunks.join("")).toContain("response.created");
  });

  it("fires onResponseMeta exactly once with the upstream quota headers", async () => {
    const fetchMock = vi.fn(async () =>
      sseStreamResponse(
        [
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ],
        { "x-codex-primary-used-percent": "11" },
      ),
    );
    const seen: Headers[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        onResponseMeta: (h) => seen.push(h),
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      // drain
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]?.get("x-codex-primary-used-percent")).toBe("11");
  });

  it("captures the first turn state, replays it within the same turn, and isolates new turns", async () => {
    const seen: Headers[] = [];
    const responseStates = ["turn-state-1", "turn-state-ignored", undefined, undefined];
    let call = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      const state = responseStates[call];
      call += 1;
      return sseStreamResponse(
        [
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ],
        state === undefined ? undefined : { "x-codex-turn-state": state },
      );
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const carrier = (turnId: string) => ({
      protocol: "openai_responses" as const,
      body: nativeStreamBody(),
      headers: {
        "x-codex-turn-metadata": JSON.stringify({ turn_id: turnId }),
      },
      mutations: {},
    });

    for (const turnId of ["turn-a", "turn-a", "turn-b", "turn-a"]) {
      for await (const _ of client.nativePassthroughStream?.(carrier(turnId)) ?? []) {
        // drain
      }
    }

    expect(seen.map((headers) => headers.get("x-codex-turn-state"))).toEqual([
      null,
      "turn-state-1",
      null,
      "turn-state-1",
    ]);
    expect(seen.map((headers) => headers.get("x-codex-turn-metadata"))).toEqual([
      '{"turn_id":"turn-a"}',
      '{"turn_id":"turn-a"}',
      '{"turn_id":"turn-b"}',
      '{"turn_id":"turn-a"}',
    ]);
  });

  // The client's own machine-wide installation id is a CROSS-ACCOUNT fingerprint: every
  // ChatGPT account served from one Codex CLI install would otherwise share it. When the
  // account binds a stable installation id, rewrite it in EVERY place the CLI carries it
  // (header, `client_metadata`, and the turn-metadata JSON in both).
  it("rewrites the client installation id to the per-account id everywhere it rides", async () => {
    let seen = new Headers();
    let sentBody: Record<string, unknown> | null = null;
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        installationId: "11111111-2222-4333-8444-555555555555",
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seen = new Headers(init?.headers);
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseStreamResponse([
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ]);
      }) as unknown as typeof fetch,
    });
    const clientInstall = "25ae6219-e425-402f-b26b-b784b7f9ce5b";
    const turnMetadata = JSON.stringify({
      installation_id: clientInstall,
      session_id: "client-session",
      turn_id: "turn-1",
    });
    const body = {
      ...nativeStreamBody(),
      client_metadata: {
        "x-codex-installation-id": clientInstall,
        "x-codex-turn-metadata": turnMetadata,
        thread_id: "client-thread",
      },
    };
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: {
        "x-codex-installation-id": clientInstall,
        "x-codex-turn-metadata": turnMetadata,
      },
      mutations: {},
    };

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    const installed = "11111111-2222-4333-8444-555555555555";
    expect(seen.get("x-codex-installation-id")).toBe(installed);
    expect(JSON.parse(String(seen.get("x-codex-turn-metadata")))).toMatchObject({
      installation_id: installed,
      session_id: "client-session",
      turn_id: "turn-1",
    });
    const metadata = (sentBody as unknown as { client_metadata: Record<string, string> })
      .client_metadata;
    expect(metadata["x-codex-installation-id"]).toBe(installed);
    expect(JSON.parse(String(metadata["x-codex-turn-metadata"]))).toMatchObject({
      installation_id: installed,
      turn_id: "turn-1",
    });
    // Untouched client fields still ride verbatim.
    expect(metadata.thread_id).toBe("client-thread");
    expect(JSON.stringify(sentBody)).not.toContain(clientInstall);
    expect(carrier.mutations).toMatchObject({
      body_shims_applied: expect.arrayContaining(["codex_installation_id_rebound"]),
    });
    // The id that actually went upstream is RECORDED, not just flagged: an account
    // under review must be answerable with the exact value, long after the request.
    expect(carrier.mutations).toMatchObject({
      codex_installation_id: installed,
      codex_installation_id_client: clientInstall,
      codex_installation_id_source: "rebound",
    });
  });

  it("keeps rewritten turn metadata ByteString-safe when it contains Unicode", async () => {
    let seen = new Headers();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        installationId: "11111111-2222-4333-8444-555555555555",
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        const request = new Request("https://chatgpt.com/backend-api/codex/responses", init);
        seen = request.headers;
        return sseResponse([
          {
            type: "response.completed",
            response: { status: "completed", usage: {} },
          },
        ]);
      }) as unknown as typeof fetch,
    });
    const clientInstall = "25ae6219-e425-402f-b26b-b784b7f9ce5b";
    const turnMetadata = JSON.stringify({
      installation_id: clientInstall,
      workspaces: { "D:\\项目\\dd_t-shuxiang": { has_changes: true } },
    });
    const body = nativeStreamBody();
    const carrier = {
      protocol: "openai_responses" as const,
      body: {
        ...body,
        client_metadata: {
          "x-codex-installation-id": clientInstall,
          "x-codex-turn-metadata": turnMetadata,
        },
      },
      raw_body: JSON.stringify(body),
      headers: {
        "x-codex-installation-id": clientInstall,
        "x-codex-turn-metadata": turnMetadata,
      },
      mutations: {},
    };

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    const metadata = String(seen.get("x-codex-turn-metadata"));
    expect([...metadata].every((character) => character.charCodeAt(0) <= 255)).toBe(true);
    expect(JSON.parse(metadata)).toMatchObject({
      installation_id: "11111111-2222-4333-8444-555555555555",
      workspaces: { "D:\\项目\\dd_t-shuxiang": { has_changes: true } },
    });
  });

  // No rebinding happened, but the id still rode upstream — record it, otherwise a
  // request served with the CLIENT's machine-wide id looks identical to one that
  // carried no id at all.
  it("records the client installation id when no per-account id is bound", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: (async () =>
        sseStreamResponse([
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ])) as unknown as typeof fetch,
    });
    const clientInstall = "25ae6219-e425-402f-b26b-b784b7f9ce5b";
    const body = nativeStreamBody();
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: { "x-codex-installation-id": clientInstall },
      mutations: {},
    };

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    expect(carrier.mutations).toMatchObject({
      codex_installation_id: clientInstall,
      codex_installation_id_source: "client",
    });
  });

  it("leaves the request untouched when the client sends no installation id", async () => {
    let seen = new Headers();
    let sentBody = "";
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        installationId: "11111111-2222-4333-8444-555555555555",
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seen = new Headers(init?.headers);
        sentBody = String(init?.body);
        return sseStreamResponse([
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ]);
      }) as unknown as typeof fetch,
    });
    const body = nativeStreamBody();
    const rawBody = JSON.stringify(body, null, 2);

    for await (const _ of client.nativePassthroughStream?.({
      protocol: "openai_responses" as const,
      body,
      raw_body: rawBody,
      headers: {},
      mutations: {},
    }) ?? []) {
      // drain
    }

    expect(seen.get("x-codex-installation-id")).toBeNull();
    expect(sentBody).toBe(rawBody);
  });

  // "Nothing was sent" must be DISTINGUISHABLE from "we never looked": record the
  // absence explicitly so an operator can tell the rebinding simply had no input.
  it("records absent when the request carries no installation id at all", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        installationId: "11111111-2222-4333-8444-555555555555",
      },
      fetch: (async () =>
        sseStreamResponse([
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ])) as unknown as typeof fetch,
    });
    const body = nativeStreamBody();
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: {},
      mutations: {} as Record<string, unknown>,
    };

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    expect(carrier.mutations.codex_installation_id_source).toBe("absent");
    expect(carrier.mutations.codex_installation_id).toBeUndefined();
  });
});

describe("createCodexResponsesClient — native Responses WebSocket", () => {
  function carrier(
    sessionId: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    return {
      protocol: "openai_responses" as const,
      body,
      headers: {
        [CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER]: sessionId,
        "session-id": "client-session",
        "thread-id": "client-thread",
        "x-client-request-id": "client-thread",
        ...headers,
      },
      mutations: {},
    };
  }

  function fakeConnection(
    replies: Array<Array<Record<string, unknown> | string>>,
    responseHeaders = new Headers({
      "x-models-etag": '"models-ws-1"',
      "x-reasoning-included": "true",
    }),
  ): CodexResponsesWebSocketConnection & {
    sent: string[];
    closeCalls: number;
  } {
    const pending: string[] = [];
    const waiters: Array<(value: string | null) => void> = [];
    const connection = {
      responseHeaders,
      sent: [] as string[],
      closeCalls: 0,
      async send(text: string) {
        connection.sent.push(text);
        const events = replies[connection.sent.length - 1] ?? [];
        for (const event of events) {
          const payload = typeof event === "string" ? event : JSON.stringify(event);
          const waiter = waiters.shift();
          if (waiter) waiter(payload);
          else pending.push(payload);
        }
      },
      async receive() {
        const next = pending.shift();
        if (next !== undefined) return next;
        return await new Promise<string | null>((resolve) => waiters.push(resolve));
      },
      async close() {
        connection.closeCalls += 1;
        for (const waiter of waiters.splice(0)) waiter(null);
      },
    };
    return connection;
  }

  it("downscales oversized inline images without changing non-image input", async () => {
    const pixels = Buffer.alloc(4096 * 64 * 3);
    let seed = 0x1234_5678;
    for (let index = 0; index < pixels.length; index += 1) {
      seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
      pixels[index] = seed & 0xff;
    }
    const source = await sharp(pixels, {
      raw: { width: 4096, height: 64, channels: 3 },
    })
      .png()
      .toBuffer();
    const untouched = { type: "input_text", text: "keep me" };

    const optimized = await optimizeCodexInlineImages(
      {
        input: [
          untouched,
          {
            type: "input_image",
            image_url: `data:image/png;base64,${source.toString("base64")}`,
          },
        ],
      },
      {
        admission: createResponseWorkAdmission({
          capacityBytes: 10_000_000,
          jsonAmplification: 1,
          minChargeBytes: 1,
        }),
        maxEdge: 2048,
      },
    );

    expect(optimized.optimizedImages).toBe(1);
    expect((optimized.value as { input: unknown[] }).input[0]).toBe(untouched);
    const imageUrl =
      (optimized.value as { input: Array<{ image_url?: string }> }).input[1]?.image_url ?? "";
    expect(imageUrl).toMatch(/^data:image\/webp;base64,/);
    const metadata = await sharp(
      Buffer.from(imageUrl.replace(/^data:image\/webp;base64,/, ""), "base64"),
    ).metadata();
    expect(metadata.width).toBe(2048);
    expect(metadata.height).toBe(32);
    expect(metadata.format).toBe("webp");
    expect(
      Buffer.from(imageUrl.replace(/^data:image\/webp;base64,/, ""), "base64").byteLength,
    ).toBeLessThan(source.byteLength);

    const denied = await optimizeCodexInlineImages(
      {
        type: "input_image",
        image_url: `data:image/png;base64,${source.toString("base64")}`,
      },
      {
        admission: createResponseWorkAdmission({
          capacityBytes: 1,
          jsonAmplification: 1,
          minChargeBytes: 1,
        }),
      },
    );
    expect(denied.optimizedImages).toBe(0);

    const charges: number[] = [];
    await optimizeCodexInlineImages(
      {
        type: "input_image",
        image_url: `data:image/png;base64,${source.toString("base64")}`,
      },
      {
        admission: {
          acquire(wireBytes) {
            charges.push(wireBytes);
            return { ok: false, reason: "busy" };
          },
          capacityBytes: 1,
          reservedBytes: 0,
        },
      },
    );
    expect(charges).toEqual([source.byteLength]);
  });

  it("leaves requests below the safety threshold untouched", async () => {
    const imageUrl = "data:image/png;base64,aGVsbG8=";
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-small" } },
        { type: "response.completed", response: { id: "resp-small", status: "completed" } },
      ],
    ]);
    const fetchMock = vi.fn();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_small_request")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
      fetch: fetchMock as unknown as typeof fetch,
      autoCompactRequestBytes: 10_000,
    });

    for await (const _ of client.nativePassthroughStream?.(
      carrier("ingress-small-request", {
        model: "gpt-5.6-sol",
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_image", image_url: imageUrl }],
          },
        ],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // drain
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(connection.sent).toHaveLength(1);
    expect(connection.sent[0]).toContain(imageUrl);
  });

  it("auto-compacts an oversized full-history request before response.create", async () => {
    const captured: string[] = [];
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-compacted" } },
        { type: "response.completed", response: { id: "resp-compacted", status: "completed" } },
      ],
    ]);
    const compactOutput = [
      { type: "message", role: "user", content: [{ type: "input_text", text: "latest" }] },
      { type: "compaction", encrypted_content: "compact-context" },
    ];
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
      return jsonResponse({ output: compactOutput });
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_auto_compact")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
      },
      fetch: fetchMock as unknown as typeof fetch,
      autoCompactRequestBytes: 512,
      responseWorkAdmission: createResponseWorkAdmission({
        capacityBytes: 1_000_000,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    });
    const request = carrier("ingress-auto-compact", {
      model: "gpt-5.6-sol",
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "x".repeat(2_000) }],
        },
      ],
      tools: [{ type: "function", name: "search" }],
      stream: true,
      store: false,
    });

    for await (const _ of client.nativePassthroughStream?.(request, {
      captureUpstream: (body) => captured.push(body),
    }) ?? []) {
      // drain
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(2);
    expect(connection.sent).toHaveLength(1);
    const sent = JSON.parse(connection.sent[0] ?? "{}") as {
      input?: Array<Record<string, unknown>>;
    };
    expect(sent.input?.map((item) => item.type)).toEqual([
      "additional_tools",
      "message",
      "compaction",
    ]);
    expect(JSON.stringify(sent)).not.toContain("x".repeat(100));
    expect(request.mutations).toMatchObject({
      body_shims_applied: expect.arrayContaining(["codex_oversized_request_auto_compacted"]),
    });
  });

  it("keeps the existing transport fallback when automatic compaction fails", async () => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-original" } },
        { type: "response.completed", response: { id: "resp-original", status: "completed" } },
      ],
    ]);
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { message: "compact failed" } }, 400),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_compact_fail_open")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
      fetch: fetchMock as unknown as typeof fetch,
      autoCompactRequestBytes: 128,
    });

    for await (const _ of client.nativePassthroughStream?.(
      carrier("ingress-compact-fail-open", {
        model: "gpt-5.6-sol",
        input: [{ type: "message", role: "user", content: "x".repeat(1_000) }],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // drain
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(connection.sent).toHaveLength(1);
    expect(connection.sent[0]).toContain("x".repeat(100));
  });

  it("holds a websocket response-work lease until the yielded frame is consumed", async () => {
    let releaseCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        throw new Error("legacy receive should not be used");
      },
      async receiveWithWork() {
        return {
          text: JSON.stringify({ type: "response.output_text.delta", delta: "held" }),
          release() {
            releaseCalls += 1;
          },
        };
      },
      async close() {},
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_work_lease")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-work-lease", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    const yielded = await iterator?.next();

    expect(yielded?.value).toContain("response.output_text.delta");
    expect(releaseCalls).toBe(0);
    await iterator?.return?.();
    expect(releaseCalls).toBe(1);
  });

  it("ignores a malformed websocket event without replaying the request", async () => {
    let releaseCalls = 0;
    let receiveCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        throw new Error("legacy receive should not be used");
      },
      async receiveWithWork() {
        receiveCalls += 1;
        return {
          text:
            receiveCalls === 1
              ? "not-json"
              : JSON.stringify({
                  type: "response.completed",
                  response: { id: "resp-after-malformed", status: "completed" },
                }),
          release() {
            releaseCalls += 1;
          },
        };
      },
      async close() {},
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_bad_work")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-bad-work", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    expect((await iterator?.next())?.value).toContain("response.completed");
    expect(releaseCalls).toBe(1);
    expect((await iterator?.next())?.done).toBe(true);
    expect(releaseCalls).toBe(2);
  });

  it("marks a post-send receive timeout without replaying the request", async () => {
    let resolveReceive: ((value: { text: string; release(): void } | null) => void) | undefined;
    let releaseCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        throw new Error("legacy receive should not be used");
      },
      async receiveWithWork() {
        return await new Promise<{ text: string; release(): void } | null>((resolve) => {
          resolveReceive = resolve;
        });
      },
      async close() {},
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_late_work")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        timeoutMs: 5,
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-late-work", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "after_send_before_event" },
      },
    });
    resolveReceive?.({
      text: JSON.stringify({ type: "response.created" }),
      release() {
        releaseCalls += 1;
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(releaseCalls).toBe(1);
  });

  it("does not replay after an ambiguous pre-output websocket write ECANCELED", async () => {
    let firstCloseCalls = 0;
    const first: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        throw Object.assign(new Error("write ECANCELED"), { code: "ECANCELED" });
      },
      async receive() {
        return null;
      },
      async close() {
        firstCloseCalls += 1;
      },
    };
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-retried" } },
        {
          type: "response.completed",
          response: { id: "resp-retried", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ecanceled")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-ecanceled", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
    expect(firstCloseCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("does not replay after a non-transient websocket send callback error", async () => {
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        throw new Error("send callback failed");
      },
      async receive() {
        return null;
      },
      async close() {},
    };
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_send_callback")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 2,
        connectRetryBackoffMs: [0],
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-send-callback", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "send_callback_error" },
      },
    });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("asks the client to recover when a continuation websocket is closed before send", async () => {
    let sendCalls = 0;
    const first = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-parent" } },
        { type: "response.completed", response: { id: "resp-parent", status: "completed" } },
      ],
    ]);
    const originalSend = first.send;
    first.send = async (text) => {
      sendCalls += 1;
      if (sendCalls === 2) throw new CodexResponsesWebSocketNotOpenError();
      await originalSend(text);
    };
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-child" } },
        { type: "response.completed", response: { id: "resp-child", status: "completed" } },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_closed_before_send")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
    });
    const parent = carrier("ingress-closed-before-send", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });
    for await (const _chunk of client.nativePassthroughStream?.(parent) ?? []) {
      // drain parent
    }

    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-closed-before-send", {
          model: "gpt-5.6-sol",
          input: [],
          previous_response_id: "resp-parent",
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: null,
      providerRaw: {
        error: { code: "response_create_not_sent" },
        recovery: { safe_to_replay: true, lifecycle_phase: "before_send" },
      },
    });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("keeps an ambiguous continuation send fail-closed", async () => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-parent-ambiguous" } },
        {
          type: "response.completed",
          response: { id: "resp-parent-ambiguous", status: "completed" },
        },
      ],
    ]);
    const originalSend = connection.send;
    connection.send = async (text) => {
      if (connection.sent.length > 0) {
        throw Object.assign(new Error("write ECANCELED"), { code: "ECANCELED" });
      }
      await originalSend(text);
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ambiguous_continuation")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        connectRetries: 0,
      },
    });
    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-ambiguous-continuation", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // drain parent
    }

    const continuation = client.nativePassthroughStream?.(
      carrier("ingress-ambiguous-continuation", {
        model: "gpt-5.6-sol",
        input: [],
        previous_response_id: "resp-parent-ambiguous",
        stream: true,
        store: false,
      }),
    );
    const continuationIterator = continuation?.[Symbol.asyncIterator]();
    await expect(continuationIterator?.next()).rejects.toMatchObject({
      errorClass: "upstream_error",
      upstreamStatus: 400,
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
  });

  it("falls back to HTTP after a websocket proven closed before send exhausts retries", async () => {
    let closeCalls = 0;
    const connect = vi.fn(
      async (): Promise<CodexResponsesWebSocketConnection> => ({
        responseHeaders: new Headers(),
        async send() {
          throw new CodexResponsesWebSocketNotOpenError();
        },
        async receive() {
          return null;
        },
        async close() {
          closeCalls += 1;
        },
      }),
    );
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      rawSSEResponse(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws_closed_fallback")}`,
        responsesWebSocketConnector: connect,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];

    for await (const chunk of client.nativePassthroughStream?.(
      carrier("ingress-ws-closed-fallback", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(connect).toHaveBeenCalledTimes(3);
    expect(closeCalls).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const fallbackHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(fallbackHeaders.get("authorization")).toBe(`Bearer ${jwt("acct_ws_closed_fallback")}`);
    expect(fallbackHeaders.get("chatgpt-account-id")).toBe("acct_ws_closed_fallback");
    expect(chunks.join("")).toContain("response.completed");
  });

  it("does not replay a response.create after the upstream acknowledged it", async () => {
    let firstCloseCalls = 0;
    let firstReceiveCalls = 0;
    const first: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        firstReceiveCalls += 1;
        return firstReceiveCalls === 1
          ? JSON.stringify({ type: "response.created", response: { id: "resp-closed" } })
          : null;
      },
      async close() {
        firstCloseCalls += 1;
      },
    };
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-recovered" } },
        { type: "response.output_text.delta", delta: "recovered" },
        {
          type: "response.completed",
          response: { id: "resp-recovered", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_preamble_reconnect")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-preamble-reconnect", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
    expect(firstCloseCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("does not replay a response.create when the websocket closes after send but before any event", async () => {
    let sends = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        sends += 1;
      },
      async receive() {
        return null;
      },
      closeInfo() {
        return { code: 1012, reason: "upstream restart" };
      },
      async close() {},
    };
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_post_send_close")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 2,
        connectRetryBackoffMs: [0],
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-post-send-close", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: 400,
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: {
          lifecycle_phase: "after_send_before_event",
          close_code: 1012,
          close_reason: "upstream restart",
        },
      },
    });
    expect(sends).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("falls back to HTTP when the websocket rejects a full-history request as too large", async () => {
    let sends = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        sends += 1;
      },
      async receive() {
        return null;
      },
      closeInfo() {
        return { code: 1009, reason: "" };
      },
      async close() {},
    };
    const fetchMock = vi.fn(async () => new Response(null, { status: 400 }));
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_oversized_ws")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        connectRetries: 2,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-oversized-ws", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({ upstreamStatus: 400 });
    expect(sends).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requests full-history recovery before sending a continuation after HTTP fallback", async () => {
    let sends = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        sends += 1;
      },
      async receive() {
        return null;
      },
      closeInfo() {
        return { code: 1009, reason: "" };
      },
      async close() {},
    };
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const responseId = sentBodies.length === 1 ? "resp-http-parent" : "resp-http-child";
      return rawSSEResponse(
        [
          `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: responseId } })}\n\n`,
          `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: responseId, status: "completed", usage: {} } })}\n\n`,
        ].join(""),
      );
    });
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_oversized_http_session")}`,
        responsesWebSocketConnector: connect,
      },
      fetch: fetchMock as unknown as typeof fetch,
      responseWorkAdmission: createResponseWorkAdmission({
        capacityBytes: 1_000_000,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    });

    for await (const _ of client.nativePassthroughStream?.(
      carrier("ingress-oversized-http-session", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // Establish the HTTP fallback response.
    }
    const continuation = client
      .nativePassthroughStream?.(
        carrier("ingress-oversized-http-session", {
          model: "gpt-5.6-sol",
          input: [{ type: "function_call_output", call_id: "call-parent", output: "ok" }],
          stream: true,
          store: false,
          previous_response_id: "resp-http-parent",
        }),
      )
      [Symbol.asyncIterator]();
    await expect(continuation?.next()).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_not_sent" },
        recovery: {
          safe_to_replay: true,
          lifecycle_phase: "before_send",
          reason: "websocket_session_unavailable",
        },
      },
    });

    expect(connect).toHaveBeenCalledTimes(1);
    expect(sends).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBodies[0]?.previous_response_id).toBeUndefined();
  });

  it.each([
    ["rate-limit", JSON.stringify({ type: "codex.rate_limits", rate_limits: {} })],
    ["malformed", "not-json"],
    ["untyped", JSON.stringify({ unexpected: true })],
  ])("does not fall back to HTTP after receiving a %s websocket frame", async (_label, frame) => {
    let receiveCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        receiveCalls += 1;
        return receiveCalls === 1 ? frame : null;
      },
      closeInfo() {
        return { code: 1009, reason: "" };
      },
      async close() {},
    };
    const fetchMock = vi.fn(async () =>
      rawSSEResponse(
        [
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
        ].join(""),
      ),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_frame_before_1009")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
      fetch: fetchMock as unknown as typeof fetch,
      responseWorkAdmission: createResponseWorkAdmission({
        capacityBytes: 1_000_000,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier(`ingress-frame-before-1009-${_label}`, {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "after_send_before_event", close_code: 1009 },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not report Helm's local close as upstream close metadata", async () => {
    let closeDetails: { code: number; reason: string } | null = null;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        return null;
      },
      closeInfo() {
        return closeDetails;
      },
      async close() {
        closeDetails = { code: 1000, reason: "" };
      },
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_local_close")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-local-close", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    let caught: unknown;
    try {
      await iterator?.next();
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "after_send_before_event" },
      },
    });
    expect((caught as UpstreamError).providerRaw).not.toMatchObject({
      websocket: { close_code: 1000 },
    });
  });

  it("does not retry invalid previous_response_id after the upstream acknowledged it", async () => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-parent" } },
        { type: "response.completed", response: { id: "resp-parent", status: "completed" } },
      ],
      [
        { type: "response.created", response: { id: "resp-acknowledged" } },
        {
          type: "error",
          status: 400,
          error: {
            type: "invalid_request_error",
            message: "Invalid `previous_response_id`.",
          },
        },
      ],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_acknowledged_invalid_previous")}`,
        responsesWebSocketConnector: connect,
      },
    });
    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-acknowledged-invalid-previous", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // Establish the parent on the original websocket.
    }
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-acknowledged-invalid-previous", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          previous_response_id: "resp-parent",
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connection.sent).toHaveLength(2);
  });

  // Prod 2026-12-11: a websocket continuation (previous_response_id lives on the upstream
  // connection) hit an in-band server_is_overloaded and failed at once — it is pinned
  // to its account, and the pool never retried it. The status-less error event reaches
  // the pool's pre-output guard while the connection stays registered, so a same-account
  // retry reuses the same connection and the continuation still resolves.
  it("retries a pinned websocket continuation on the same account and connection", async () => {
    const OVERLOADED = {
      type: "error",
      sequence_number: 3,
      error: {
        type: "service_unavailable_error",
        code: "server_is_overloaded",
        message: "Our servers are currently overloaded. Please try again later.",
        headers: { "retry-after": "2", "retry-after-ms": "1500" },
      },
    };
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-parent" } },
        {
          type: "response.completed",
          response: { id: "resp-parent", status: "completed", usage: {} },
        },
      ],
      [{ type: "response.created", response: { id: "resp-failed" } }, OVERLOADED],
      [
        { type: "response.created", response: { id: "resp-retried" } },
        {
          type: "response.completed",
          response: { id: "resp-retried", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws_overload_retry")}`,
        responsesWebSocketConnector: connect,
      },
    });
    const sibling = vi.fn();
    const delays: number[] = [];
    let nowMs = 1_000;
    const pool = createOAuthPoolClient({
      now: () => nowMs,
      members: [
        { account: "a", priority: 0, schedulable: true, client },
        {
          account: "b",
          priority: 1,
          schedulable: true,
          client: { ...client, nativePassthroughStream: sibling },
        },
      ],
      nativeStreamPreambleClassifier: preOutputClassifierFor("openai_responses"),
      sleep: async (ms) => {
        delays.push(ms);
        nowMs += ms;
      },
    });
    for await (const _ of pool.nativePassthroughStream?.(
      carrier("ingress-ws-overload", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      /* establish the parent on account a */
    }
    const chunks: string[] = [];
    for await (const chunk of pool.nativePassthroughStream?.(
      carrier("ingress-ws-overload", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
        previous_response_id: "resp-parent",
      }),
      { statefulAccount: "a" },
    ) ?? [])
      chunks.push(chunk);

    expect(sibling).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connection.closeCalls).toBe(0);
    expect(connection.sent).toHaveLength(3);
    expect(JSON.parse(connection.sent[2] ?? "{}").previous_response_id).toBe("resp-parent");
    expect(delays).toEqual([1_500]);
    expect(chunks.join("")).toContain("resp-retried");
    expect(chunks.join("")).not.toContain("server_is_overloaded");
  });

  it("does not reconnect after an acknowledged websocket connection-limit error", async () => {
    const first = fakeConnection([
      [
        { type: "response.in_progress" },
        {
          type: "error",
          status: 400,
          error: {
            code: "websocket_connection_limit_reached",
            message: "Create a new websocket connection to continue.",
          },
        },
      ],
    ]);
    const second = fakeConnection([]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const fetchMock = vi.fn();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_acknowledged_connection_limit")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-acknowledged-connection-limit", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("commits repeated websocket preambles instead of buffering them without bound", async () => {
    let receiveCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        receiveCalls += 1;
        return receiveCalls <= 3
          ? JSON.stringify({ type: "response.created", response: { id: `resp-${receiveCalls}` } })
          : null;
      },
      async close() {},
    };
    const fetchMock = vi.fn(async () =>
      rawSSEResponse(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_repeated_preamble")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        connectRetries: 0,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-repeated-preamble", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    expect((await iterator?.next())?.value).toContain("response.created");
    expect(fetchMock).not.toHaveBeenCalled();
    await iterator?.return?.();
  });

  it("recovers a queued same-session request without replaying the ambiguous one", async () => {
    let releaseFirstSend = () => {};
    let markFirstSendStarted = () => {};
    const firstSendStarted = new Promise<void>((resolve) => {
      markFirstSendStarted = resolve;
    });
    const firstSendRelease = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });
    let firstSendCalls = 0;
    const first: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        firstSendCalls += 1;
        if (firstSendCalls > 1) throw new Error("stale websocket reused");
        markFirstSendStarted();
        await firstSendRelease;
        throw Object.assign(new Error("write ECANCELED"), { code: "ECANCELED" });
      },
      async receive() {
        return null;
      },
      async close() {},
    };
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-a" } },
        { type: "response.completed", response: { id: "resp-a", status: "completed" } },
      ],
      [
        { type: "response.created", response: { id: "resp-b" } },
        { type: "response.completed", response: { id: "resp-b", status: "completed" } },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ecanceled_concurrent")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
    });
    const request = carrier("ingress-ecanceled-concurrent", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });
    const drain = async () => {
      const chunks: string[] = [];
      for await (const chunk of client.nativePassthroughStream?.(request) ?? []) chunks.push(chunk);
      return chunks.join("");
    };

    const firstTurn = drain();
    await firstSendStarted;
    const secondTurn = drain();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirstSend();

    const output = await Promise.allSettled([firstTurn, secondTurn]);
    expect(firstSendCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(second.sent).toHaveLength(1);
    expect(output[0]).toMatchObject({
      status: "rejected",
      reason: { providerRaw: { error: { code: "response_create_outcome_unknown" } } },
    });
    expect(output[1]).toMatchObject({ status: "fulfilled" });
    if (output[1]?.status === "fulfilled") {
      expect(output[1].value).toContain("response.completed");
    }
  });

  it("does not send a same-session request aborted while waiting for its lease", async () => {
    let releaseFirstSend = () => {};
    let markFirstSendStarted = () => {};
    const firstSendStarted = new Promise<void>((resolve) => {
      markFirstSendStarted = resolve;
    });
    const firstSendRelease = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-first" } },
        {
          type: "response.completed",
          response: { id: "resp-first", status: "completed" },
        },
      ],
    ]);
    const send = connection.send.bind(connection);
    let sendCalls = 0;
    connection.send = async (text) => {
      sendCalls += 1;
      if (sendCalls === 1) {
        markFirstSendStarted();
        await firstSendRelease;
      }
      await send(text);
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_aborted_lease")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
      },
    });
    const request = carrier("ingress-aborted-lease", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });
    const drain = async (signal?: AbortSignal) => {
      for await (const _chunk of client.nativePassthroughStream?.(request, { signal }) ?? []) {
        // drain
      }
    };

    const firstTurn = drain();
    await firstSendStarted;
    const controller = new AbortController();
    const abortReason = new Error("queued request aborted");
    const secondTurn = drain(controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(abortReason);
    const secondExpectation = expect(secondTurn).rejects.toBe(abortReason);
    releaseFirstSend();

    await Promise.all([firstTurn, secondExpectation]);
    expect(connection.sent).toHaveLength(1);
  });

  it("marks a websocket read ECANCELED after output without retrying", async () => {
    const boom = Object.assign(new Error("read ECANCELED"), { code: "ECANCELED" });
    let receiveCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {},
      async receive() {
        receiveCalls += 1;
        if (receiveCalls === 1) {
          return JSON.stringify({ type: "response.output_text.delta", delta: "started" });
        }
        throw boom;
      },
      async close() {},
    };
    const connect = vi.fn(async () => connection);
    const fetchMock = vi.fn();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ecanceled_receive")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-ecanceled-receive", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    expect((await iterator?.next())?.value).toContain("response.output_text.delta");
    await expect(iterator?.next()).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "after_send_after_output" },
      },
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not reconnect a websocket write ECANCELED after the caller aborts", async () => {
    const controller = new AbortController();
    const abortReason = new Error("client aborted during send");
    let closeCalls = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        controller.abort(abortReason);
        throw Object.assign(new Error("write ECANCELED"), { code: "ECANCELED" });
      },
      async receive() {
        return await new Promise<string | null>(() => {});
      },
      async close() {
        closeCalls += 1;
      },
    };
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_abort_send")}`,
        responsesWebSocketConnector: connect,
        timeoutMs: 10,
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-abort-send", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
        { signal: controller.signal },
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toBe(abortReason);
    expect(closeCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("reuses one upstream websocket for completed and incomplete continuations", async () => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "warm-1" } },
        {
          type: "response.completed",
          response: { id: "warm-1", status: "completed", usage: {} },
        },
      ],
      [
        { type: "response.created", response: { id: "resp-1" } },
        {
          type: "response.output_item.added",
          item: { type: "function_call", call_id: "call-1", name: "exec_command" },
        },
        {
          type: "response.incomplete",
          response: { id: "resp-1", status: "incomplete" },
        },
      ],
      [
        { type: "response.created", response: { id: "resp-2" } },
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: { id: "resp-2", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn(async (_input: CodexResponsesWebSocketConnectInput) => connection);
    const fetchMock = vi.fn();
    const responseMetadata: Headers[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws")}`,
        responsesWebSocketConnector: connect,
        onResponseMeta: (headers) => responseMetadata.push(headers),
        userAgent: "codex_cli_rs/9.9.9",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const requests = [
      carrier(
        "ingress-1",
        {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          generate: false,
        },
        {
          "user-agent": "codex_cli_rs/1.2.3 (Mac OS 15.5; arm64) Apple_Terminal/455",
          version: "1.2.3",
          originator: "codex_vscode",
        },
      ),
      carrier("ingress-1", {
        model: "gpt-5.6-sol",
        input: [{ type: "message", role: "user", content: [] }],
        stream: true,
        store: false,
        previous_response_id: "warm-1",
      }),
      carrier("ingress-1", {
        model: "gpt-5.6-sol",
        input: [{ type: "function_call_output", call_id: "call-1", output: "ok" }],
        stream: true,
        store: false,
        previous_response_id: "resp-1",
      }),
    ];
    const turns: string[] = [];
    const audits: unknown[] = [];
    for (const request of requests) {
      const chunks: string[] = [];
      for await (const chunk of client.nativePassthroughStream?.(request, {
        onOutboundRequest: (audit) => audits.push(audit),
      }) ?? []) {
        chunks.push(chunk);
      }
      turns.push(chunks.join(""));
    }

    expect(audits).toMatchObject([
      { transport: "websocket_handshake", version: "9.9.9" },
      { transport: "websocket_reuse", version: "9.9.9" },
      { transport: "websocket_reuse", version: "9.9.9" },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
    const connectArgs = connect.mock.calls[0]?.[0];
    expect(connectArgs?.url).toBe("wss://chatgpt.com/backend-api/codex/responses");
    expect(new Headers(connectArgs?.headers).get("authorization")).toContain("Bearer ");
    expect(new Headers(connectArgs?.headers).get("chatgpt-account-id")).toBe("acct_ws");
    expect(new Headers(connectArgs?.headers).get("openai-beta")).toBe(
      "responses_websockets=2026-02-06",
    );
    expect(new Headers(connectArgs?.headers).get("user-agent")).toMatch(
      /^codex_cli_rs\/9\.9\.9 \(.+ .+; .+\) \S+$/,
    );
    expect(new Headers(connectArgs?.headers).get("version")).toBe("9.9.9");
    expect(new Headers(connectArgs?.headers).get("originator")).toBe("codex_cli_rs");
    expect(new Headers(connectArgs?.headers).get("session-id")).toBe("client-session");
    expect(
      new Headers(connectArgs?.headers).get(CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER),
    ).toBeNull();
    expect(connection.sent.map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({
        type: "response.create",
        model: "gpt-5.6-sol",
        generate: false,
      }),
      expect.objectContaining({
        type: "response.create",
        previous_response_id: "warm-1",
      }),
      expect.objectContaining({
        type: "response.create",
        previous_response_id: "resp-1",
      }),
    ]);
    expect(turns[0]).toContain("response.completed");
    expect(turns[1]).toContain("function_call");
    expect(turns[1]).toContain("response.incomplete");
    expect(turns[2]).toContain('"delta":"done"');
    expect(responseMetadata).toHaveLength(1);
    expect(responseMetadata[0]?.get("x-models-etag")).toBe('"models-ws-1"');
  });

  it("retries an invalid previous_response_id once on the same websocket before output", async () => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-1" } },
        { type: "response.completed", response: { id: "resp-1", status: "completed" } },
      ],
      [
        {
          type: "error",
          status: 400,
          error: {
            type: "invalid_request_error",
            message: "Invalid `previous_response_id`.",
          },
        },
      ],
      [
        { type: "response.created", response: { id: "resp-2" } },
        { type: "response.completed", response: { id: "resp-2", status: "completed" } },
      ],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_invalid_previous")}`,
        responsesWebSocketConnector: connect,
        connectRetryBackoffMs: [0],
      },
    });

    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-invalid-previous", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // drain
    }
    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      carrier("ingress-invalid-previous", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
        previous_response_id: "resp-1",
      }),
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connection.sent).toHaveLength(3);
    expect(connection.sent.slice(1).map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({ previous_response_id: "resp-1" }),
      expect.objectContaining({ previous_response_id: "resp-1" }),
    ]);
    expect(chunks.join("")).toContain("response.completed");
  });

  it("surfaces a repeated invalid previous_response_id without looping or changing sockets", async () => {
    const invalidPreviousResponseId = {
      type: "error",
      status: 400,
      error: {
        type: "invalid_request_error",
        message: "Invalid `previous_response_id`.",
      },
    };
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-missing" } },
        { type: "response.completed", response: { id: "resp-missing", status: "completed" } },
      ],
      [invalidPreviousResponseId],
      [invalidPreviousResponseId],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_invalid_previous_repeat")}`,
        responsesWebSocketConnector: connect,
        connectRetryBackoffMs: [0],
      },
    });
    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-invalid-previous-repeat", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // Establish the parent on the original websocket.
    }
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-invalid-previous-repeat", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          previous_response_id: "resp-missing",
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: 400,
      message: "Invalid `previous_response_id`.",
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connection.sent).toHaveLength(3);
    expect(connection.closeCalls).toBe(1);
  });

  it("rejects a previous_response_id when its original websocket session is absent", async () => {
    const connect = vi.fn();
    const fetchMock = vi.fn();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_missing_session")}`,
        responsesWebSocketConnector: connect,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-missing-session", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          previous_response_id: "resp-old",
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: null,
      providerRaw: {
        error: { code: "response_create_not_sent" },
        recovery: { safe_to_replay: true, lifecycle_phase: "before_send" },
      },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a previous_response_id created on another live websocket session", async () => {
    const sessionA = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-session-a" } },
        { type: "response.completed", response: { id: "resp-session-a", status: "completed" } },
      ],
    ]);
    const sessionB = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-session-b" } },
        { type: "response.completed", response: { id: "resp-session-b", status: "completed" } },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(sessionA).mockResolvedValueOnce(sessionB);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_cross_session")}`,
        responsesWebSocketConnector: connect,
      },
    });
    for (const sessionId of ["ingress-session-a", "ingress-session-b"]) {
      for await (const _chunk of client.nativePassthroughStream?.(
        carrier(sessionId, {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      ) ?? []) {
        // Establish one response on each live websocket.
      }
    }
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-session-b", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          previous_response_id: "resp-session-a",
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: null,
      providerRaw: {
        error: { code: "response_create_not_sent" },
        recovery: { safe_to_replay: true, lifecycle_phase: "before_send" },
      },
    });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(sessionA.sent).toHaveLength(1);
    expect(sessionB.sent).toHaveLength(1);
  });

  it("does not reconnect or fall back to HTTP when a continuation websocket closes", async () => {
    const replies: Array<Array<Record<string, unknown>>> = [
      [
        { type: "response.created", response: { id: "resp-parent" } },
        { type: "response.completed", response: { id: "resp-parent", status: "completed" } },
      ],
      [],
    ];
    let turn = -1;
    let eventIndex = 0;
    const connection: CodexResponsesWebSocketConnection = {
      responseHeaders: new Headers(),
      async send() {
        turn += 1;
        eventIndex = 0;
      },
      async receive() {
        const event = replies[turn]?.[eventIndex++];
        return event === undefined ? null : JSON.stringify(event);
      },
      closeInfo() {
        return turn === 1 ? { code: 1009, reason: "" } : null;
      },
      async close() {},
    };
    const connect = vi.fn(async () => connection);
    const fetchMock = vi.fn();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_closed_continuation")}`,
        responsesWebSocketConnector: connect,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-closed-continuation", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // Establish the original response on the live websocket.
    }
    const iterator = client
      .nativePassthroughStream?.(
        carrier("ingress-closed-continuation", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
          previous_response_id: "resp-parent",
        }),
      )
      [Symbol.asyncIterator]();

    await expect(iterator?.next()).rejects.toMatchObject({
      upstreamStatus: 400,
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        websocket: { lifecycle_phase: "after_send_before_event" },
      },
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to HTTP after a websocket 426 and keeps the named session on HTTP", async () => {
    const connect = vi.fn(async () => {
      throw new CodexResponsesWebSocketConnectError("upgrade required", {
        status: 426,
        body: JSON.stringify({ error: { message: "websocket unavailable" } }),
      });
    });
    const fetchMock = vi.fn(async () =>
      rawSSEResponse(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_426")}`,
        responsesWebSocketConnector: connect,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const request = carrier("ingress-426", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });

    for (let turn = 0; turn < 2; turn += 1) {
      const chunks: string[] = [];
      for await (const chunk of client.nativePassthroughStream?.(request) ?? []) {
        chunks.push(chunk);
      }
      expect(chunks.join("")).toContain("response.completed");
    }

    expect(connect).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    "response.failed",
    "response.cancelled",
    "error",
  ] as const)("closes the upstream websocket before yielding %s and reconnects after iterator.return", async (terminalType) => {
    const first = fakeConnection([
      [
        {
          type: terminalType,
          ...(terminalType === "error"
            ? { code: "synthetic_error", message: "synthetic websocket error" }
            : {
                response: {
                  status:
                    terminalType === "response.failed"
                      ? "failed"
                      : terminalType === "response.cancelled"
                        ? "cancelled"
                        : "incomplete",
                },
              }),
        },
      ],
      [
        {
          type: "response.completed",
          response: { id: "unexpected-reuse", status: "completed", usage: {} },
        },
      ],
    ]);
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-next" } },
        {
          type: "response.completed",
          response: { id: "resp-next", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_terminal")}`,
        responsesWebSocketConnector: connect,
      },
    });
    const request = carrier("ingress-terminal", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });

    const firstIterator = client.nativePassthroughStream?.(request)[Symbol.asyncIterator]();
    expect(firstIterator).toBeDefined();
    const terminal = await firstIterator?.next();
    expect(terminal).toMatchObject({ done: false });
    expect(terminal?.value).toContain(terminalType);
    expect(first.closeCalls).toBe(1);
    await firstIterator?.return?.();

    const secondTurn: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(request) ?? []) {
      secondTurn.push(chunk);
    }

    expect(connect).toHaveBeenCalledTimes(2);
    expect(secondTurn.join("")).toContain("response.completed");
  });

  it.each([
    ["status", 401],
    ["status_code", 429],
  ] as const)("closes and throws a wrapped websocket error carrying %s=%i", async (statusField, status) => {
    const responseMetadata: Headers[] = [];
    const connection = fakeConnection([
      [
        {
          type: "error",
          [statusField]: status,
          error: {
            code: status === 429 ? "rate_limit_exceeded" : "invalid_api_key",
            message: status === 429 ? "quota exhausted" : "credential rejected",
          },
          headers: {
            "retry-after": 17,
            "x-codex-active-limit": "codex_luna",
            "x-codex-luna-primary-used-percent": 100,
          },
        },
      ],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_wrapped_error")}`,
        responsesWebSocketConnector: connect,
        onResponseMeta: (headers) => responseMetadata.push(headers),
      },
    });
    const iterator = client
      .nativePassthroughStream?.(
        carrier(`ingress-wrapped-${status}`, {
          model: "gpt-5.6-luna",
          input: [],
          stream: true,
          store: false,
        }),
      )
      [Symbol.asyncIterator]();

    let caught: unknown;
    try {
      await iterator?.next();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).upstreamStatus).toBe(status);
    expect((caught as UpstreamError).message).toBe(
      status === 429 ? "quota exhausted" : "credential rejected",
    );
    expect(connection.closeCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
    if (status === 429) {
      expect((caught as UpstreamError).upstreamHeaders).toMatchObject({
        "retry-after": "17",
      });
      expect((caught as UpstreamError).providerRaw).toMatchObject({
        headers: {
          "retry-after": "17",
          "x-codex-active-limit": "codex_luna",
          "x-codex-luna-primary-used-percent": "100",
        },
      });
      expect(
        responseMetadata.some(
          (headers) => headers.get("x-codex-luna-primary-used-percent") === "100",
        ),
      ).toBe(true);
    }
  });

  it("reconnects after websocket_connection_limit_reached and completes the same turn", async () => {
    const first = fakeConnection([
      [
        {
          type: "error",
          status: 400,
          error: {
            code: "websocket_connection_limit_reached",
            message: "Create a new websocket connection to continue.",
          },
        },
      ],
    ]);
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-reconnected" } },
        {
          type: "response.completed",
          response: { id: "resp-reconnected", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_connection_limit")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
    });
    const chunks: string[] = [];

    for await (const chunk of client.nativePassthroughStream?.(
      carrier("ingress-connection-limit", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(first.closeCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(chunks.join("")).toContain("response.completed");
  });

  it("retries a status-less websocket handshake failure then keeps the session on HTTP", async () => {
    const connect = vi.fn(async () => {
      throw new CodexResponsesWebSocketConnectError("socket hang up");
    });
    const fetchMock = vi.fn(async () =>
      rawSSEResponse(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws_fallback")}`,
        responsesWebSocketConnector: connect,
        connectRetries: 2,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const request = carrier("ingress-network-fallback", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });

    for (let turn = 0; turn < 2; turn += 1) {
      const chunks: string[] = [];
      for await (const chunk of client.nativePassthroughStream?.(request) ?? []) {
        chunks.push(chunk);
      }
      expect(chunks.join("")).toContain("response.completed");
    }

    expect(connect).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("consumes codex.rate_limits events and publishes them through response metadata", async () => {
    const connection = fakeConnection([
      [
        {
          type: "codex.rate_limits",
          plan_type: "plus",
          rate_limits: {
            allowed: true,
            limit_reached: false,
            primary: {
              used_percent: 42,
              window_minutes: 60,
              reset_at: 1_700_000_000,
            },
            secondary: null,
          },
          credits: {
            has_credits: true,
            unlimited: false,
            balance: "123",
          },
        },
        { type: "response.created", response: { id: "resp-quota" } },
        {
          type: "response.completed",
          response: { id: "resp-quota", status: "completed", usage: {} },
        },
      ],
    ]);
    const globalMetadata: Headers[] = [];
    const callMetadata: Headers[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_rate_limits")}`,
        responsesWebSocketConnector: vi.fn(async () => connection),
        onResponseMeta: (headers) => globalMetadata.push(headers),
      },
    });
    const chunks: string[] = [];

    for await (const chunk of client.nativePassthroughStream?.(
      carrier("ingress-rate-limits", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
      { onResponseMeta: (headers) => callMetadata.push(headers) },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).not.toContain("codex.rate_limits");
    expect(chunks.join("")).toContain("response.created");
    expect(chunks.join("")).toContain("response.completed");
    for (const metadata of [globalMetadata, callMetadata]) {
      const quota = metadata.find(
        (headers) => headers.get("x-codex-primary-used-percent") === "42",
      );
      expect(quota?.get("x-codex-primary-window-minutes")).toBe("60");
      expect(quota?.get("x-codex-primary-reset-at")).toBe("1700000000");
      expect(quota?.get("x-codex-credits-has-credits")).toBe("true");
      expect(quota?.get("x-codex-credits-unlimited")).toBe("false");
      expect(quota?.get("x-codex-credits-balance")).toBe("123");
      expect(quota?.get("x-codex-plan-type")).toBe("plus");
    }
  });

  it.each([
    ["invalid JSON", "not-json"],
    ["an untyped JSON event", JSON.stringify({ response: { status: "in_progress" } })],
  ])("ignores %s on the upstream websocket", async (_label, malformedEvent) => {
    const connection = fakeConnection([
      [
        malformedEvent,
        { type: "response.created", response: { id: "resp-next" } },
        {
          type: "response.completed",
          response: { id: "resp-next", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn(async () => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_malformed")}`,
        responsesWebSocketConnector: connect,
      },
    });
    const request = carrier("ingress-malformed", {
      model: "gpt-5.6-sol",
      input: [],
      stream: true,
      store: false,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(request) ?? []) {
      chunks.push(chunk);
    }

    expect(connection.closeCalls).toBe(0);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(chunks.join("")).toContain("response.completed");
  });

  it.each([
    "gAAAAAopaque",
    "",
  ])("preserves a Lite continuation with encrypted reasoning '%s' without re-inserting tools", async (encryptedContent) => {
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-1" } },
        { type: "response.completed", response: { id: "resp-1", status: "completed" } },
      ],
      [
        { type: "response.created", response: { id: "resp-2" } },
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: { id: "resp-2", status: "completed", usage: {} },
        },
      ],
    ]);
    const connect = vi.fn(async (_input: CodexResponsesWebSocketConnectInput) => connection);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws_lite")}`,
        responsesWebSocketConnector: connect,
        resolveModelInfo: (model) =>
          model === "gpt-5.6-sol" ? codexModelInfo({ use_responses_lite: true }) : undefined,
      },
    });
    const output = {
      type: "custom_tool_call_output",
      call_id: "call-1",
      output: "HELM_TOOL_OK\n",
    };
    const reasoning = {
      type: "reasoning",
      id: "rs_stable",
      summary: [],
      encrypted_content: encryptedContent,
      content: [{ type: "reasoning_text", text: "Continue." }],
    };

    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-lite-continuation", {
        model: "gpt-5.6-sol",
        input: [],
        stream: true,
        store: false,
      }),
    ) ?? []) {
      // Establish resp-1 on the original websocket.
    }

    for await (const _chunk of client.nativePassthroughStream?.(
      carrier("ingress-lite-continuation", {
        model: "gpt-5.6-sol",
        input: [reasoning, output],
        stream: true,
        store: false,
        previous_response_id: "resp-1",
        client_metadata: {
          ws_request_header_x_openai_internal_codex_responses_lite: "true",
        },
      }),
    ) ?? []) {
      // drain
    }

    expect(connection.sent.slice(1).map((text) => JSON.parse(text))).toEqual([
      expect.objectContaining({
        type: "response.create",
        previous_response_id: "resp-1",
        input: [
          encryptedContent.startsWith("gAAAAA")
            ? { ...reasoning, content: [] }
            : {
                ...reasoning,
                summary: [{ type: "summary_text", text: "Continue." }],
                content: [],
              },
          output,
        ],
      }),
    ]);
  });

  it.each([
    true,
    false,
  ])("handles repeated tool declarations on Lite and standard sockets (Lite=%s)", async (lite) => {
    const connection = fakeConnection(
      ["first", "second", "third"].map((id) => [
        { type: "response.completed", response: { id, status: "completed" } },
      ]),
    );
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct_ws_lite")}`,
        responsesWebSocketConnector: async () => connection,
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: lite }),
      },
    });
    const tools = [
      { type: "function", name: "run", parameters: { type: "object" } },
      { type: "namespace", name: "workspace", tools: [{ type: "function", name: "read" }] },
      { type: "web_search", external_web_access: true },
    ];
    const output = { type: "function_call_output", call_id: "call-1", output: "done" };
    async function send(body: Record<string, unknown>) {
      const request = carrier("ws-tools", {
        model: "gpt-6.2-sol",
        stream: true,
        store: false,
        ...body,
      });
      for await (const _ of client.nativePassthroughStream?.(request) ?? []) {
        // Drain the turn to make its response available for continuation.
      }
    }
    await send({ input: [], tools });
    await send({ previous_response_id: "first", input: [output], tools });
    const [first, second] = connection.sent.map((text) => JSON.parse(text));
    expect(second).toMatchObject({ previous_response_id: "first", input: [output] });
    if (!lite) {
      expect(second.tools).toEqual(tools);
      return;
    }
    expect(first.input[0]).toMatchObject({ type: "additional_tools", tools });
    expect(second).not.toHaveProperty("tools");
    await expect(
      send({ previous_response_id: "second", input: [output], tools: [] }),
    ).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_create_not_sent" },
        recovery: { safe_to_replay: true },
      },
    });
    expect(connection.sent).toHaveLength(2);
  });

  it("closes a named websocket session and reconnects on its next request", async () => {
    const first = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-1" } },
        { type: "response.completed", response: { id: "resp-1", status: "completed" } },
      ],
    ]);
    const second = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-2" } },
        { type: "response.completed", response: { id: "resp-2", status: "completed" } },
      ],
    ]);
    const connect = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        responsesWebSocketConnector: connect,
        userAgent: "codex_cli_rs/7.8.9 (darwin 24.0; arm64) Apple_Terminal/455",
      },
    });
    const request = carrier("ingress-close", {
      model: "gpt-5.6-terra",
      input: [],
      stream: true,
      store: false,
    });

    for await (const _chunk of client.nativePassthroughStream?.(request) ?? []) {
      // drain
    }
    await client.closeResponsesWebSocketSession?.("ingress-close");
    for await (const _chunk of client.nativePassthroughStream?.(request) ?? []) {
      // drain
    }

    expect(first.closeCalls).toBe(1);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(new Headers(connect.mock.calls[0]?.[0].headers).get("version")).toBe("7.8.9");
  });

  it("invalidates and retries the websocket handshake once after a 401", async () => {
    let token = "expired-token";
    const authHeaders: string[] = [];
    const connection = fakeConnection([
      [
        { type: "response.created", response: { id: "resp-ok" } },
        { type: "response.completed", response: { id: "resp-ok", status: "completed" } },
      ],
    ]);
    const connect = vi.fn(async (input: { headers: Record<string, string> }) => {
      authHeaders.push(new Headers(input.headers).get("authorization") ?? "");
      if (authHeaders.length === 1) {
        throw new CodexResponsesWebSocketConnectError("unauthorized", {
          status: 401,
          body: JSON.stringify({ error: { message: "expired" } }),
        });
      }
      return connection;
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = jwt("acct_refreshed");
        },
        responsesWebSocketConnector: connect,
      },
    });

    for await (const _chunk of client.nativePassthroughStream?.(
      carrier(
        "ingress-401",
        { model: "gpt-5.6-luna", input: [], stream: true, store: false },
        { "user-agent": "desktop/99.0.0", version: "99.0.0", originator: "codex_vscode" },
      ),
    ) ?? []) {
      // drain
    }

    expect(connect).toHaveBeenCalledTimes(2);
    expect(authHeaders).toEqual(["Bearer expired-token", `Bearer ${jwt("acct_refreshed")}`]);
    for (const [input] of connect.mock.calls) {
      const headers = new Headers(input.headers);
      expect(headers.get("user-agent")).toContain(
        `codex_cli_rs/${DEFAULT_OPENAI_CODEX_CLIENT_VERSION} (`,
      );
      expect(headers.get("version")).toBe(DEFAULT_OPENAI_CODEX_CLIENT_VERSION);
      expect(headers.get("originator")).toBe("codex_cli_rs");
    }
  });

  it("maps a websocket handshake 429 to an account-scoped UpstreamError", async () => {
    const connect = vi.fn(async () => {
      throw new CodexResponsesWebSocketConnectError("rate limited", {
        status: 429,
        headers: new Headers({
          "retry-after": "17",
          "x-codex-primary-used-percent": "100",
        }),
        body: JSON.stringify({ error: { message: "quota exhausted" } }),
      });
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        responsesWebSocketConnector: connect,
      },
    });

    let caught: unknown;
    try {
      for await (const _chunk of client.nativePassthroughStream?.(
        carrier("ingress-429", {
          model: "gpt-5.6-sol",
          input: [],
          stream: true,
          store: false,
        }),
      ) ?? []) {
        // should not yield
      }
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).upstreamStatus).toBe(429);
    expect((caught as UpstreamError).providerRaw).toEqual({
      body: { error: { message: "quota exhausted" } },
      headers: {
        "retry-after": "17",
        "x-codex-primary-used-percent": "100",
      },
    });
  });
});

describe("createCodexResponsesClient — Images API bridge", () => {
  const clientFor = (
    fetchMock: typeof fetch,
    onUnauthorized?: () => void,
    resolveModelInfo?: () => CodexModelInfo,
  ) =>
    createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        onUnauthorized,
        resolveModelInfo,
      },
      fetch: fetchMock,
      responseWorkAdmission: createResponseWorkAdmission({
        capacityBytes: 1_000_000,
        jsonAmplification: 1,
        minChargeBytes: 1,
      }),
    });

  it.each([
    "generate",
    "edit",
  ] as const)("sends one native %s with no n=1 or Responses fields", async (action) => {
    const resolveModelInfo = vi.fn();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(
        "https://chatgpt.com/backend-api/codex/images/" +
          (action === "edit" ? "edits" : "generations"),
      );
      expect(new Headers(init?.headers).get("chatgpt-account-id")).toBe("acct");
      expect(new Headers(init?.headers).get("accept")).toBe("application/json");
      expect(JSON.parse(String(init?.body))).toEqual({
        model: "gpt-image-2",
        prompt: "paint",
        size: "1024x1024",
        quality: "low",
        ...(action === "edit" ? { images: [{ image_url: "data:image/png;base64,AA==" }] } : {}),
      });
      return Response.json({
        created: 123,
        model: "gpt-image-2",
        data: [{ b64_json: "aW1hZ2U=", encrypted_edit_state: "internal", generation_id: "id" }],
        safety_identifier: "private",
        usage: { input_tokens: 2, output_tokens: 3 },
      });
    });
    const client = clientFor(fetchMock as typeof fetch, undefined, resolveModelInfo);
    const body = {
      model: "gpt-image-2",
      prompt: "paint",
      n: 1,
      size: "1024x1024",
      quality: "low",
      response_format: "b64_json",
    };
    const out =
      action === "edit"
        ? await client.imageEdit?.({
            kind: "json",
            body: { ...body, images: [{ image_url: "data:image/png;base64,AA==" }] },
          })
        : await client.imageGeneration?.(body);
    expect(out).toEqual({
      created: 123,
      data: [{ b64_json: "aW1hZ2U=" }],
      usage: { input_tokens: 2, output_tokens: 3 },
    });
    expect(resolveModelInfo).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("preserves URL output and translates multipart images without the Responses wrapper", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        model: "gpt-image-2",
        prompt: "paint",
        images: [{ image_url: "data:image/png;base64,AQID" }],
      });
      return Response.json({
        created: 123,
        data: [{ b64_json: "aW1hZ2U=" }],
        output_format: "png",
      });
    });
    const out = await clientFor(fetchMock as typeof fetch).imageEdit?.({
      kind: "multipart",
      fields: [
        { name: "model", value: "gpt-image-2" },
        { name: "prompt", value: "paint" },
        { name: "n", value: "1" },
        { name: "response_format", value: "url" },
        {
          name: "image",
          value: new Uint8Array([1, 2, 3]),
          filename: "input.png",
          contentType: "image/png",
        },
      ],
    });
    expect(out?.data).toEqual([{ url: "data:image/png;base64,aW1hZ2U=" }]);
  });

  it("does not retry native failures or expose a partial image list", async () => {
    for (const response of [
      Response.json({ error: { message: "busy" } }, { status: 503 }),
      Response.json({ data: [{ b64_json: "AA==" }, {}] }),
    ]) {
      const post = vi.fn(async () => response);
      await expect(
        clientFor(post as typeof fetch).imageGeneration?.({
          model: "gpt-image-2",
          prompt: "paint",
        }),
      ).rejects.toThrow();
      expect(post).toHaveBeenCalledOnce();
    }
  });

  it.each([
    "",
    " ",
    "bad model",
    "bad\nmodel",
  ])("rejects invalid image controller config %j", (model) => {
    expect(() =>
      createCodexResponsesClient({
        config: {
          baseUrl: "https://upstream.test",
          getAuthHeader: async () => "Bearer fixture",
          imageControllerModel: model,
        },
      }),
    ).toThrow();
  });

  it("preserves native multi-image results with the explicit count", async () => {
    const post = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).n).toBe(2);
      return Response.json({ data: [{ b64_json: "AA==" }, { b64_json: "AA==" }] });
    });
    const out = await clientFor(post as typeof fetch).imageGeneration?.({
      model: "gpt-image-2",
      prompt: "two",
      n: 2,
    });
    expect(out?.data).toHaveLength(2);
  });

  it("maps JSON and multipart edits to input images and a mask", async () => {
    const sent: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse([
        {
          type: "response.completed",
          response: {
            output: [{ type: "image_generation_call", result: "ZWRpdA==" }],
          },
        },
      ]);
    }) as unknown as typeof fetch;
    const client = clientFor(fetchMock);

    await client.imageEdit?.({
      kind: "json",
      body: {
        model: "gpt-image-2",
        prompt: "加一顶红帽子",
        n: 1,
        image: { url: "data:image/png;base64,aW1hZ2U=" },
        mask: { url: "data:image/png;base64,bWFzaw==" },
      },
    });
    await client.imageEdit?.({
      kind: "multipart",
      fields: [
        { name: "model", value: "gpt-image-2" },
        { name: "prompt", value: "改成蓝色" },
        {
          name: "image",
          value: new Uint8Array([1, 2, 3]),
          filename: "input.png",
          contentType: "image/png",
        },
        {
          name: "mask",
          value: new Uint8Array([4, 5]),
          filename: "mask.png",
          contentType: "image/png",
        },
      ],
    });

    expect(sent[0]).not.toHaveProperty("tools.0.n");
    expect(sent[0]).toMatchObject({
      input: [
        {
          content: [
            { type: "input_text", text: "加一顶红帽子" },
            { type: "input_image", image_url: "data:image/png;base64,aW1hZ2U=" },
          ],
        },
      ],
      tools: [
        {
          action: "edit",
          input_image_mask: { image_url: "data:image/png;base64,bWFzaw==" },
        },
      ],
    });
    expect(sent[1]).toMatchObject({
      input: [
        {
          content: [
            { type: "input_text", text: "改成蓝色" },
            { type: "input_image", image_url: "data:image/png;base64,AQID" },
          ],
        },
      ],
      tools: [
        {
          action: "edit",
          input_image_mask: { image_url: "data:image/png;base64,BAU=" },
        },
      ],
    });
  });

  it("never retries an ambiguous image write or a 401", async () => {
    const transportFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(
      clientFor(transportFetch).imageGeneration?.({ model: "gpt-image-2", prompt: "draw" }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(transportFetch).toHaveBeenCalledTimes(1);

    const onUnauthorized = vi.fn();
    const unauthorizedFetch = vi.fn(async () => jsonResponse({ error: "expired" }, 401));
    await expect(
      clientFor(unauthorizedFetch as unknown as typeof fetch, onUnauthorized).imageGeneration?.({
        model: "gpt-image-2",
        prompt: "draw",
      }),
    ).rejects.toMatchObject({ upstreamStatus: 401 });
    expect(unauthorizedFetch).toHaveBeenCalledTimes(1);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});

describe("createCodexResponsesClient — nativePassthrough", () => {
  function nativeBody(): Record<string, unknown> {
    return {
      model: "gpt-5.5",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
      instructions: "You are Codex.",
      include: ["reasoning.encrypted_content"],
      store: false,
    };
  }

  it.each([
    false,
    undefined,
  ])("aggregates native Codex SSE for downstream stream=%s", async (stream) => {
    const body = { ...nativeBody(), ...(stream === undefined ? {} : { stream }) };
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: JSON.stringify(body),
      headers: { accept: "application/json" },
      mutations: {},
    };
    const response = {
      id: "resp_native",
      status: "completed",
      output: [
        { type: "reasoning", encrypted_content: "opaque" },
        { type: "function_call", call_id: "c1", name: "run", arguments: "{}" },
      ],
    };
    const send = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ ...body, stream: true });
      expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
      return sseResponse([{ type: "response.completed", response }]);
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: send as unknown as typeof fetch,
    });
    expect(await client.nativePassthrough?.(carrier)).toEqual(response);
    expect(send).toHaveBeenCalledTimes(1);
    expect(body.stream).toBe(stream);
  });

  it.each([
    "application/json",
    "text/plain",
  ])("reads native SSE bytes labeled %s", async (contentType) => {
    const response = {
      id: "resp_sse",
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }],
    };
    const client = createCodexResponsesClient({
      config: { baseUrl: "https://codex.test", getAuthHeader: async () => "Bearer test" },
      fetch: vi.fn(
        async () =>
          new Response(
            `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response })}\n\n`,
            { headers: { "content-type": contentType } },
          ),
      ),
    });
    expect(await client.nativePassthrough?.(nativeBody())).toEqual(response);
  });

  it("sets all-turn reasoning context on Lite requests without a reasoning object", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://codex.test",
        getAuthHeader: async () => "Bearer test",
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
      },
      fetch: vi.fn(async (_url, init) => {
        expect(JSON.parse(String(init?.body)).reasoning).toEqual({ context: "all_turns" });
        return sseResponse([
          { type: "response.completed", response: { id: "resp_lite", status: "completed" } },
        ]);
      }),
    });
    await client.nativePassthrough?.(nativeBody());
  });

  it("prevents replay when native unary SSE fails after tool output", async () => {
    const send = vi.fn(async () =>
      sseResponse([
        {
          type: "response.output_item.done",
          item: { type: "function_call", call_id: "c1", name: "run", arguments: "{}" },
        },
        {
          type: "response.failed",
          response: { error: { code: "server_is_overloaded", message: "busy" } },
        },
      ]),
    );
    const client = createCodexResponsesClient({
      config: { baseUrl: "https://codex.test", getAuthHeader: async () => "Bearer test" },
      fetch: send,
    });
    await expect(client.nativePassthrough?.(nativeBody())).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
    });
    expect(send).toHaveBeenCalledOnce();
  });

  it("returns the upstream native Responses JSON VERBATIM (no aggregateResponsesStream)", async () => {
    const upstream = {
      id: "resp_pt",
      object: "response",
      status: "completed",
      output: [
        {
          type: "reasoning",
          encrypted_content: "ENC-OPAQUE",
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "native answer" }],
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });
    const out = await client.nativePassthrough?.(nativeBody());
    // Native Responses shape preserved — `output` blocks (incl. encrypted reasoning)
    // survive, no `choices` wrapping.
    expect(out).toEqual(upstream);
  });

  it("throws UpstreamError with upstreamStatus + scrubbed body on a non-2xx", async () => {
    const token = jwt("acct_secret_value_1234");
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${token}`,
        currentSecrets: () => [token],
      },
      fetch: (async () => jsonResponse({ error: `boom ${token}` }, 500)) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await client.nativePassthrough?.(nativeBody());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    const err = caught as UpstreamError;
    expect(err.upstreamStatus).toBe(500);
    expect(JSON.stringify(err.providerRaw)).not.toContain(token);
    expect(JSON.stringify(err.providerRaw)).toContain("[redacted]");
  });

  it("marks an exhausted raw fetch failure outcome-unknown with scrubbed cause details", async () => {
    const secret = "proxy-secret-1234";
    const raw = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(`other side closed ${secret}`), {
        code: "UND_ERR_SOCKET",
      }),
    });
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        currentSecrets: () => [secret],
        connectRetries: 0,
      },
      fetch: (async () => {
        throw raw;
      }) as unknown as typeof fetch,
    });

    let caught: unknown;
    try {
      await client.nativePassthrough?.(nativeBody());
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UpstreamError);
    expect(caught).toMatchObject({
      errorClass: "upstream_error",
      upstreamStatus: 400,
      providerRaw: {
        error: { code: "response_create_outcome_unknown" },
        http: { lifecycle_phase: "after_send_before_response" },
        transport: {
          error: {
            name: "TypeError",
            message: "fetch failed",
            cause: {
              name: "Error",
              code: "UND_ERR_SOCKET",
              message: "other side closed [redacted]",
            },
          },
        },
      },
    });
  });

  it("preserves the bounded-body marker for an oversized Codex HTTP error", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        connectRetries: 0,
      },
      fetch: vi.fn().mockResolvedValue(new Response("x".repeat(70_000), { status: 502 })),
    });

    await expect(client.nativePassthrough?.(nativeBody())).rejects.toMatchObject({
      providerRaw: {
        error: { code: "response_body_too_large", limit_bytes: 65_536 },
      },
    });
  });

  it("preserves a client abort instead of wrapping it as an upstream transport failure", async () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        connectRetries: 0,
      },
      fetch: (async () => {
        throw new DOMException("This operation was aborted", "AbortError");
      }) as unknown as typeof fetch,
    });
    const controller = new AbortController();
    controller.abort();

    let caught: unknown;
    try {
      await client.nativePassthrough?.(nativeBody(), { signal: controller.signal });
    } catch (error) {
      caught = error;
    }

    expect(caught).not.toBeInstanceOf(UpstreamError);
    expect(caught).toMatchObject({ name: "AbortError" });
  });
});

describe("createCodexResponsesClient — responsesCompact", () => {
  it("posts the native carrier to /responses/compact with Codex headers and per-call metadata", async () => {
    const body = {
      model: "gpt-5.6-sol",
      input: [{ type: "message", role: "user", content: "compact this" }],
      instructions: "Keep the useful context.",
      parallel_tool_calls: false,
      reasoning: { effort: "high", summary: "auto", context: "all_turns" },
    };
    const rawBody = JSON.stringify(body, null, 2);
    const carrier = {
      protocol: "openai_responses" as const,
      body,
      raw_body: rawBody,
      headers: {
        authorization: "Bearer client-secret",
        accept: "application/json",
        "user-agent": "codex_cli_rs/1.2.3 (Mac OS 15.5; arm64) Apple_Terminal/455",
        version: "1.2.3",
        originator: "codex_vscode",
        "session-id": "client-session",
        "thread-id": "client-thread",
        "x-client-request-id": "client-request",
        "x-codex-turn-state": "turn-before",
        "x-codex-beta-features": "responses_lite_v2",
        "x-codex-installation-id": "install-1",
        "x-openai-internal-codex-responses-lite": "true",
        "x-openai-fedramp": "true",
        "x-helm-trace": "drop-me",
        "content-length": "999",
      },
      mutations: {},
    };
    let seenUrl = "";
    let seenHeaders = new Headers();
    let seenBody = "";
    const globalMetadata: Headers[] = [];
    const callMetadata: Headers[] = [];
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex/responses",
        getAuthHeader: async () => `Bearer ${jwt("acct_compact")}`,
        sessionId: "provider-session",
        threadId: "provider-thread",
        userAgent: "codex_cli_rs/9.9.9 (darwin 24.0; arm64) node/v22.0.0",
        isFedramp: true,
        resolveModelInfo: () => codexModelInfo({ use_responses_lite: true }),
        onResponseMeta: (headers) => globalMetadata.push(headers),
      },
      fetch: (async (url: string, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = new Headers(init?.headers);
        seenBody = String(init?.body);
        return new Response(JSON.stringify({ output: [{ type: "message", role: "assistant" }] }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-codex-turn-state": "turn-after",
            "x-request-id": "req-compact",
          },
        });
      }) as unknown as typeof fetch,
    });

    const output = await client.responsesCompact?.(carrier, {
      onResponseMeta: (headers) => callMetadata.push(headers),
    });

    expect(output).toEqual({ output: [{ type: "message", role: "assistant" }] });
    expect(seenUrl).toBe("https://chatgpt.com/backend-api/codex/responses/compact");
    expect(JSON.parse(seenBody)).toEqual({
      model: "gpt-5.6-sol",
      input: [
        { type: "additional_tools", role: "developer", tools: [] },
        {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: "Keep the useful context." }],
        },
        { type: "message", role: "user", content: "compact this" },
      ],
      parallel_tool_calls: false,
      reasoning: { effort: "high", summary: "auto", context: "all_turns" },
    });
    expect(seenHeaders.get("authorization")).toContain("Bearer ");
    expect(seenHeaders.get("authorization")).not.toContain("client-secret");
    expect(seenHeaders.get("chatgpt-account-id")).toBe("acct_compact");
    expect(seenHeaders.get("accept")).toBe("application/json");
    expect(seenHeaders.get("user-agent")).toMatch(/^codex_cli_rs\/9\.9\.9 \(.+ .+; .+\) \S+$/);
    expect(seenHeaders.get("version")).toBe("9.9.9");
    expect(seenHeaders.get("originator")).toBe("codex_cli_rs");
    expect(seenHeaders.get("session-id")).toBe("client-session");
    expect(seenHeaders.get("thread-id")).toBe("client-thread");
    expect(seenHeaders.get("x-client-request-id")).toBe("client-request");
    expect(seenHeaders.get("x-codex-turn-state")).toBe("turn-before");
    expect(seenHeaders.get("x-codex-beta-features")).toBe("responses_lite_v2");
    expect(seenHeaders.get("x-codex-installation-id")).toBe("install-1");
    expect(seenHeaders.get("x-openai-internal-codex-responses-lite")).toBe("true");
    expect(seenHeaders.get("x-openai-fedramp")).toBe("true");
    expect(seenHeaders.get("session_id")).toBeNull();
    expect(seenHeaders.get("x-helm-trace")).toBeNull();
    expect(seenHeaders.get("content-length")).toBeNull();
    expect(carrier.mutations).toMatchObject({
      auth_replaced: true,
      content_length_recomputed: true,
      headers_dropped: expect.arrayContaining(["authorization", "content-length", "x-helm-trace"]),
    });
    expect(globalMetadata).toHaveLength(1);
    expect(callMetadata).toHaveLength(1);
    expect(globalMetadata[0]?.get("x-codex-turn-state")).toBe("turn-after");
    expect(callMetadata[0]?.get("x-codex-turn-state")).toBe("turn-after");
  });

  it("uses a Codex-format configured fallback UA when a native carrier has no User-Agent", async () => {
    let seen = new Headers();
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
        userAgent: "codex_cli_rs/1.2.3 (darwin 24.0; arm64) node/v22.0.0",
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seen = new Headers(init?.headers);
        return jsonResponse({ output: [] });
      }) as unknown as typeof fetch,
    });

    await client.responsesCompact?.({
      protocol: "openai_responses",
      body: { model: "gpt-5.5", input: [] },
      headers: {},
      mutations: {},
    });

    expect(seen.get("user-agent")).toMatch(/^codex_cli_rs\/1\.2\.3 \(.+ .+; .+\) \S+$/);
    expect(seen.get("user-agent")).not.toMatch(/\bnode\//i);
    expect(seen.get("version")).toBe("1.2.3");
  });

  it.each([
    "nativePassthrough",
    "responsesCompact",
  ] as const)("handles a %s unary body timeout after HTTP 200 according to replay safety", async (method) => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const signal = init?.signal;
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('{"output":['));
              const abort = () =>
                controller.error(new DOMException("The operation was aborted", "AbortError"));
              if (signal?.aborted) abort();
              else signal?.addEventListener("abort", abort, { once: true });
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });
      const client = createCodexResponsesClient({
        config: {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          getAuthHeader: async () => `Bearer ${jwt("acct")}`,
          timeoutMs: 50,
        },
        fetch: fetchMock as unknown as typeof fetch,
        responseWorkAdmission: isolatedResponseWorkAdmission(),
      });
      const run =
        method === "nativePassthrough"
          ? client.nativePassthrough?.({ model: "gpt-5.5", input: [] })
          : client.responsesCompact?.({ model: "gpt-5.5", input: [] });
      let outcome: unknown = "pending";
      void run?.then(
        (value) => {
          outcome = value;
        },
        (error: unknown) => {
          outcome = error;
        },
      );

      await vi.advanceTimersByTimeAsync(50);
      await Promise.resolve();

      expect(outcome).toBeInstanceOf(UpstreamError);
      expect(outcome).toMatchObject({
        errorClass: "upstream_error",
        upstreamStatus: 400,
        providerRaw: {
          error: { code: "response_create_outcome_unknown" },
          http: { lifecycle_phase: "after_response_before_terminal" },
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

// Sanity (Phase 2, no change): the OAuth pool + serialize-client forward
// nativePassthrough / nativePassthroughStream generically, so a codex pool member
// exposes both methods. The codex client created above defines them as functions —
// the pool's select-then-delegate wiring (pool.test.ts) simply forwards the calls.
describe("createCodexResponsesClient — passthrough methods are defined (pool feature-detect)", () => {
  it("exposes nativePassthrough and nativePassthroughStream as functions", () => {
    const client = createCodexResponsesClient({
      config: {
        baseUrl: "https://chatgpt.com/backend-api/codex",
        getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      },
    });
    expect(typeof client.nativePassthrough).toBe("function");
    expect(typeof client.nativePassthroughStream).toBe("function");
  });
});

describe("createGenericOpenAIResponsesClient — native passthrough", () => {
  it.each([
    ["a network failure", new CodexResponsesWebSocketConnectError("socket hang up")],
    [
      "an upgrade rejection",
      new CodexResponsesWebSocketConnectError("upgrade rejected", {
        status: 499,
        body: "upgrade rejected",
      }),
    ],
  ])("falls back to HTTP before send after %s", async (_label, connectError) => {
    const connect = vi.fn(async () => {
      throw connectError;
    });
    const fetchMock = vi.fn(async () =>
      rawSSEResponse(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{}}}\n\n',
      ),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://helm.test/v1", apiKey: "sk-test" },
      responsesWebSocketConnector: connect,
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];

    for await (const chunk of client.nativePassthroughStream?.({
      protocol: "openai_responses",
      body: { model: "gpt-5.6-sol", input: [], stream: true, store: false },
      headers: { [CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER]: "generic-ws-fallback" },
      mutations: {},
    }) ?? []) {
      chunks.push(chunk);
    }

    expect(connect).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chunks.join("")).toContain("response.completed");
  });

  it("preserves a websocket handshake 429 instead of replaying it over HTTP", async () => {
    const fetchMock = vi.fn();
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://helm.test/v1", apiKey: "sk-test" },
      responsesWebSocketConnector: vi.fn(async () => {
        throw new CodexResponsesWebSocketConnectError("rate limited", {
          status: 429,
          body: JSON.stringify({ error: { message: "quota exhausted" } }),
        });
      }),
      fetch: fetchMock,
    });
    const stream = client.nativePassthroughStream?.({
      protocol: "openai_responses",
      body: { model: "gpt-5.6-sol", input: [], stream: true, store: false },
      headers: { [CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER]: "generic-ws-429" },
      mutations: {},
    });

    await expect(stream?.[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      upstreamStatus: 429,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("injects default native instructions when the opt-in contract requires them", async () => {
    let seenBody: Record<string, unknown> = {};
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: {
        forceSse: true,
        forceStoreFalse: true,
        ensureInstructions: true,
        ensureReasoningEncryptedContent: true,
        rejectPreviousResponseId: true,
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseResponse([
          {
            type: "response.completed",
            response: { id: "r", object: "response", status: "completed", output: [] },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    await client.nativePassthrough?.({ model: "grok", input: "hello" });

    expect(seenBody).toMatchObject({
      instructions: "You are a helpful assistant.",
      include: ["reasoning.encrypted_content"],
      input: "hello",
      stream: true,
      store: false,
    });
  });

  it("drops built-in search call items when the contract requires it (DeepSeek)", async () => {
    // DeepSeek's /v1/responses tolerates unknown item types, but deserializes
    // web_search_call / file_search_call STRICTLY: an echoed-back item 400s with
    // "missing field `queries`" (verified live against api.deepseek.com). Codex
    // replays the whole transcript, so the item must be dropped before the POST.
    let seenBody: Record<string, unknown> = {};
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://deepseek.test/v1", apiKey: "sk-test" },
      requestContract: { dropBuiltInSearchCallItems: true },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      }) as unknown as typeof fetch,
    });

    await client.nativePassthrough?.({
      model: "deepseek-flash",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "web_search_call", id: "ws_1", status: "completed" },
        { type: "file_search_call", id: "fs_1", status: "completed" },
        { type: "function_call", call_id: "c1", name: "calc", arguments: "{}" },
      ],
    });

    expect(seenBody.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      { type: "function_call", call_id: "c1", name: "calc", arguments: "{}" },
    ]);
  });

  it("leaves input untouched when the drop contract is not opted in", async () => {
    let seenBody: Record<string, unknown> = {};
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://generic.test/v1", apiKey: "sk-test" },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      }) as unknown as typeof fetch,
    });

    const input = [{ type: "web_search_call", id: "ws_1", status: "completed" }];
    await client.nativePassthrough?.({ model: "grok", input });

    expect(seenBody.input).toEqual(input);
  });

  // DeepSeek's /v1/responses accepts `type: "custom"` tools ONLY when the tool is
  // named `apply_patch`; anything else 400s with "Unsupported custom tool: 'x'.
  // Only 'apply_patch' is supported." (verified live). A Codex code-mode client
  // drives everything through a custom tool literally named `exec`, so without a
  // translation the tool cannot be declared at all — and a transcript full of
  // custom_tool_call items with NO matching tool declared makes the model give up
  // on the protocol and emit its private DSML markers as plain output_text
  // (reproduced 5/5 by replaying a real 480-item transcript). Translating the
  // unsupported custom tools to equivalent single-string function tools keeps the
  // declaration and the history consistent, and the model then answers in the
  // standard function_call protocol (verified live 3/3, no DSML).
  describe("unsupported custom tool translation (DeepSeek)", () => {
    const EXEC_CUSTOM = { type: "custom", name: "exec", description: "Run JS." };

    function translatingClient(onBody: (body: Record<string, unknown>) => Response) {
      return createGenericOpenAIResponsesClient({
        config: { baseUrl: "https://deepseek.test/v1", apiKey: "sk-test" },
        requestContract: {
          translateUnsupportedCustomTools: true,
          fillMissingFunctionCallOutputCallId: true,
          dropUnpairedFunctionCallOutputs: true,
          disableThinkingOnOpaqueReasoningHistory: true,
        },
        fetch: (async (_url: string, init?: RequestInit) =>
          onBody(
            JSON.parse(String(init?.body)) as Record<string, unknown>,
          )) as unknown as typeof fetch,
      });
    }

    it("rewrites an unsupported custom tool into a single-string function tool", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM, { type: "custom", name: "apply_patch", description: "patch" }],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
      });

      expect(seen.tools).toEqual([
        {
          type: "function",
          name: "exec",
          description: "Run JS.",
          parameters: {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
            additionalProperties: false,
          },
        },
        // apply_patch is the one custom tool DeepSeek accepts — left alone.
        { type: "custom", name: "apply_patch", description: "patch" },
      ]);
    });

    it("rewrites the echoed custom_tool_call history to match the translated tools", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        input: [
          { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "exec", input: "ls" },
          { type: "custom_tool_call_output", call_id: "call_1", output: "a.txt" },
          // A call for a tool that was NOT translated must stay verbatim.
          {
            type: "custom_tool_call",
            id: "ctc_2",
            call_id: "call_2",
            name: "apply_patch",
            input: "p",
          },
        ],
      });

      expect(seen.input).toEqual([
        {
          type: "function_call",
          id: "ctc_1",
          call_id: "call_1",
          name: "exec",
          arguments: JSON.stringify({ input: "ls" }),
        },
        { type: "function_call_output", call_id: "call_1", output: "a.txt" },
        {
          type: "custom_tool_call",
          id: "ctc_2",
          call_id: "call_2",
          name: "apply_patch",
          input: "p",
        },
      ]);
    });

    it.each([false, true])("preserves tool-result image parts (stream=%s)", async (stream) => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        const response = { id: "r", object: "response", status: "completed", output: [] };
        return stream
          ? sseResponse([{ type: "response.completed", response }])
          : jsonResponse(response);
      });
      const output = [
        { type: "input_text", text: "Screenshot follows" },
        { type: "input_image", image_url: "https://example.com/image.png", detail: "high" },
        { type: "input_image", file_id: "file-api-test" },
        { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
      ];
      const body = {
        model: "deepseek-flash",
        input: [
          { type: "additional_tools", tools: [{ type: "namespace", tools: [EXEC_CUSTOM] }] },
          { type: "custom_tool_call", call_id: "c1", name: "exec", input: "screenshot()" },
          { type: "custom_tool_call_output", call_id: "c1", output },
        ],
      };
      let captured = "";
      const opts = {
        captureUpstream: (wire: string) => {
          captured = wire;
        },
      };
      if (stream) {
        const frames = client.nativePassthroughStream?.(body, opts);
        if (!frames) throw new Error("stream_unavailable");
        for await (const _frame of frames) {
          /* drain */
        }
      } else {
        await client.nativePassthrough?.(body, opts);
      }
      expect((seen.input as unknown[])[2]).toEqual({
        type: "function_call_output",
        call_id: "c1",
        output,
      });
      expect(JSON.parse(captured)).toEqual(seen);
      expect(body.input[2]).toEqual({ type: "custom_tool_call_output", call_id: "c1", output });
    });

    it("preserves DeepSeek tool images during custom-tool translation", async () => {
      const source = await sharp({
        create: { width: 4096, height: 64, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      const image = {
        type: "input_image",
        image_url: `data:image/png;base64,${source.toString("base64")}`,
        detail: "high",
      };
      const body = {
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        input: [
          { type: "custom_tool_call", call_id: "c1", name: "exec", input: "screenshot()" },
          {
            type: "custom_tool_call_output",
            call_id: "c1",
            output: [{ type: "input_text", text: "Screenshot" }, image],
          },
        ],
      };
      let seen: Record<string, unknown> = {};
      const onBody = (wire: Record<string, unknown>) => {
        seen = wire;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      };
      await translatingClient(onBody).nativePassthrough?.(body);
      const parts =
        (seen.input as Array<{ output: Array<Record<string, unknown>> }>)[1]?.output ?? [];
      expect(parts[0]).toEqual({ type: "input_text", text: "Screenshot" });
      expect(parts[1]?.image_url).toBe(image.image_url);
      expect(parts[1]?.detail).toBe("high");
      expect(body.input[1]?.output?.[1]).toBe(image);
      expect(image.image_url).toBe(`data:image/png;base64,${source.toString("base64")}`);

      const generic = createGenericOpenAIResponsesClient({
        config: { baseUrl: "https://generic.test/v1", apiKey: "sk-test" },
        fetch: (async (_url, init) => onBody(JSON.parse(String(init?.body)))) as typeof fetch,
      });
      await generic.nativePassthrough?.(body);
      expect(seen).toEqual(body);
    });

    it("translates the unary function_call response back to a custom_tool_call", async () => {
      const client = translatingClient(() =>
        jsonResponse({
          id: "r",
          object: "response",
          status: "completed",
          output: [
            {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "exec",
              arguments: JSON.stringify({ input: 'text(await tools.exec_command({cmd:"ls"}))' }),
            },
          ],
        }),
      );

      const res = (await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
      })) as { output: Record<string, unknown>[] };

      expect(res.output).toEqual([
        {
          type: "custom_tool_call",
          id: "fc_1",
          call_id: "call_1",
          name: "exec",
          input: 'text(await tools.exec_command({cmd:"ls"}))',
        },
      ]);
    });

    it("leaves an untranslated tool's function_call response alone", async () => {
      const call = {
        type: "function_call",
        id: "fc_2",
        call_id: "call_2",
        name: "sleep",
        arguments: '{"ms":10}',
      };
      const client = translatingClient(() =>
        jsonResponse({ id: "r", object: "response", status: "completed", output: [call] }),
      );

      const res = (await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM, { type: "function", name: "sleep", parameters: {} }],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
      })) as { output: Record<string, unknown>[] };

      expect(res.output).toEqual([call]);
    });

    it("translates the streamed function_call frames back to custom_tool_call frames", async () => {
      const args = JSON.stringify({ input: 'text(await tools.exec_command({cmd:"ls -la"}))' });
      const client = translatingClient(() =>
        sseResponse([
          { type: "response.created", response: { id: "r" } },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "exec",
              arguments: "",
              status: "in_progress",
            },
          },
          // The arguments arrive as raw byte slices of the JSON envelope; a slice
          // can split an escape sequence, so they are buffered until `.done`.
          ...[...args].map((ch) => ({
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            output_index: 0,
            delta: ch,
          })),
          {
            type: "response.function_call_arguments.done",
            item_id: "fc_1",
            output_index: 0,
            arguments: args,
          },
          {
            type: "response.output_item.done",
            output_index: 0,
            item: {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "exec",
              arguments: args,
              status: "completed",
            },
          },
          { type: "response.completed", response: { id: "r", status: "completed" } },
        ]),
      );

      const frames: string[] = [];
      const stream = client.nativePassthroughStream?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
        stream: true,
      });
      if (stream === undefined) throw new Error("stream_unavailable");
      for await (const frame of stream) frames.push(frame);

      const events = frames
        .join("")
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);

      const inner = 'text(await tools.exec_command({cmd:"ls -la"}))';
      expect(events.map((e) => e.type)).toEqual([
        "response.created",
        "response.output_item.added",
        "response.custom_tool_call_input.delta",
        "response.custom_tool_call_input.done",
        "response.output_item.done",
        "response.completed",
      ]);
      expect(events[1]?.item).toEqual({
        type: "custom_tool_call",
        id: "fc_1",
        call_id: "call_1",
        name: "exec",
        input: "",
        status: "in_progress",
      });
      // ponytail: the per-character deltas are buffered and emitted once, so the
      // client sees one input delta instead of 45. Incremental re-emission needs a
      // streaming JSON-string decoder; add it if a tool's input is slow enough that
      // the client must render it as it arrives.
      expect(events[2]).toEqual({
        type: "response.custom_tool_call_input.delta",
        item_id: "fc_1",
        output_index: 0,
        delta: inner,
      });
      expect(events[3]).toEqual({
        type: "response.custom_tool_call_input.done",
        item_id: "fc_1",
        output_index: 0,
        input: inner,
      });
      expect(events[4]?.item).toEqual({
        type: "custom_tool_call",
        id: "fc_1",
        call_id: "call_1",
        name: "exec",
        input: inner,
        status: "completed",
      });
    });

    // A real Codex code-mode client does NOT declare its tools in the top-level
    // `tools` field. It sends an `additional_tools` INPUT item holding `namespace`
    // groups, each with its own nested tool list (verified against a captured
    // production body: top-level `tools` was absent, 13 tools lived under 4
    // namespaces). DeepSeek ignores that unknown item entirely, so the tools are
    // invisible to it — which is exactly the "calls to an undeclared tool" state
    // that makes the model leak DSML. Hoisting every nested tool into a flat
    // top-level `tools` (translating the unsupported custom ones) fixes it;
    // verified live 3/3 clean on the transcript that used to leak.
    it("hoists tools out of an additional_tools item into a flat top-level tools list", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      const additionalTools = {
        type: "additional_tools",
        id: "at_1",
        role: "developer",
        tools: [
          {
            type: "namespace",
            name: "functions",
            description: "",
            tools: [EXEC_CUSTOM, { type: "function", name: "wait", parameters: {} }],
          },
          {
            type: "namespace",
            name: "clock",
            tools: [{ type: "function", name: "sleep", parameters: {} }],
          },
        ],
      };

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        input: [
          additionalTools,
          { type: "custom_tool_call", id: "c1", call_id: "call_1", name: "exec", input: "ls" },
          { type: "custom_tool_call_output", call_id: "call_1", output: "a.txt" },
        ],
      });

      // Every nested tool is hoisted flat, with `exec` translated to a function tool.
      expect(seen.tools).toEqual([
        {
          type: "function",
          name: "exec",
          description: "Run JS.",
          parameters: {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
            additionalProperties: false,
          },
        },
        { type: "function", name: "wait", parameters: {} },
        { type: "function", name: "sleep", parameters: {} },
      ]);
      // The original item is left in place (DeepSeek ignores it) and the replayed
      // calls are rewritten to match the now-declared function tool.
      expect(seen.input).toEqual([
        additionalTools,
        {
          type: "function_call",
          id: "c1",
          call_id: "call_1",
          name: "exec",
          arguments: JSON.stringify({ input: "ls" }),
        },
        { type: "function_call_output", call_id: "call_1", output: "a.txt" },
      ]);
    });

    it("merges hoisted tools after the ones already declared at the top level", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [{ type: "function", name: "calc", parameters: {} }],
        input: [
          {
            type: "additional_tools",
            tools: [{ type: "namespace", name: "n", tools: [EXEC_CUSTOM] }],
          },
        ],
      });

      expect((seen.tools as Record<string, unknown>[]).map((t) => t.name)).toEqual([
        "calc",
        "exec",
      ]);
    });

    it("drops unpaired Codex automation_update output (776fa8e7)", async () => {
      // Production: gpt-5.6-sol overloaded, then deepseek-flash 400ed
      // "No tool call found for tool output with call_id fco_…". Codex injects
      // function_call_output (name/namespace, no call_id, no matching
      // function_call). Filling call_id from id still 400s — DeepSeek requires
      // a sibling function_call. Drop the unpaired output; keep paired tools.
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });
      const unpaired = {
        type: "function_call_output",
        id: "fco_01a0a7f2-5e94-7dd2-9849-5221074b3e7b",
        name: "automation_update",
        namespace: "codex_app",
        output: "Automation: SkillStore weekly growth\n",
      };
      const paired = {
        type: "function_call",
        id: "fc_list",
        name: "js",
        namespace: "mcp__cua_repl",
        arguments: "{}",
        call_id: "call_L1r7FZ3PBurcd6I0jnvRPT4v",
      };
      const pairedOut = {
        type: "function_call_output",
        id: "fco_list",
        call_id: "call_L1r7FZ3PBurcd6I0jnvRPT4v",
        output: "ok",
      };

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        input: [
          { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "exec", input: "ls" },
          { type: "custom_tool_call_output", call_id: "call_1", output: "ok" },
          unpaired,
          paired,
          pairedOut,
        ],
      });

      expect(seen.input).toEqual([
        {
          type: "function_call",
          id: "ctc_1",
          call_id: "call_1",
          name: "exec",
          arguments: JSON.stringify({ input: "ls" }),
        },
        { type: "function_call_output", call_id: "call_1", output: "ok" },
        paired,
        pairedOut,
      ]);
    });

    it("drops a lone unpaired function_call_output when no custom tools are translated", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });
      const heartbeat = {
        type: "function_call_output",
        id: "fco_heartbeat",
        name: "automation_update",
        namespace: "codex_app",
        output: "<heartbeat/>",
      };
      await client.nativePassthrough?.({
        model: "deepseek-flash",
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
          heartbeat,
        ],
      });
      expect(seen.input).toEqual([
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      ]);
    });

    it("preserves continuation tool results whose calls are in the previous response", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });
      const input = [{ type: "function_call_output", call_id: "call_previous", output: "ok" }];

      await client.nativePassthrough?.(
        {
          model: "deepseek-flash",
          previous_response_id: "previous-response",
          input,
        },
        { previousToolTranslation: { toolNames: [], pendingCallIds: [] } },
      );

      expect(seen.input).toEqual(input);
      expect(seen.previous_response_id).toBe("previous-response");
    });

    it("fills missing call_id then keeps the output when a sibling call matches", async () => {
      // Fill still matters: DeepSeek 400s "missing field call_id" even when a
      // sibling function_call exists. Fill from id first; drop only if still unpaired.
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });
      const call = {
        type: "function_call",
        id: "fc_list",
        name: "list_agents",
        arguments: "{}",
        call_id: "fco_01a0b1d1-a055-77e3-b786-12916f9e896c",
      };
      const output = {
        type: "function_call_output",
        id: "fco_01a0b1d1-a055-77e3-b786-12916f9e896c",
        name: "list_agents",
        output: '{"agents":[]}',
      };
      await client.nativePassthrough?.({
        model: "deepseek-flash",
        input: [call, output],
      });
      expect(seen.input).toEqual([call, { ...output, call_id: output.id }]);
    });

    it("leaves a body with no additional_tools and no custom tools untouched", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      const tools = [{ type: "function", name: "calc", parameters: {} }];
      const input = [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      ];
      await client.nativePassthrough?.({ model: "deepseek-flash", tools, input });

      // No hoist, no rewrite: an ordinary body must not be reshaped.
      expect(seen.tools).toEqual(tools);
      expect(seen.input).toEqual(input);
    });

    it("skips a custom tool whose translated name would collide with a function tool", async () => {
      // DeepSeek rejects duplicate tool names ("Tool names must be unique."), so
      // rewriting `custom exec` next to an existing `function exec` would swap the
      // upstream's real complaint ("Unsupported custom tool: 'exec'.") for a
      // confusing one about uniqueness. Neither request can succeed — leave the body
      // alone so the operator sees the error that names the actual problem.
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      const tools = [
        EXEC_CUSTOM,
        { type: "function", name: "exec", description: "different exec", parameters: {} },
      ];
      const input = [
        { type: "custom_tool_call", id: "c", call_id: "c", name: "exec", input: "ls" },
      ];
      await client.nativePassthrough?.({ model: "deepseek-flash", tools, input });

      expect(seen.tools).toEqual(tools);
      expect(seen.input).toEqual(input);
    });

    it("disables thinking when tool history only has opaque foreign reasoning", async () => {
      // DeepSeek requires plaintext `reasoning_text` for thinking-mode tool history.
      // Codex-from-OpenAI items carry only `encrypted_content` the gateway cannot
      // decrypt; live probe: `reasoning.effort: "none"` succeeds, `thinking:
      // disabled` does not. Drop the effort only for that shape — never invent
      // plaintext, never rewrite a body that already has readable reasoning.
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      const input = [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        {
          type: "reasoning",
          id: "rs_1",
          summary: [],
          encrypted_content: "foreign-provider-blob",
        },
        { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "exec", input: "ls" },
        { type: "custom_tool_call_output", call_id: "call_1", output: "ok" },
      ];
      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        reasoning: { effort: "high", summary: "detailed" },
        input,
      });

      expect(seen.reasoning).toEqual({ effort: "none", summary: "detailed" });
      expect(seen.input).toEqual([
        input[0],
        input[1],
        {
          type: "function_call",
          id: "ctc_1",
          call_id: "call_1",
          name: "exec",
          arguments: JSON.stringify({ input: "ls" }),
        },
        { type: "function_call_output", call_id: "call_1", output: "ok" },
      ]);
    });

    it.each([
      false,
      true,
    ])("checks reasoning for each tool-call turn (complete=%s)", async (complete) => {
      const reasoning = { type: "reasoning", content: [{ type: "reasoning_text", text: "plan" }] };
      const call = (id: string) => [
        { type: "function_call", call_id: id, name: "run", arguments: "{}" },
        { type: "function_call_output", call_id: id, output: "ok" },
      ];
      const input = [
        { role: "user", content: "first" },
        reasoning,
        ...call("c1"),
        { role: "user", content: "second" },
        ...(complete ? [reasoning] : []),
        ...call("c2"),
      ];
      const client = translatingClient((body) => {
        expect(body.reasoning).toEqual({ effort: complete ? "high" : "none" });
        expect(body.input).toEqual(input);
        return jsonResponse({ id: "r", status: "completed", output: [] });
      });
      await client.nativePassthrough?.({
        model: "deepseek-flash",
        reasoning: { effort: "high" },
        input,
      });
    });

    it.each([
      false,
      true,
    ])("disables thinking for tool history with no reasoning (chat=%s)", async (chat) => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });
      if (chat) {
        await client.chatCompletion({
          model: "deepseek-flash",
          reasoning_effort: "high",
          messages: [
            { role: "user", content: "Continue" },
            {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "c1", type: "function", function: { name: "exec", arguments: "{}" } },
              ],
            },
            { role: "tool", tool_call_id: "c1", content: "ok" },
          ],
        });
      } else {
        await client.nativePassthrough?.({
          model: "deepseek-flash",
          reasoning: { effort: "high" },
          tools: [EXEC_CUSTOM],
          input: [
            { type: "custom_tool_call", call_id: "c1", name: "exec", input: "test" },
            { type: "custom_tool_call_output", call_id: "c1", output: "ok" },
          ],
        });
      }
      expect(seen.reasoning).toMatchObject({ effort: "none" });
      expect(
        (seen.input as Array<{ type: string }>).some((item) => item.type === "reasoning"),
      ).toBe(false);
    });

    it("keeps requested thinking when a reasoning item already has plaintext", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        reasoning: { effort: "high", summary: "detailed" },
        input: [
          {
            type: "reasoning",
            id: "rs_1",
            summary: [],
            encrypted_content: "foreign-provider-blob",
            content: [{ type: "reasoning_text", text: "patch then answer" }],
          },
          { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "exec", input: "ls" },
        ],
      });

      expect(seen.reasoning).toEqual({ effort: "high", summary: "detailed" });
    });

    it("does not invent plaintext or rewrite a body with no tool history", async () => {
      let seen: Record<string, unknown> = {};
      const client = translatingClient((body) => {
        seen = body;
        return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
      });

      const input = [
        {
          type: "reasoning",
          id: "rs_1",
          summary: [],
          encrypted_content: "foreign-provider-blob",
        },
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      ];
      await client.nativePassthrough?.({
        model: "deepseek-flash",
        tools: [EXEC_CUSTOM],
        reasoning: { effort: "high" },
        input,
      });

      expect(seen.reasoning).toEqual({ effort: "high" });
      expect(seen.input).toEqual(input);
    });

    it("leaves everything untouched when the contract is not opted in", async () => {
      let seen: Record<string, unknown> = {};
      const client = createGenericOpenAIResponsesClient({
        config: { baseUrl: "https://generic.test/v1", apiKey: "sk-test" },
        fetch: (async (_url: string, init?: RequestInit) => {
          seen = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse({ id: "r", object: "response", status: "completed", output: [] });
        }) as unknown as typeof fetch,
      });

      const tools = [EXEC_CUSTOM];
      const input = [
        { type: "custom_tool_call", id: "c", call_id: "c", name: "exec", input: "ls" },
      ];
      await client.nativePassthrough?.({ model: "grok", tools, input });

      expect(seen.tools).toEqual(tools);
      expect(seen.input).toEqual(input);
    });
  });

  it("preserves requested include fields while requiring encrypted reasoning content", async () => {
    let seenBody: Record<string, unknown> = {};
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: {
        forceSse: true,
        forceStoreFalse: true,
        ensureReasoningEncryptedContent: true,
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseResponse([
          {
            type: "response.completed",
            response: { id: "r", object: "response", status: "completed", output: [] },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    await client.nativePassthrough?.({
      model: "grok",
      input: "hello",
      include: ["file_search_call.results", "reasoning.encrypted_content"],
    });

    expect(seenBody.include).toEqual(["file_search_call.results", "reasoning.encrypted_content"]);
  });

  it("applies discovered model request defaults to Chat without overriding a client maximum", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: {
        forceSse: true,
        resolveModelRequestDefaults: (model: string) =>
          model === "grok-defaults"
            ? { streamToolCalls: true, maxCompletionTokens: 32_768 }
            : model === "grok-disabled"
              ? { streamToolCalls: false }
              : undefined,
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return sseResponse([
          {
            type: "response.completed",
            response: { id: "r", object: "response", status: "completed", output: [] },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "grok-defaults",
      messages: [{ role: "user", content: "default" }],
    });
    await client.chatCompletion({
      model: "grok-defaults",
      messages: [{ role: "user", content: "explicit" }],
      max_output_tokens: 1_024,
    });
    await client.chatCompletion({
      model: "grok-disabled",
      messages: [{ role: "user", content: "disabled" }],
    });
    await client.chatCompletion({
      model: "grok-unknown",
      messages: [{ role: "user", content: "unknown" }],
    });

    expect(seenBodies[0]).toMatchObject({
      stream_tool_calls: true,
      max_output_tokens: 32_768,
    });
    expect(seenBodies[1]).toMatchObject({
      stream_tool_calls: true,
      max_output_tokens: 1_024,
    });
    expect(seenBodies[2]).not.toHaveProperty("stream_tool_calls");
    expect(seenBodies[2]).not.toHaveProperty("max_output_tokens");
    expect(seenBodies[3]).not.toHaveProperty("stream_tool_calls");
    expect(seenBodies[3]).not.toHaveProperty("max_output_tokens");
  });

  it("keeps discovered model defaults identical for native passthrough and its 401 retry", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    let authorization = "Bearer old";
    let unauthorizedCalls = 0;
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://stream-only.test/v1",
        getAuthHeader: async () => authorization,
        onUnauthorized: () => {
          unauthorizedCalls += 1;
          authorization = "Bearer refreshed";
        },
      },
      requestContract: {
        forceSse: true,
        resolveModelRequestDefaults: () => ({
          streamToolCalls: true,
          maxCompletionTokens: 32_768,
        }),
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (seenBodies.length === 1) return new Response(null, { status: 401 });
        return sseResponse([
          {
            type: "response.completed",
            response: { id: "r", object: "response", status: "completed", output: [] },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    await client.nativePassthrough?.({ model: "grok", input: "default" });
    await client.nativePassthrough?.({
      model: "grok",
      input: "explicit",
      max_output_tokens: 2_048,
    });

    expect(unauthorizedCalls).toBe(1);
    expect(seenBodies[0]).toMatchObject({
      stream_tool_calls: true,
      max_output_tokens: 32_768,
    });
    expect(seenBodies[1]).toEqual(seenBodies[0]);
    expect(seenBodies[2]).toMatchObject({
      stream_tool_calls: true,
      max_output_tokens: 2_048,
    });
  });

  it("rejects unsupported native continuation before contacting the upstream", async () => {
    const fetchMock = vi.fn();
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: {
        forceSse: true,
        forceStoreFalse: true,
        ensureInstructions: true,
        rejectPreviousResponseId: true,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      client.nativePassthrough?.({
        model: "grok",
        previous_response_id: "resp_prev",
        instructions: "Follow the repository policy.",
        input: [{ type: "message", role: "user", content: "next" }],
      }),
    ).rejects.toMatchObject({
      upstreamStatus: 400,
      providerRaw: expect.objectContaining({
        type: "invalid_request_error",
        code: "previous_response_id_unsupported",
      }),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an object native input when the provider contract requires a sequence", async () => {
    const fetchMock = vi.fn();
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: {
        forceSse: true,
        rejectObjectInput: true,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      client.nativePassthrough?.({
        model: "grok-4.5",
        input: { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      }),
    ).rejects.toMatchObject({
      upstreamStatus: 400,
      providerRaw: expect.objectContaining({
        type: "invalid_request_error",
        code: "responses_input_sequence_required",
      }),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("adapts a unary chat call to a stream-only upstream and aggregates its SSE", async () => {
    let seenHeaders = new Headers();
    let seenBody: Record<string, unknown> = {};
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseResponse([
          { type: "response.created", response: { id: "resp_stream_only" } },
          { type: "response.output_text.delta", delta: "Hello" },
          {
            type: "response.completed",
            response: {
              id: "resp_stream_only",
              status: "completed",
              usage: { input_tokens: 2, output_tokens: 1 },
            },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    const out = await client.chatCompletion({
      model: "grok-composer",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(seenHeaders.get("accept")).toBe("text/event-stream");
    expect(seenBody).toMatchObject({ model: "grok-composer", stream: true, store: false });
    expect(out).toMatchObject({
      id: "resp_stream_only",
      choices: [{ message: { content: "Hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    });
  });

  it("aggregates a truncated unary chat response as finish_reason length", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async () =>
        sseResponse([
          { type: "response.output_text.delta", delta: "partial" },
          {
            type: "response.incomplete",
            response: {
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 3, output_tokens: 1 },
            },
          },
        ])) as unknown as typeof fetch,
    });

    const out = await client.chatCompletion({
      model: "grok-composer",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(out).toMatchObject({
      choices: [{ message: { content: "partial" }, finish_reason: "length" }],
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    });
  });

  it("forces stream/store on both streaming methods and rebuilds model-aware headers after 401", async () => {
    let token = "old";
    const calls: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    const requestHeaders = vi.fn(
      ({ model, authorization }: { model: string; authorization: string }) => ({
        "x-upstream-model": model,
        "x-auth-snapshot": authorization,
      }),
    );
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://stream-only.test/v1",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "new";
        },
      },
      requestContract: { forceSse: true, forceStoreFalse: true, requestHeaders },
      fetch: (async (_url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        calls.push({ headers, body });
        if (headers.get("authorization") === "Bearer old") {
          return jsonResponse({ error: "expired" }, 401);
        }
        return sseResponse([
          { type: "response.created", response: { id: "r" } },
          { type: "response.completed", response: { id: "r", status: "completed" } },
        ]);
      }) as unknown as typeof fetch,
    });

    for await (const _ of client.chatCompletionStream({
      model: "grok-chat",
      messages: [],
      stream: false,
      store: true,
    })) {
      // consume
    }
    for await (const _ of client.nativePassthroughStream?.({
      model: "grok-native",
      input: "hi",
      stream: false,
      store: true,
    }) ?? []) {
      // consume
    }

    expect(calls).toHaveLength(3);
    expect(calls.map((call) => call.body)).toEqual([
      expect.objectContaining({ model: "grok-chat", stream: true, store: false }),
      expect.objectContaining({ model: "grok-chat", stream: true, store: false }),
      expect.objectContaining({ model: "grok-native", stream: true, store: false }),
    ]);
    expect(calls[0]?.headers.get("x-auth-snapshot")).toBe("Bearer old");
    expect(calls[1]?.headers.get("x-auth-snapshot")).toBe("Bearer new");
    expect(calls[1]?.headers.get("x-upstream-model")).toBe("grok-chat");
    expect(calls[2]?.headers.get("x-upstream-model")).toBe("grok-native");
    expect(requestHeaders).toHaveBeenCalledTimes(3);
    expect(requestHeaders).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        model: "grok-chat",
        authorization: "Bearer old",
        body: expect.objectContaining({ stream: true, store: false }),
      }),
    );
  });

  it("fails closed when a stream-only chat upstream ends without response.completed", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async () =>
        sseResponse([
          { type: "response.output_text.delta", delta: "partial" },
        ])) as unknown as typeof fetch,
    });

    const consume = async () => {
      for await (const _ of client.chatCompletionStream({
        model: "grok-chat",
        messages: [{ role: "user", content: "hi" }],
      })) {
        // consume
      }
    };
    await expect(consume()).rejects.toMatchObject({
      providerRaw: { error: { code: "response_create_outcome_unknown" } },
      cause: { message: "stream closed before response.completed" },
    });
  });

  it("finishes a stream-only chat with length when the upstream reports response.incomplete", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async () =>
        sseResponse([
          { type: "response.output_text.delta", delta: "partial" },
          {
            type: "response.incomplete",
            response: {
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 3, output_tokens: 1 },
            },
          },
        ])) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.chatCompletionStream({
      model: "grok-chat",
      messages: [{ role: "user", content: "hi" }],
    })) {
      chunks.push(chunk);
    }

    const joined = chunks.join("");
    expect(joined).toContain('"content":"partial"');
    expect(joined).toContain('"finish_reason":"length"');
    expect(joined).toContain('"prompt_tokens":3');
    expect(joined).toContain('"completion_tokens":1');
    expect(joined).toContain("data: [DONE]");
  });

  it("aggregates native SSE and clears stale raw carrier bytes after body shims", async () => {
    let seenBody: Record<string, unknown> = {};
    let seenHeaders = new Headers();
    const carrier = {
      protocol: "openai_responses" as const,
      body: { model: "grok-native", input: "hi", stream: false, store: true },
      raw_body: '{"stale":true}',
      headers: { accept: "application/json" },
      mutations: {},
    };
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders = new Headers(init?.headers);
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return sseResponse([
          { type: "response.created", response: { id: "r" } },
          {
            type: "response.completed",
            response: { id: "r", object: "response", status: "completed", output: [] },
          },
        ]);
      }) as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(carrier);

    expect(seenBody).toEqual({
      model: "grok-native",
      input: "hi",
      stream: true,
      store: false,
    });
    expect(seenHeaders.get("accept")).toBe("text/event-stream");
    expect(out).toEqual({
      id: "r",
      object: "response",
      status: "completed",
      output: [],
    });
    expect(carrier.raw_body).toBe('{"stale":true}');
    expect(carrier.body).toEqual({ model: "grok-native", input: "hi", stream: false, store: true });
    expect(carrier.mutations).toMatchObject({
      body_shims_applied: ["generic_responses_force_store_false", "generic_responses_force_stream"],
      auth_replaced: true,
    });
  });

  it.each([
    [[{ type: "error", message: "bad request" }]],
    [[{ type: "response.failed", response: { error: { message: "failed" } } }]],
    [[{ type: "response.incomplete", response: { incomplete_details: { reason: "limit" } } }]],
    [[{ type: "response.created", response: { id: "no-terminal" } }]],
  ])("fails closed when native stream has an error or no completed terminal event", async (events) => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://stream-only.test/v1", apiKey: "sk-test" },
      requestContract: { forceSse: true, forceStoreFalse: true },
      fetch: (async () => sseResponse(events)) as unknown as typeof fetch,
    });

    await expect(
      client.nativePassthrough?.({ model: "grok-native", input: "hi" }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it("forwards generic Responses bodies without Codex-only defaults or headers", async () => {
    const body = {
      model: "gpt-5.5",
      input: "hi",
      include: ["file_search_call.results"],
      background: true,
      max_output_tokens: 128,
      store: true,
    };
    let seenUrl = "";
    let seenHeaders = new Headers();
    let seenBody: unknown;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = new Headers(init?.headers);
      seenBody = JSON.parse(String(init?.body));
      return jsonResponse({ id: "resp_generic", object: "response", status: "completed" });
    });

    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(body);

    expect(client.nativeProtocolProfile).toBe("generic_openai_responses");
    expect(seenUrl).toBe("https://api.openai.test/v1/responses");
    expect(seenHeaders.get("Authorization")).toBe("Bearer sk-test");
    expect(seenHeaders.get("OpenAI-Beta")).toBeNull();
    expect(seenHeaders.get("chatgpt-account-id")).toBeNull();
    expect(seenBody).toEqual(body);
    expect(out).toEqual({ id: "resp_generic", object: "response", status: "completed" });
  });

  it("retries a generic Responses connect timeout before any response is received", async () => {
    const connectTimeout = new TypeError("fetch failed", {
      cause: Object.assign(new Error("Connect Timeout Error"), {
        code: "UND_ERR_CONNECT_TIMEOUT",
      }),
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(connectTimeout)
      .mockResolvedValueOnce(
        jsonResponse({ id: "resp_retried", object: "response", status: "completed" }),
      );
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://api.openai.test/v1",
        apiKey: "sk-test",
        connectRetries: 1,
        connectRetryBackoffMs: [0],
      },
      fetch: fetchMock,
    });

    const out = await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ id: "resp_retried", status: "completed" });
  });

  it("chatCompletion maps Responses function_call output items to chat tool_calls", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: "resp_fc",
        object: "response",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "calling a tool" }],
          },
          {
            type: "function_call",
            call_id: "call_1",
            name: "get_weather",
            arguments: '{"city":"SF"}',
          },
        ],
        usage: { input_tokens: 5, output_tokens: 3 },
      }),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const out = (await client.chatCompletion({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "weather?" }],
    })) as {
      choices: Array<{
        message: { content: unknown; tool_calls?: unknown };
        finish_reason: string;
      }>;
    };
    const choice = out.choices[0];
    expect(choice?.message.content).toBe("calling a tool");
    expect(choice?.message.tool_calls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"SF"}' },
      },
    ]);
    expect(choice?.finish_reason).toBe("tool_calls");
  });

  it("chatCompletion returns null content + finish_reason tool_calls for a pure function_call response", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: "resp_fc2",
        output: [{ type: "function_call", id: "c2", name: "noop", arguments: "{}" }],
        usage: {},
      }),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const out = (await client.chatCompletion({ model: "gpt-5.5", messages: [] })) as {
      choices: Array<{
        message: { content: unknown; tool_calls?: unknown };
        finish_reason: string;
      }>;
    };
    expect(out.choices[0]?.message.content).toBeNull();
    expect(out.choices[0]?.finish_reason).toBe("tool_calls");
    expect((out.choices[0]?.message.tool_calls as unknown[]).length).toBe(1);
  });

  it("redacts a static apiKey echoed in a generic Responses upstream error body", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { message: "invalid key sk-secret-1234 supplied" } }, 500),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-secret-1234" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" })).rejects.toThrow();
    try {
      await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
      throw new Error("expected throw");
    } catch (err) {
      const raw = JSON.stringify((err as UpstreamError).providerRaw);
      expect(raw).not.toContain("sk-secret-1234");
      expect(raw).toContain("[redacted]");
    }
  });

  it("keeps safe upstream headers and bounded error bodies for generic Responses", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-secret-1234" },
      fetch: vi.fn(
        async () =>
          new Response("upstream exploded", {
            status: 502,
            headers: {
              authorization: "Bearer must-not-survive",
              "x-request-id": "req-upstream-1",
              "x-ratelimit-remaining-tokens": "123",
            },
          }),
      ),
    });
    let caught: unknown;
    try {
      await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).providerRaw).toBe("upstream exploded");
    expect((caught as UpstreamError).upstreamHeaders).toMatchObject({
      "x-ratelimit-remaining-tokens": "123",
      "x-request-id": "req-upstream-1",
    });
    expect((caught as UpstreamError).upstreamHeaders).not.toHaveProperty("authorization");
  });

  it("keeps generic Responses transport cause details without known credentials", async () => {
    const token = "sk-secret-transport";
    const cause = Object.assign(new Error(`getaddrinfo EAI_AGAIN ${token}`), {
      code: "EAI_AGAIN",
    });
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: token },
      fetch: vi.fn(async () => {
        throw new TypeError(`fetch failed ${token}`, { cause });
      }),
    });
    let caught: unknown;
    try {
      await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UpstreamError);
    const raw = JSON.stringify(caught);
    expect(raw).not.toContain(token);
    expect(raw).toContain("EAI_AGAIN");
    expect(raw).toContain("[redacted]");
  });

  it("rebuilds the Authorization header after a 401 so the OAuth retry uses the refreshed token", async () => {
    let token = "old-token";
    const seen: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      seen.push(auth);
      if (auth === "Bearer old-token") return jsonResponse({ error: "unauthorized" }, 401);
      return jsonResponse({ id: "resp_ok", object: "response", status: "completed" });
    });
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://api.openai.test/v1",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "new-token";
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const out = (await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" })) as {
      id: string;
    };
    // Retry carried the REFRESHED token, not the stale one.
    expect(seen).toEqual(["Bearer old-token", "Bearer new-token"]);
    expect(out.id).toBe("resp_ok");
  });

  it("calls generic lifecycle endpoints with OpenAI-shaped auth only", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: String(init?.method ?? "GET"),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return jsonResponse({ ok: true });
    });
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.responsesRetrieve?.("resp_1");
    await client.responsesDelete?.("resp_1");
    await client.responsesCancel?.("resp_1");
    await client.responsesInputItems?.("resp_1");
    await client.responsesCompact?.({ model: "gpt-5.5", input: "compact me" });
    await client.responsesInputTokens?.({ model: "gpt-5.5", input: "count me" });

    expect(calls).toEqual([
      { url: "https://api.openai.test/v1/responses/resp_1", method: "GET" },
      { url: "https://api.openai.test/v1/responses/resp_1", method: "DELETE" },
      { url: "https://api.openai.test/v1/responses/resp_1/cancel", method: "POST" },
      { url: "https://api.openai.test/v1/responses/resp_1/input_items", method: "GET" },
      {
        url: "https://api.openai.test/v1/responses/compact",
        method: "POST",
        body: { model: "gpt-5.5", input: "compact me" },
      },
      {
        url: "https://api.openai.test/v1/responses/input_tokens",
        method: "POST",
        body: { model: "gpt-5.5", input: "count me" },
      },
    ]);
  });
});

// hoistResponsesInstructions — the native-passthrough repair for the ChatGPT-account
// Codex backend, which MANDATES a non-empty top-level `instructions`. Standard-OpenAI
// Responses clients (e.g. pi-ai / pi-coding-agent) put the system prompt as a leading
// `developer`/`system` item inside `input` and omit `instructions` — valid for the
// public API but rejected by the Codex backend ("Instructions are required"). On the
// verbatim passthrough path this pure shim hoists that content into `instructions` and
// strips the hoisted items, mirroring the translate path's buildInstructions split.
describe("hoistResponsesInstructions", () => {
  it("hoists a leading developer item (pi-ai reasoning shape) into instructions and strips it", () => {
    const { body, fix } = hoistResponsesInstructions({
      model: "gpt-5.5",
      input: [
        { role: "developer", content: "You are Mimi, an AI employee at AgentCrew." },
        { role: "user", content: "hi" },
      ],
      stream: true,
    });
    expect(fix).toBe("hoisted_from_input");
    expect(body.instructions).toBe("You are Mimi, an AI employee at AgentCrew.");
    expect(body.input).toEqual([{ role: "user", content: "hi" }]);
    // top-level siblings preserved
    expect(body.model).toBe("gpt-5.5");
    expect(body.stream).toBe(true);
  });

  it("hoists a leading system item (non-reasoning shape) into instructions", () => {
    const { body, fix } = hoistResponsesInstructions({
      input: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "q" },
      ],
    });
    expect(fix).toBe("hoisted_from_input");
    expect(body.instructions).toBe("You are helpful.");
    expect(body.input).toEqual([{ role: "user", content: "q" }]);
  });

  it("joins multiple system/developer items with a blank line, in order", () => {
    const { body, fix } = hoistResponsesInstructions({
      input: [
        { role: "system", content: "A" },
        { role: "developer", content: "B" },
        { role: "user", content: "q" },
      ],
    });
    expect(fix).toBe("hoisted_from_input");
    expect(body.instructions).toBe("A\n\nB");
    expect(body.input).toEqual([{ role: "user", content: "q" }]);
  });

  it("extracts text from array (input_text) content", () => {
    const { body, fix } = hoistResponsesInstructions({
      input: [
        { role: "developer", content: [{ type: "input_text", text: "SYS" }] },
        { role: "user", content: "q" },
      ],
    });
    expect(fix).toBe("hoisted_from_input");
    expect(body.instructions).toBe("SYS");
    expect(body.input).toEqual([{ role: "user", content: "q" }]);
  });

  it("leaves the body verbatim (same reference) when instructions is already present", () => {
    const original = {
      instructions: "real codex base prompt",
      input: [{ role: "user", content: "hi" }],
    };
    const { body, fix } = hoistResponsesInstructions(original);
    expect(fix).toBe("none");
    expect(body).toBe(original);
  });

  it("treats whitespace-only instructions as empty and hoists", () => {
    const { body, fix } = hoistResponsesInstructions({
      instructions: "   ",
      input: [
        { role: "developer", content: "SYS" },
        { role: "user", content: "q" },
      ],
    });
    expect(fix).toBe("hoisted_from_input");
    expect(body.instructions).toBe("SYS");
  });

  it("falls back to the default when instructions is absent and there is no system content", () => {
    const { body, fix } = hoistResponsesInstructions({
      input: [{ role: "user", content: "hi" }],
    });
    expect(fix).toBe("defaulted");
    expect(body.instructions).toBe("You are a helpful assistant.");
    // input is untouched in the defaulted branch
    expect(body.input).toEqual([{ role: "user", content: "hi" }]);
  });

  it("does not mutate the input body (returns a new object on repair)", () => {
    const original: Record<string, unknown> = {
      input: [
        { role: "developer", content: "SYS" },
        { role: "user", content: "q" },
      ],
    };
    const { body } = hoistResponsesInstructions(original);
    expect(body).not.toBe(original);
    expect("instructions" in original).toBe(false);
    expect(original.input).toHaveLength(2);
  });

  it("does not hoist developer items when Responses Lite is detected", () => {
    const original = {
      model: "gpt-5.6-sol",
      input: [
        { type: "additional_tools", role: "developer", tools: [] },
        { type: "message", role: "developer", content: "Stay in input." },
        { role: "user", content: "q" },
      ],
    };
    const fromHeader = hoistResponsesInstructions(original, {
      headers: { "x-openai-internal-codex-responses-lite": "true" },
    });
    const fromMetadata = hoistResponsesInstructions(original, {
      modelInfo: codexModelInfo({ use_responses_lite: true }),
    });
    expect(fromHeader).toEqual({ body: original, fix: "none" });
    expect(fromMetadata).toEqual({ body: original, fix: "none" });
  });
});

describe("sanitizeCodexResponsesNativeBody", () => {
  it.each([
    "tools",
    "additional_tools",
  ])("restores declared namespaces on qualified function history from %s", (source) => {
    const tools = [
      { type: "namespace", name: "mcp__cua_repl", tools: [{ type: "function", name: "js" }] },
    ];
    const call = {
      type: "function_call",
      id: "fc_stable",
      call_id: "call_stable",
      name: "mcp__cua_repl::js",
      arguments: '{"code":"1 + 1"}',
    };
    const output = { type: "function_call_output", call_id: "call_stable", output: "2" };
    const unchanged = [
      { ...call, name: "js", namespace: "mcp__cua_repl" },
      { ...call, namespace: "other" },
      { ...call, name: "undeclared::js" },
      { ...call, name: "mcp__cua_repl::missing" },
      { ...call, name: "mcp__cua_repl::js::nested" },
      { ...call, name: "mcp__cua_repl.js" },
      { ...call, type: "custom_tool_call" },
    ];
    const original = {
      ...(source === "tools" ? { tools } : {}),
      input: [
        ...(source === "additional_tools" ? [{ type: "additional_tools", tools }] : []),
        call,
        output,
        ...unchanged,
      ],
    };
    const snapshot = structuredClone(original);
    const result = sanitizeCodexResponsesNativeBody(original);
    expect(result).toEqual({
      body: {
        ...original,
        input: original.input.map((item) =>
          item === call ? { ...call, name: "js", namespace: "mcp__cua_repl" } : item,
        ),
      },
      fixes: ["qualified_function_names_normalized"],
    });
    expect(original).toEqual(snapshot);
    expect(sanitizeCodexResponsesNativeBody(result.body)).toEqual({ body: result.body, fixes: [] });
    expect(sanitizeCodexResponsesNativeBody({ input: [call] })).toEqual({
      body: { input: [call] },
      fixes: [],
    });
  });

  it.each([
    false,
    true,
  ])("preserves Responses Lite item identity (continuation=%s)", (continuation) => {
    // Codex client.rs preserves prefixed ResponseItemId values on full and delta requests.
    const input = [
      ...(!continuation
        ? [{ type: "additional_tools", id: "at_stable", role: "developer", tools: [] }]
        : []),
      {
        type: "message",
        id: "msg_stable",
        role: "user",
        content: [{ type: "input_text", text: "next" }],
      },
      { type: "reasoning", id: "rs_stable", summary: [], encrypted_content: "gAAAAAopaque" },
      {
        type: "custom_tool_call",
        id: "ctc_stable",
        call_id: "call_stable",
        name: "test",
        input: "{}",
      },
      { type: "custom_tool_call_output", id: "ctco_stable", call_id: "call_stable", output: "ok" },
    ];
    const original = {
      model: "gpt-6-astra",
      store: false,
      stream: true,
      reasoning: { effort: "high", context: "all_turns" },
      ...(continuation ? { previous_response_id: "resp_previous" } : {}),
      input,
    };
    const snapshot = structuredClone(original);
    expect(sanitizeCodexResponsesNativeBody(original)).toEqual({ body: snapshot, fixes: [] });
    expect(original).toEqual(snapshot);
  });

  it("removes Codex-unsupported caps and store:false persisted item references", () => {
    const { body, fixes } = sanitizeCodexResponsesNativeBody({
      model: "gpt-5.5",
      store: false,
      max_output_tokens: 512,
      temperature: 0.2,
      input: [
        {
          type: "reasoning",
          id: "rs_missing",
          status: "completed",
          content: [],
          summary: [],
        },
        {
          type: "message",
          role: "assistant",
          id: "msg_missing",
          status: "completed",
          phase: "final_answer",
          content: [{ type: "output_text", text: "NO_REPLY" }],
        },
        { role: "user", content: [{ type: "input_text", text: "next" }] },
      ],
    });

    expect(fixes).toEqual([
      "empty_reasoning_items_dropped",
      "input_item_metadata_stripped",
      "input_item_references_stripped",
      "max_output_tokens_removed",
      "temperature_removed",
    ]);
    expect(body).toEqual({
      model: "gpt-5.5",
      store: false,
      input: [
        {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "NO_REPLY" }],
        },
        { role: "user", content: [{ type: "input_text", text: "next" }] },
      ],
    });
  });

  it("preserves useful encrypted reasoning while stripping its volatile item metadata", () => {
    const { body } = sanitizeCodexResponsesNativeBody({
      model: "gpt-5.5",
      store: false,
      input: [
        {
          type: "reasoning",
          id: "rs_1",
          encrypted_content: "gAAAAAenc",
          summary: [],
        },
      ],
    });

    expect(body.input).toEqual([
      { type: "reasoning", encrypted_content: "gAAAAAenc", summary: [] },
    ]);
  });

  it("strips DeepSeek encrypted_content and keeps plaintext for mixed Codex replay", () => {
    // Production a8b37bb9: DeepSeek success then gpt-6-astra 400
    // invalid_encrypted_content — OpenAI cannot decrypt d8b7…8a-0.
    const openaiCipher = `gAAAAA${"A".repeat(80)}`;
    const deepseekCipher = "d8b79690-1120-4bab-b9cb-f053d8ced08a-0";
    const original = {
      model: "gpt-6-astra",
      store: false,
      stream: true,
      reasoning: { effort: "high", context: "all_turns" },
      input: [
        {
          type: "reasoning",
          id: "rs_openai",
          summary: [],
          encrypted_content: openaiCipher,
          content: null,
        },
        {
          type: "reasoning",
          summary: [],
          encrypted_content: deepseekCipher,
          content: [
            { type: "reasoning_text", text: "Let me check the current state of the repository..." },
          ],
        },
        { type: "custom_tool_call", call_id: "call_1", name: "exec", input: "{}" },
        { type: "custom_tool_call_output", call_id: "call_1", output: "ok" },
      ],
    };
    const snapshot = structuredClone(original);

    const { body, fixes } = sanitizeCodexResponsesNativeBody(original);

    expect(fixes).toEqual(["foreign_encrypted_content_stripped"]);
    expect(body.input).toEqual([
      original.input[0],
      {
        type: "reasoning",
        summary: [
          {
            type: "summary_text",
            text: "Let me check the current state of the repository...",
          },
        ],
        content: [],
      },
      original.input[2],
      original.input[3],
    ]);
    expect(original).toEqual(snapshot);
  });

  it("keeps an existing summary when folding leftover DeepSeek reasoning_text", () => {
    const { body } = sanitizeCodexResponsesNativeBody({
      model: "gpt-6-astra",
      store: false,
      reasoning: { context: "all_turns" },
      input: [
        {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "Existing summary" }],
          encrypted_content: "d8b79690-1120-4bab-b9cb-f053d8ced08a-0",
          content: [{ type: "reasoning_text", text: "Private DeepSeek thought." }],
        },
      ],
    });

    expect(body.input).toEqual([
      {
        type: "reasoning",
        summary: [{ type: "summary_text", text: "Existing summary" }],
        content: [],
      },
    ]);
  });

  it("drops a foreign-only reasoning item that has no plaintext left", () => {
    const { body, fixes } = sanitizeCodexResponsesNativeBody({
      model: "gpt-6-astra",
      store: false,
      reasoning: { context: "all_turns" },
      input: [
        {
          type: "reasoning",
          summary: [],
          encrypted_content: "d8b79690-1120-4bab-b9cb-f053d8ced08a-0",
        },
        { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] },
      ],
    });

    expect(fixes).toEqual(["foreign_encrypted_content_stripped"]);
    expect(body.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] },
    ]);
  });

  it("handles non-array input: passes through unchanged when store:false but input is not an array", () => {
    // Lines 247-248: sanitizeStoreFalseInputItems returns early when input is not an array
    const { body, fixes } = sanitizeCodexResponsesNativeBody({
      model: "gpt-5.5",
      store: false,
      input: "a plain string input",
    });
    // No mutation, no fixes related to input items
    expect(body.input).toBe("a plain string input");
    expect(fixes).not.toContain("input_item_references_stripped");
    expect(fixes).not.toContain("empty_reasoning_items_dropped");
  });

  it("passes through non-record items (primitives) in the input array unchanged", () => {
    // Lines 255-257: non-record items (e.g. strings/numbers) in the array are passed through
    const { body } = sanitizeCodexResponsesNativeBody({
      model: "gpt-5.5",
      store: false,
      input: ["a string item", 42, { role: "user", content: "normal item" }],
    });
    // The string and number primitives must survive unchanged
    const input = body.input as unknown[];
    expect(input[0]).toBe("a string item");
    expect(input[1]).toBe(42);
  });
});

describe("openaiToGenericResponsesRequest — tools and reasoning_effort", () => {
  it("preserves system and developer as native input roles in their original order", () => {
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [
        { role: "system", content: "System policy" },
        { role: "developer", content: "Developer policy" },
        { role: "user", content: "Hello" },
      ],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body.instructions).toBe("You are a helpful assistant.");
    expect(body.input).toEqual([
      {
        type: "message",
        role: "system",
        content: [{ type: "input_text", text: "System policy" }],
      },
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "Developer policy" }],
      },
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Hello" }],
      },
    ]);
  });

  it.each([
    [{ type: "json_object" }, { format: { type: "json_object" } }],
    [
      {
        type: "json_schema",
        json_schema: {
          name: "answer",
          description: "Structured answer",
          schema: { type: "object", properties: { ok: { type: "boolean" } } },
          strict: true,
        },
      },
      {
        format: {
          type: "json_schema",
          name: "answer",
          description: "Structured answer",
          schema: { type: "object", properties: { ok: { type: "boolean" } } },
          strict: true,
        },
      },
    ],
  ])("maps Chat response_format %# to Responses text.format", (responseFormat, expected) => {
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [],
      response_format: responseFormat,
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body.text).toEqual(expected);
  });

  it("re-emits Responses-only continuation fields after the IR fallback path", () => {
    const nativeText = {
      format: {
        type: "json_schema",
        name: "native_answer",
        schema: { type: "string" },
        strict: true,
      },
      verbosity: "low",
    };
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [{ role: "tool", tool_call_id: "call_1", content: "done" }],
      previous_response_id: "resp_prev",
      include: ["reasoning.encrypted_content"],
      metadata: { trace: "abc" },
      truncation: "disabled",
      store: true,
      text: nativeText,
      // A preserved native Responses `text` is lossless and must win over the
      // synthesized Chat response_format when both survive normalization.
      response_format: { type: "json_object" },
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body).toMatchObject({
      previous_response_id: "resp_prev",
      include: ["reasoning.encrypted_content"],
      metadata: { trace: "abc" },
      truncation: "disabled",
      store: true,
      text: nativeText,
    });
  });

  it("preserves parallel_tool_calls:false and a strict function schema", () => {
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [],
      parallel_tool_calls: false,
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            parameters: { type: "object", additionalProperties: false },
            strict: true,
          },
        },
      ],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body.parallel_tool_calls).toBe(false);
    expect(body.tools).toEqual([
      {
        type: "function",
        name: "lookup",
        description: "",
        parameters: { type: "object", additionalProperties: false },
        strict: true,
      },
    ]);
  });

  it("preserves IR image, audio, and document parts in user input", () => {
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect these" },
            { type: "image", url: "https://example.test/image.png", detail: "low" },
            { type: "audio", data: "YXVkaW8=", format: "wav" },
            { type: "document", fileId: "file_1", filename: "one.pdf" },
            {
              type: "document",
              data: "cGRm",
              mediaType: "application/pdf",
              filename: "two.pdf",
            },
            {
              type: "document",
              url: "https://example.test/three.pdf",
              filename: "three.pdf",
            },
          ],
        },
      ],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body.input).toEqual([
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Inspect these" },
          { type: "input_image", image_url: "https://example.test/image.png", detail: "low" },
          { type: "input_audio", input_audio: { data: "YXVkaW8=", format: "wav" } },
          { type: "input_file", file_id: "file_1", filename: "one.pdf" },
          {
            type: "input_file",
            filename: "two.pdf",
            file_data: "data:application/pdf;base64,cGRm",
          },
          {
            type: "input_file",
            file_url: "https://example.test/three.pdf",
            filename: "three.pdf",
          },
        ],
      },
    ]);
  });

  it("preserves multipart tool results as native Responses input parts", () => {
    const body = openaiToGenericResponsesRequest({
      model: "grok",
      messages: [
        {
          role: "tool",
          tool_call_id: "call_1",
          content: [
            { type: "text", text: "chart:" },
            { type: "image", url: "https://example.test/chart.png", detail: "high" },
            { type: "document", url: "https://example.test/data.csv", filename: "data.csv" },
          ],
        },
      ],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);

    expect(body.input).toEqual([
      {
        type: "function_call_output",
        call_id: "call_1",
        output: [
          { type: "input_text", text: "chart:" },
          { type: "input_image", image_url: "https://example.test/chart.png", detail: "high" },
          {
            type: "input_file",
            file_url: "https://example.test/data.csv",
            filename: "data.csv",
          },
        ],
      },
    ]);
  });

  it("maps Anthropic multipart tool_result text to Responses input_text", () => {
    const anthropicRequest = {
      model: "claude-opus-4-8",
      max_tokens: 1024,
      messages: [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "read_chart", input: {} }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: [
                { type: "text", text: "chart:" },
                {
                  type: "image",
                  source: {
                    type: "url",
                    url: "https://example.test/chart.png",
                  },
                },
                {
                  type: "document",
                  source: {
                    type: "url",
                    url: "https://example.test/data.csv",
                  },
                  title: "data.csv",
                },
              ],
            },
          ],
        },
      ],
    };

    const ir = anthropicToIRRequest(anthropicRequest);
    const body = openaiToResponsesRequest(ir);

    expect(body.input).toContainEqual({
      type: "function_call_output",
      call_id: "toolu_1",
      output: [
        { type: "input_text", text: "chart:" },
        { type: "input_image", image_url: "https://example.test/chart.png" },
        {
          type: "input_file",
          file_url: "https://example.test/data.csv",
          filename: "data.csv",
        },
      ],
    });
  });

  it("maps reasoning_effort to body.reasoning.effort", () => {
    const body = openaiToGenericResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "high",
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("maps tools array to Responses function format", () => {
    const body = openaiToGenericResponsesRequest({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "go" }],
      tools: [
        {
          type: "function",
          function: {
            name: "search",
            description: "Web search",
            parameters: { type: "object", properties: { q: { type: "string" } } },
          },
        },
      ],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);
    expect(body.tools).toEqual([
      {
        type: "function",
        name: "search",
        description: "Web search",
        parameters: { type: "object", properties: { q: { type: "string" } } },
        strict: false,
      },
    ]);
  });

  it("drops tools with no function.name", () => {
    const body = openaiToGenericResponsesRequest({
      model: "gpt-5.5",
      messages: [],
      tools: [{ type: "function", function: { description: "no name" } }],
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);
    expect(body.tools).toBeUndefined();
  });

  it("sets stream:true when req.stream is true", () => {
    const body = openaiToGenericResponsesRequest({
      model: "gpt-5.5",
      messages: [],
      stream: true,
    } as unknown as Parameters<typeof openaiToGenericResponsesRequest>[0]);
    expect(body.stream).toBe(true);
  });
});

describe("createGenericOpenAIResponsesClient — chatCompletionStream", () => {
  it("translates an OpenAI chat request to generic Responses and yields SSE chunks", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        { type: "response.created", response: { id: "r1", status: "in_progress" } },
        { type: "response.output_item.added", item: { type: "message", content: [] } },
        { type: "response.output_text.delta", delta: "Hello", output_index: 0, content_index: 0 },
        { type: "response.output_text.done", text: "Hello", output_index: 0, content_index: 0 },
        { type: "response.completed", response: { id: "r1", status: "completed" } },
      ]),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const c of client.chatCompletionStream({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) {
      chunks.push(c);
    }
    const joined = chunks.join("");
    expect(joined).toContain('"content":"Hello"');
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("throws UpstreamError before first chunk on non-2xx", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: (async () => jsonResponse({ error: "rate limited" }, 429)) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      for await (const _ of client.chatCompletionStream({
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
      })) {
        // must not yield
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).upstreamStatus).toBe(429);
  });

  it("preserves generic Responses incomplete and EOF terminal behavior", async () => {
    const responses = [
      sseResponse([
        { type: "response.output_text.delta", delta: "partial" },
        {
          type: "response.incomplete",
          response: {
            status: "incomplete",
            usage: { input_tokens: 3, output_tokens: 1 },
          },
        },
      ]),
      sseResponse([{ type: "response.output_text.delta", delta: "legacy eof" }]),
      sseResponse([]),
    ];
    const fetchMock = vi.fn(async () => responses.shift() as Response);
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const incomplete: string[] = [];
    for await (const chunk of client.chatCompletionStream({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) {
      incomplete.push(chunk);
    }
    expect(incomplete.join("")).toContain('"finish_reason":"length"');
    expect(incomplete.join("")).toContain('"prompt_tokens":3');
    expect(incomplete.join("")).toContain('"completion_tokens":1');
    expect(incomplete.join("")).toContain("data: [DONE]");

    const eof: string[] = [];
    for await (const chunk of client.chatCompletionStream({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) {
      eof.push(chunk);
    }
    expect(eof.join("")).toContain('"finish_reason":"stop"');
    expect(eof.join("")).toContain("data: [DONE]");

    const emptyEof: string[] = [];
    for await (const chunk of client.chatCompletionStream({
      model: "gpt-5.5",
      messages: [{ role: "user", content: "hi" }],
    })) {
      emptyEof.push(chunk);
    }
    expect(emptyEof).toEqual([]);
  });
});

describe("createGenericOpenAIResponsesClient — nativePassthroughStream", () => {
  it("byte-relays native Responses SSE without re-framing or [DONE]", async () => {
    const writes = [
      'data: {"type":"response.created","response":{"id":"r1"}}\n\n',
      'data: {"type":"response.completed","response":{"id":"r1"}}\n\n',
    ];
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const w of writes) controller.enqueue(enc.encode(w));
        controller.close();
      },
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    );
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const c of client.nativePassthroughStream?.({
      model: "gpt-5.5",
      input: "hi",
      stream: true,
    }) ?? []) {
      chunks.push(c);
    }
    expect(chunks).toEqual(writes);
    expect(chunks.join("")).not.toContain("[DONE]");
    expect(chunks.join("")).not.toContain("chat.completion.chunk");
  });

  it("throws UpstreamError before first chunk on non-2xx", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1", apiKey: "sk-test" },
      // 500, not 503: an overload status is deliberately re-issued after a backoff
      // (provider/retry.ts). The subject here is the pre-first-chunk throw.
      fetch: (async () => jsonResponse({ error: "server error" }, 500)) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      for await (const _ of client.nativePassthroughStream?.({ model: "gpt-5.5", input: "hi" }) ??
        []) {
        // must not yield
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).upstreamStatus).toBe(500);
  });
});

describe("createGenericOpenAIResponsesClient — resolveBaseUrl", () => {
  it("calls resolveBaseUrl() to get the dynamic endpoint at request time", async () => {
    let seenUrl = "";
    const fetchMock = vi.fn(async (url: string) => {
      seenUrl = url;
      return jsonResponse({ id: "resp_dyn", object: "response", status: "completed" });
    });
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://static.base/v1",
        resolveBaseUrl: async () => "https://dynamic.base/v1",
        apiKey: "sk-test",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
    expect(seenUrl).toBe("https://dynamic.base/v1/responses");
  });
});

describe("createGenericOpenAIResponsesClient — providerHeaders: no-auth path", () => {
  it("sends no Authorization header when neither apiKey nor getAuthHeader is configured", async () => {
    let seen: Headers | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return jsonResponse({ id: "resp", object: "response" });
    });
    // Deliberately no apiKey, no getAuthHeader — the empty-string authorization branch
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: "https://api.openai.test/v1" } as never,
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
    expect((seen as unknown as Headers).get("Authorization")).toBeNull();
  });
});

describe("createGenericOpenAIResponsesClient — scrub via currentSecrets", () => {
  it("redacts currentSecrets from upstream error body", async () => {
    const client = createGenericOpenAIResponsesClient({
      config: {
        baseUrl: "https://api.openai.test/v1",
        apiKey: "sk-visible",
        currentSecrets: () => ["super-secret"],
      },
      fetch: (async () =>
        jsonResponse({ error: "denied: super-secret token" }, 403)) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await client.nativePassthrough?.({ model: "gpt-5.5", input: "hi" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect(JSON.stringify((caught as UpstreamError).providerRaw)).not.toContain("super-secret");
    expect(JSON.stringify((caught as UpstreamError).providerRaw)).toContain("[redacted]");
  });
});

it.each([
  "text",
  "reasoning",
  "pending-tool",
])("bounds cumulative Responses %s retained across small SSE frames", async (kind) => {
  const admission = createResponseWorkAdmission({
    capacityBytes: 1024,
    jsonAmplification: 1,
    minChargeBytes: 1,
  });
  const type =
    kind === "text"
      ? "response.output_text.delta"
      : kind === "reasoning"
        ? "response.reasoning_summary_text.delta"
        : "response.function_call_arguments.delta";
  let sent = 0;
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const event =
            sent++ < 100
              ? { type, call_id: "call_a", delta: "x".repeat(64) }
              : { type: "response.completed", response: {} };
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          if (sent > 100) controller.close();
        },
        cancel,
      },
      { highWaterMark: 0 },
    ),
  );
  const operation =
    kind === "pending-tool"
      ? (async () => {
          for await (const _ of translateResponsesSSE(response, "m", 0, {
            workAdmission: admission,
          })) {
            /* drain */
          }
        })()
      : aggregateResponsesStream(response, "m", 0, { workAdmission: admission });
  await expect(operation).rejects.toThrow("memory capacity");
  expect(cancel).toHaveBeenCalledOnce();
  expect(admission.reservedBytes).toBe(0);
});

it.each([
  false,
  true,
])("forwards unchanged Codex bytes without serializing the transcript (Lite=%s)", async (lite) => {
  const body = {
    model: "gpt-6-astra",
    store: false,
    stream: true,
    parallel_tool_calls: false,
    ...(lite ? { reasoning: { context: "all_turns" } } : {}),
    input: [
      ...(lite ? [{ type: "additional_tools", role: "developer", tools: [] }] : []),
      { type: "message", role: "user", content: [{ type: "input_text", text: "原文" }] },
      { type: "reasoning", encrypted_content: "gAAAAAexample", summary: [] },
    ],
  };
  const raw = JSON.stringify(body, null, 2);
  let sent: RequestInit["body"];
  const client = createCodexResponsesClient({
    config: {
      baseUrl: "https://example.com",
      getAuthHeader: async () => `Bearer ${jwt("acct")}`,
      resolveModelInfo: () => codexModelInfo({ use_responses_lite: lite }),
    },
    fetch: (async (_url: string, init?: RequestInit) => {
      sent = init?.body;
      return sseResponse([
        { type: "response.completed", response: { status: "completed", usage: {} } },
      ]);
    }) as unknown as typeof fetch,
  });
  const spy = vi.spyOn(JSON, "stringify");
  try {
    for await (const _ of client.nativePassthroughStream?.({
      protocol: "openai_responses",
      body,
      raw_body: raw,
      headers: {},
      mutations: {},
    }) ?? []) {
      /* drain */
    }
    expect(sent).toBe(raw);
    expect(
      spy.mock.calls.filter(([v]) => v?.input === body.input || v?.input?.[0] === body.input[0]),
    ).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});
