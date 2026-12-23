import { createNativePassthroughCarrier } from "@helm/shared";
import { describe, expect, it, vi } from "vitest";
import { loadRuntimeCatalog } from "../catalog/load.js";
import { createResponseWorkAdmission } from "../runtime/response-work-admission.js";
import {
  anthropicToOpenAIResponse,
  createAnthropicClient,
  openaiToAnthropicRequest,
  readAnthropicSSERaw,
  translateAnthropicSSE,
} from "./anthropic.js";
import { STRICT_CLAUDE_CLI_TOOL_GOLDEN } from "./fixtures/claude-cli-strict-tool.js";
import { CLAUDE_CODE_CLIENT_VERSION } from "./oauth/claude-client-version.generated.js";
import { UpstreamError } from "./openai.js";

const sonnetCompatibility = loadRuntimeCatalog({ configDir: "config" }).get(
  "anthropic/claude-sonnet-5-6",
)?.capabilities.requestCompatibility;

describe("openaiToAnthropicRequest", () => {
  it.each([
    "claude-opus-5-6",
    "claude-sonnet-5-6",
  ])("uses %s effort without manual thinking budgets or sampling parameters", (model) => {
    const body = openaiToAnthropicRequest(
      {
        model,
        messages: [{ role: "user", content: "Hi" }],
        reasoning_effort: "high",
        max_tokens: 1024,
        temperature: 0.2,
        top_p: 0.9,
      },
      {
        compatibility: loadRuntimeCatalog({ configDir: "config" }).get(`anthropic/${model}`)
          ?.capabilities.requestCompatibility?.anthropic,
      },
    );
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body.max_tokens).toBe(1024);
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
  });

  it("omits deprecated temperature for Claude Sonnet 5.6", () => {
    const body = openaiToAnthropicRequest(
      {
        model: "custom-future-sonnet",
        messages: [{ role: "user", content: "Hi" }],
        temperature: 0.2,
      },
      { compatibility: sonnetCompatibility?.anthropic },
    );
    expect(body.temperature).toBeUndefined();
  });

  it("prepends the Claude-Code system spoof and maps messages + max_tokens", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-4-6",
      messages: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
      ],
      temperature: 0.5,
    });
    const sys = body.system as Array<{ text: string }>;
    // system[0] is the Claude-Code billing attribution block; the spoof + folded
    // client system follow it (real-CC layout).
    expect(sys[0]?.text).toMatch(
      new RegExp(
        `^x-anthropic-billing-header: cc_version=${CLAUDE_CODE_CLIENT_VERSION.replaceAll(".", "\\.")}\\.`,
      ),
    );
    expect(sys[1]?.text).toBe("You are Claude Code, Anthropic's official CLI for Claude.");
    expect(sys[2]?.text).toContain(
      "You are an interactive agent that helps users with software engineering tasks.",
    );
    expect(sys[2]?.text).toContain("You have a persistent file-based memory at");
    expect(sys[2]?.text).toContain("gitStatus: This is the git status at the start");
    expect(sys[2]).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(sys[3]?.text).toBe("Be terse.");
    expect(body.max_tokens).toBe(4096); // defaulted
    expect(body.temperature).toBe(0.5);
    const msgs = body.messages as Array<{
      role: string;
      content: Array<{ type: string; text?: string }>;
    }>;
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ role: "user" });
    expect(msgs[0]?.content[0]).toMatchObject({ type: "text", text: "Hi" });
  });

  it("derives Anthropic extended thinking from reasoning_effort (no client thinking) with constraint fix-ups", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-4-8",
      messages: [{ role: "user", content: "solve" }],
      reasoning_effort: "high",
      max_tokens: 50,
      temperature: 0,
      top_p: 0.9,
      top_k: 40,
    } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]);
    const thinking = body.thinking as { type: string; budget_tokens: number };
    expect(thinking.type).toBe("enabled");
    // max_tokens must exceed the thinking budget; temperature must be 1; no top_p/top_k.
    expect(body.max_tokens as number).toBeGreaterThan(thinking.budget_tokens);
    expect(body.temperature).toBe(1);
    expect(body.top_p).toBeUndefined();
    expect(body.top_k).toBeUndefined();
  });

  it("derives Anthropic output_config.effort from OpenAI reasoning_effort", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-4-8",
      messages: [{ role: "user", content: "solve" }],
      reasoning_effort: "xhigh",
    } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]);

    expect(body.output_config).toEqual({ effort: "xhigh" });
  });

  it("keeps explicit Anthropic output_config over reasoning_effort-derived output_config", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-4-8",
      messages: [{ role: "user", content: "solve" }],
      reasoning_effort: "high",
      output_config: { effort: "xhigh", verbosity: "normal" },
    } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]);

    expect(body.output_config).toEqual({ effort: "xhigh", verbosity: "normal" });
  });

  it("keeps an explicit client thinking block over a reasoning_effort-derived one", () => {
    const clientThinking = { type: "enabled", budget_tokens: 5000 };
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      thinking: clientThinking,
      reasoning_effort: "high",
    } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]);
    expect(body.thinking).toEqual(clientThinking);
  });

  it("dedupes Claude Code system boilerplate when compatibility-rewriting native Anthropic traffic", () => {
    const spoof = "You are Claude Code, Anthropic's official CLI for Claude.";
    const agentPrompt =
      "\nYou are an interactive agent that helps users with software engineering tasks.\n\nReal client prompt.";
    const taskReminder =
      "The task tools haven't been used recently. Consider whether tool use would help.";
    const userInterrupt =
      "The user sent a new message while you were working: please prioritize it.";
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "system",
          content: [
            { type: "text", text: spoof, cache_control: { type: "ephemeral" } },
            { type: "text", text: agentPrompt, cache_control: { type: "ephemeral" } },
          ],
        },
        { role: "system", content: taskReminder },
        { role: "system", content: taskReminder },
        { role: "system", content: userInterrupt },
        { role: "system", content: userInterrupt },
        { role: "user", content: "hi" },
      ],
    });

    const system = body.system as Array<Record<string, unknown>>;
    const texts = system.map((block) => String(block.text ?? ""));
    expect(texts.filter((text) => text === spoof)).toHaveLength(1);
    expect(texts[1]).toBe(spoof);
    expect(system[1]?.cache_control).toEqual({ type: "ephemeral" });
    expect(texts.filter((text) => text === agentPrompt)).toHaveLength(1);
    expect(texts[2]).toBe(agentPrompt);
    expect(system[2]?.cache_control).toEqual({ type: "ephemeral" });
    expect(texts.filter((text) => text === taskReminder)).toHaveLength(1);
    expect(texts.filter((text) => text === userInterrupt)).toHaveLength(1);
    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toMatchObject({ role: "user" });
    expect(JSON.stringify(messages[0])).not.toContain(spoof);
  });

  it("keeps repeated non-Claude-Code system content and distinct interrupt notices", () => {
    const firstInterrupt =
      "The user sent a new message while you were working: first interruption.";
    const secondInterrupt =
      "The user sent a new message while you were working: second interruption.";
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        { role: "system", content: "repeat this normal instruction" },
        { role: "system", content: "repeat this normal instruction" },
        { role: "system", content: firstInterrupt },
        { role: "system", content: secondInterrupt },
        { role: "user", content: "hi" },
      ],
    });

    const texts = (body.system as Array<Record<string, unknown>>).map((block) =>
      String(block.text ?? ""),
    );
    expect(texts.filter((text) => text === "repeat this normal instruction")).toHaveLength(2);
    expect(texts).toContain(firstInterrupt);
    expect(texts).toContain(secondInterrupt);
  });

  it("sanitizes third-party agent fingerprints in system and tool text for Claude CLI emulation", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "system",
          content: [
            {
              type: "text",
              text: [
                "Keep the project guidance.",
                "",
                "You are OpenCode, an AI coding agent.",
                "",
                "Read https://github.com/anomalyco/opencode before answering.",
                "",
                "Here is some useful information about the environment you are running in:",
              ].join("\n"),
            },
          ],
        },
        { role: "user", content: "Explain Cursor and Open WebUI literally." },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "inspect",
            description: "Inspect an OpenCode, Cursor, and Open WebUI workspace.",
            parameters: { type: "object" },
          },
        },
      ],
    });

    const systemText = ((body.system as Array<Record<string, unknown>>)[3]?.text ?? "") as string;
    expect(systemText).toContain("Keep the project guidance.");
    expect(systemText).not.toContain("You are OpenCode");
    expect(systemText).not.toContain("github.com/anomalyco/opencode");
    expect(systemText).not.toContain(
      "Here is some useful information about the environment you are running in:",
    );
    expect(systemText).toContain("Environment context you are running in:");
    const messages = body.messages as Array<{ content: Array<{ text?: string }> }>;
    expect(messages[0]?.content[0]?.text).toBe("Explain Cursor and Open WebUI literally.");
    const tools = body.tools as Array<{ description?: string }>;
    expect(tools[0]?.description).toContain("O\u200dpenCode");
    expect(tools[0]?.description).toContain("C\u200dursor");
    expect(tools[0]?.description).toContain("O\u200dpen WebUI");
    expect(tools[0]?.description).not.toContain("OpenCode");
  });

  it("maps assistant tool_calls -> tool_use and tool results -> tool_result", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "t1", type: "function", function: { name: "get", arguments: '{"x":1}' } },
          ],
        },
        { role: "tool", tool_call_id: "t1", content: "result" },
      ],
      tools: [{ type: "function", function: { name: "get", parameters: { type: "object" } } }],
    });
    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content[0]).toMatchObject({
      type: "tool_use",
      id: "t1",
      name: "get",
      input: { x: 1 },
    });
    expect(msgs[1]?.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    expect(body.tools as unknown[]).toHaveLength(1);
  });

  it("preserves multipart tool-result content blocks for native Anthropic", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "t1", type: "function", function: { name: "inspect", arguments: "{}" } },
          ],
        },
        {
          role: "tool",
          tool_call_id: "t1",
          content: [
            { type: "text", text: "chart screenshot" },
            { type: "image", url: "data:image/png;base64,abc123", mediaType: "image/png" },
            { type: "document", data: "JVBERi0=", mediaType: "application/pdf", filename: "r.pdf" },
          ],
        },
      ],
    });

    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[1]?.content[0]).toEqual({
      type: "tool_result",
      tool_use_id: "t1",
      content: [
        { type: "text", text: "chart screenshot" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "abc123" } },
        {
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" },
          title: "r.pdf",
        },
      ],
    });
  });

  it("preserves document filename for uploaded file and remote url sources", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "document", fileId: "file_123", filename: "uploaded.pdf" },
            { type: "document", url: "https://example.com/report.pdf", filename: "remote.pdf" },
          ],
        },
      ],
    });

    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([
      {
        type: "document",
        source: { type: "file", file_id: "file_123" },
        title: "uploaded.pdf",
      },
      {
        type: "document",
        source: { type: "url", url: "https://example.com/report.pdf" },
        title: "remote.pdf",
      },
    ]);
  });

  it("preserves assistant thinking history blocks for native Anthropic", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: "visible answer",
          thinking_blocks: [
            { type: "thinking", thinking: "private chain", signature: "sig-1" },
            { type: "redacted_thinking", data: "encrypted" },
          ],
        },
      ],
    });

    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([
      { type: "thinking", thinking: "private chain", signature: "sig-1" },
      { type: "redacted_thinking", data: "encrypted" },
      { type: "text", text: "visible answer" },
    ]);
  });

  it("groups consecutive tool results into one immediate Anthropic user turn", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "t1", type: "function", function: { name: "get", arguments: "{}" } },
            { id: "t2", type: "function", function: { name: "get", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "t1", content: "one" },
        { role: "tool", tool_call_id: "t2", content: "two" },
        { role: "user", content: "next question" },
      ],
    });

    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(msgs[1]?.content).toEqual([
      { type: "tool_result", tool_use_id: "t1", content: "one" },
      { type: "tool_result", tool_use_id: "t2", content: "two" },
      { type: "text", text: "next question" },
    ]);
  });

  it("keeps image parts when a tool-result continuation carries a fresh user correction", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: "I will inspect the chart.",
          tool_calls: [{ id: "t1", type: "function", function: { name: "Bash", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: "t1", content: "ok" },
        {
          role: "user",
          content: [
            { type: "text", text: "这些图表上的数字都应该格式化一下" },
            { type: "image", url: "data:image/png;base64,abc123", mediaType: "image/png" },
          ],
        },
      ],
    });

    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(msgs[1]?.content).toContainEqual({
      type: "tool_result",
      tool_use_id: "t1",
      content: "ok",
    });
    expect(msgs[1]?.content).toContainEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "abc123" },
    });
  });

  it("emits metadata.user_id when provided, omits it otherwise (anti-ban stable device identity)", () => {
    // The Claude subscription anti-ban measure (ref claude-relay-service): a STABLE
    // per-account identity travels in metadata.user_id. The transformer only forwards
    // the ready-made string; the stable value is computed once per account upstream.
    const uid = '{"device_id":"d0","account_uuid":"","session_id":"s0"}';
    const withId = openaiToAnthropicRequest(
      { model: "m", messages: [{ role: "user", content: "hi" }] },
      { metadataUserId: uid },
    );
    expect(withId.metadata).toEqual({ user_id: uid });
    // Back-compat: no opts → no metadata key at all (older callers unaffected).
    const without = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(without.metadata).toBeUndefined();
  });

  it("maps max_completion_tokens to Anthropic max_tokens (LiteLLM parity)", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      max_completion_tokens: 321,
    });

    expect(body.max_tokens).toBe(321);
  });

  it("forwards Anthropic/LiteLLM-native controls: top_k, thinking, and tool_choice", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      top_k: 20,
      thinking: { type: "enabled", budget_tokens: 1024 },
      tool_choice: { type: "function", function: { name: "get_weather" } },
      parallel_tool_calls: false,
    });

    expect(body.top_k).toBe(20);
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 1024 });
    expect(body.tool_choice).toEqual({
      type: "tool",
      name: "get_weather",
      disable_parallel_tool_use: true,
    });
  });

  it("forwards Anthropic-native context, speed, output_config, mcp, and container controls", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
      speed: "fast",
      output_config: { effort: "medium" },
      mcp_servers: [{ type: "url", url: "https://mcp.example/sse", name: "docs" }],
      container: { id: "container_1" },
    });

    expect(body.context_management).toEqual({
      edits: [{ type: "clear_tool_uses_20250919" }],
    });
    expect(body.speed).toBe("fast");
    expect(body.output_config).toEqual({ effort: "medium" });
    expect(body.mcp_servers).toEqual([
      { type: "url", url: "https://mcp.example/sse", name: "docs" },
    ]);
    expect(body.container).toEqual({ id: "container_1" });
  });

  it("preserves client automatic caching without an extra gateway breakpoint", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      cache_control: { type: "ephemeral" },
      messages: [{ role: "user", content: "long context" }],
    });

    expect(body.cache_control).toEqual({ type: "ephemeral" });
    const system = body.system as Array<Record<string, unknown>>;
    expect(system[2]?.cache_control).toBeUndefined();
  });

  it("preserves automatic caching alongside explicit client breakpoints", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      cache_control: { type: "ephemeral" },
      messages: [
        {
          role: "system",
          content: [{ type: "text", text: "long system", cache_control: { type: "ephemeral" } }],
        },
        {
          role: "user",
          content: [
            { type: "text", text: "long context", cache_control: { type: "ephemeral", ttl: "1h" } },
          ],
        },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            parameters: { type: "object" },
            cache_control: { type: "ephemeral" },
          },
        },
      ],
    });

    expect(body.cache_control).toEqual({ type: "ephemeral" });
    const system = body.system as Array<Record<string, unknown>>;
    // [0]=billing, [1]=spoof, [2]=Claude Code agent prompt, [3]=client system.
    expect(system[2]?.cache_control).toBeUndefined();
    expect(system[3]?.cache_control).toEqual({ type: "ephemeral" });
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(messages[0]?.content[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.cache_control).toEqual({ type: "ephemeral" });
  });

  it("keeps client tool-call cache controls on compatibility output", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-5-6",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "t1",
              type: "function",
              function: { name: "lookup", arguments: "{}" },
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
    });
    expect((body.messages as Array<{ content: unknown[] }>)[0]?.content[0]).toMatchObject({
      type: "tool_use",
      cache_control: { type: "ephemeral" },
    });
  });

  it("does not mistake a tool schema property named cache_control for a cache marker", () => {
    const body = openaiToAnthropicRequest({
      model: "claude-opus-5-6",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: {
            name: "configure",
            parameters: {
              type: "object",
              properties: { cache_control: { type: "string" } },
            },
          },
        },
      ],
    });

    const system = body.system as Array<Record<string, unknown>>;
    expect(system[2]?.cache_control).toEqual({ type: "ephemeral" });
  });

  it("folds the `developer` role into system (after spoof, in message order), never a user turn (issue #50)", () => {
    // `developer` is OpenAI's renamed system tier. On the native Anthropic
    // subscription path it must fold into the top-level system param (like
    // `system`), NOT fall through to a user turn — otherwise instruction
    // precedence shifts and hidden instructions leak into the conversation.
    // Matches LiteLLM's map_developer_role_to_system_role (developer == system,
    // original order) and Gemini's collectSystemText policy.
    const body = openaiToAnthropicRequest({
      model: "claude-opus-4-6",
      messages: [
        { role: "system", content: "Be terse." },
        { role: "developer", content: "Prefer metric units." },
        { role: "user", content: "weather in SF?" },
      ],
    });
    const sys = body.system as Array<{ text: string }>;
    expect(sys[0]?.text).toMatch(/^x-anthropic-billing-header:/);
    expect(sys[1]?.text).toBe("You are Claude Code, Anthropic's official CLI for Claude.");
    expect(sys[2]?.text).toContain(
      "You are an interactive agent that helps users with software engineering tasks.",
    );
    expect(sys.slice(3).map((b) => b.text)).toEqual(["Be terse.", "Prefer metric units."]);
    // developer must NOT leak into the conversation as a user message.
    const msgs = body.messages as Array<{ role: string }>;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.role).toBe("user");
    expect(JSON.stringify(body.messages)).not.toContain("Prefer metric units.");
  });

  it("maps a raw base64 image part (data + mediaType) into an Anthropic base64 image block", () => {
    // The `{ type:"image", data, mediaType }` shape (imageBlockFromPart's data branch):
    // raw base64 bytes, no URL — distinct from the image_url data: path.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", data: "QUJD", mediaType: "image/jpeg" },
            // Missing mediaType -> defaults to image/png.
            { type: "image", data: "REVG" },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "REVG" } },
    ]);
  });

  it("drops an image part that carries neither data nor a usable url (imageBlockFromPart -> null)", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            // No data, and a non-data: url -> imageBlockFromPart returns null (dropped).
            { type: "image", url: "https://example.com/cat.png" },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([{ type: "text", text: "look" }]);
  });

  it("maps a document part with a base64 data: url into an Anthropic base64 document block", () => {
    // documentBlockFromPart's `url` branch where the url IS a data: URL -> base64 source.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              url: "data:application/pdf;base64,JVBERi0=",
              filename: "inline.pdf",
            },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content[0]).toEqual({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" },
      title: "inline.pdf",
    });
  });

  it("drops a document part with neither fileId, data, nor url (documentBlockFromPart -> null)", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: [{ type: "document", note: "nothing usable" }] }],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([]);
  });

  it("maps a base64 data: image_url inline image to an Anthropic base64 image block", () => {
    // The OpenAI `image_url` content part with a data: URL -> base64 image (the
    // image_url branch in textBlocksFromContent, lines 205-220).
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this" },
            { type: "image_url", image_url: { url: "data:image/png;base64,SU1H" } },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([
      { type: "text", text: "what is this" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "SU1H" } },
    ]);
  });

  it("drops a non-data image_url (http urls are not inlined as base64)", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "remote" },
            { type: "image_url", image_url: { url: "https://example.com/x.png" } },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([{ type: "text", text: "remote" }]);
  });

  it("falls back to {} when an assistant tool_call carries unparseable arguments", () => {
    // The JSON.parse catch (lines 365-366): malformed arguments must not throw — the
    // tool_use input degrades to an empty object.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "t1", type: "function", function: { name: "run", arguments: "{not json" } },
          ],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content[0]).toEqual({ type: "tool_use", id: "t1", name: "run", input: {} });
  });

  it("emits an empty-text assistant turn when an assistant message has no content or tool_calls", () => {
    // blocks.length === 0 -> the `[{ type:"text", text:"" }]` fallback (line 376).
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "assistant", content: null }],
    });
    const msgs = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(msgs[0]).toEqual({ role: "assistant", content: [{ type: "text", text: "" }] });
  });

  it("ignores a non-object thinking_blocks entry and a block missing both thinking and data", () => {
    // thinkingBlocksFromMessage: a null entry and a block with neither `thinking` nor
    // redacted `data` both yield [] (line 246 / the flatMap empty returns).
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: "answer",
          thinking_blocks: [null, { type: "thinking" }, { type: "thinking", thinking: "kept" }],
        },
      ],
    });
    const msgs = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(msgs[0]?.content).toEqual([
      { type: "thinking", thinking: "kept" },
      { type: "text", text: "answer" },
    ]);
  });

  it("normalizes a bare context_management array into { edits: [...] } and derives the compact beta", () => {
    // contextManagementEdits + normalizeAnthropicContextManagement: a bare array form
    // (not { edits }) is wrapped; a compaction edit adds the compact beta downstream.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      context_management: [{ type: "compaction" }],
    });
    expect(body.context_management).toEqual({ edits: [{ type: "compaction" }] });
  });

  it("uses r.max_tokens when max_completion_tokens is absent", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 99,
    });
    expect(body.max_tokens).toBe(99);
  });

  it("forwards a top-level tool cache_control breakpoint (preferred over the function-level one)", () => {
    // The t.cache_control branch (line 438-439) takes precedence over fn.cache_control.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          cache_control: { type: "ephemeral", ttl: "5m" },
          function: {
            name: "lookup",
            parameters: { type: "object" },
            cache_control: { type: "ephemeral" },
          },
        },
      ],
    });
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "5m" });
  });

  it("forwards a per-tool function cache_control breakpoint", () => {
    // The fn.cache_control branch (not the top-level t.cache_control) lands on the tool.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: {
            name: "lookup",
            parameters: { type: "object" },
            cache_control: { type: "ephemeral" },
          },
        },
      ],
    });
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.cache_control).toEqual({ type: "ephemeral" });
  });

  it("passes a non-function object tool_choice through verbatim (Anthropic-native shape)", () => {
    // anthropicToolChoice else-branch (lines 474-476): an already-Anthropic
    // { type:"tool", name } is forwarded unchanged.
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "x", parameters: { type: "object" } } }],
      tool_choice: { type: "tool", name: "x" } as never,
    });
    expect(body.tool_choice).toEqual({ type: "tool", name: "x" });
  });

  it("maps tool_choice 'required' to Anthropic { type: 'any' } and 'none' to undefined", () => {
    const required = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "x", parameters: { type: "object" } } }],
      tool_choice: "required",
    });
    expect(required.tool_choice).toEqual({ type: "any" });
    const none = openaiToAnthropicRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "x", parameters: { type: "object" } } }],
      tool_choice: "none",
    });
    expect(none.tool_choice).toBeUndefined();
  });

  it("derives the context-management beta even when context_management is a non-object primitive", () => {
    // contextManagementEdits short-circuits to [] for a non-object normalized value
    // (line 167) while the header still flags context-management.
    let seenBeta = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seenBeta = new Headers(init?.headers).get("anthropic-beta") ?? "";
      return new Response(
        JSON.stringify({
          id: "m",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
      responseWorkAdmission: createResponseWorkAdmission({
        capacityBytes: 1024 * 1024,
        jsonAmplification: 2,
        minChargeBytes: 1024,
      }),
    });
    return client
      .chatCompletion({
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        context_management: "verbatim" as never,
      })
      .then(() => {
        expect(seenBeta).toContain("context-management-2025-06-27");
      });
  });
});

// The OAuth subscription endpoint expects real Claude-Code traffic. Real CC injects
// an x-anthropic-billing-header block as system[0] whose cc_version suffix + cch are
// content-derived and recomputed every request — that per-turn churn is what guts
// prompt caching. helm reproduces the block (current client version, system[0] slot)
// but derives the hash from the STABLE system text, so it reads as a normal content
// hash to Anthropic yet stays byte-identical across a conversation's turns. (Pairs
// with the inbound strip of the CLIENT's own rotating header in protocol/anthropic.)
describe("openaiToAnthropicRequest — Claude-Code billing header (anti-ban + cacheable)", () => {
  const billingOf = (b: Record<string, unknown>): string =>
    (b.system as Array<{ text: string }>)[0]?.text ?? "";

  it("emits the billing block as system[0] with the real version, cli entrypoint, and a 5-hex cch", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        { role: "system", content: "house rules" },
        { role: "user", content: "hi" },
      ],
    });
    expect(billingOf(body)).toMatch(
      new RegExp(
        `^x-anthropic-billing-header: cc_version=${CLAUDE_CODE_CLIENT_VERSION.replaceAll(".", "\\.")}\\.[0-9a-f]{3}; cc_entrypoint=cli; cch=[0-9a-f]{5};$`,
      ),
    );
    // No cache_control on the billing block (matches real CC — the breakpoints ride
    // the prompt blocks that follow, not the attribution line).
    expect((body.system as Array<Record<string, unknown>>)[0]?.cache_control).toBeUndefined();
  });

  it("stays byte-identical across turns of the same conversation (cache prefix holds)", () => {
    const turn = (last: string) =>
      billingOf(
        openaiToAnthropicRequest({
          model: "m",
          messages: [
            { role: "system", content: "stable system prompt" },
            { role: "user", content: last },
          ],
        }),
      );
    // Same system, different latest user message → identical billing header.
    expect(turn("first question")).toBe(turn("a much longer follow-up question"));
  });

  it("changes when the system text changes (genuine content derivation)", () => {
    const withSystem = (s: string) =>
      billingOf(
        openaiToAnthropicRequest({
          model: "m",
          messages: [
            { role: "system", content: s },
            { role: "user", content: "x" },
          ],
        }),
      );
    expect(withSystem("alpha")).not.toBe(withSystem("beta"));
  });

  it("re-emits the CLIENT's real version/entrypoint verbatim when the route captured it", () => {
    const body = openaiToAnthropicRequest({
      model: "m",
      messages: [
        { role: "system", content: "house rules" },
        { role: "user", content: "hi" },
      ],
      // The route stamps the inbound CLI's identity here (cch dropped).
      metadata: { client_billing_header: "cc_version=2.1.173.d11; cc_entrypoint=cli" },
    } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]);
    // Real version 2.1.173.d11 passed through; only a stable 5-hex cch is appended.
    expect(billingOf(body)).toMatch(
      /^x-anthropic-billing-header: cc_version=2\.1\.173\.d11; cc_entrypoint=cli; cch=[0-9a-f]{5};$/,
    );
  });

  it("still stabilizes cch (cache) even with a passed-through client identity", () => {
    const turn = (last: string) =>
      billingOf(
        openaiToAnthropicRequest({
          model: "m",
          messages: [
            { role: "system", content: "stable system" },
            { role: "user", content: last },
          ],
          metadata: { client_billing_header: "cc_version=2.1.173.d11; cc_entrypoint=cli" },
        } as unknown as Parameters<typeof openaiToAnthropicRequest>[0]),
      );
    expect(turn("q1")).toBe(turn("a longer q2"));
  });
});

describe("anthropicToOpenAIResponse", () => {
  it("maps text + usage + stop_reason", () => {
    const out = anthropicToOpenAIResponse(
      {
        id: "msg_1",
        content: [{ type: "text", text: "hello world" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      "claude-opus-4-6",
    ) as Record<string, unknown>;
    const choice = (out.choices as Array<Record<string, unknown>>)[0];
    expect((choice?.message as Record<string, unknown>).content).toBe("hello world");
    expect(choice?.finish_reason).toBe("stop");
    expect(out.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  });

  it("maps Anthropic usage.speed to the OpenAI service tier", () => {
    const out = anthropicToOpenAIResponse(
      {
        id: "msg_fast",
        content: [{ type: "text", text: "fast" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5, speed: "fast" },
      },
      "claude-opus-4-8",
    );
    expect(out.service_tier).toBe("fast");
  });

  it("maps tool_use -> tool_calls with finish_reason tool_calls", () => {
    const out = anthropicToOpenAIResponse(
      {
        id: "msg_2",
        content: [{ type: "tool_use", id: "t1", name: "get", input: { x: 1 } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      "m",
    ) as Record<string, unknown>;
    const choice = (out.choices as Array<Record<string, unknown>>)[0];
    const tc = (choice?.message as Record<string, unknown>).tool_calls as Array<
      Record<string, unknown>
    >;
    expect(tc[0]).toMatchObject({ id: "t1", type: "function" });
    expect((tc[0]?.function as Record<string, unknown>).arguments).toBe('{"x":1}');
    expect(choice?.finish_reason).toBe("tool_calls");
  });

  it("tolerates a missing/non-array content and usage (defaults to empty text + zero tokens)", () => {
    // content is not an array -> [] (line 499); usage absent -> all token counts 0.
    const out = anthropicToOpenAIResponse(
      { id: "msg_empty", stop_reason: "end_turn" },
      "m",
    ) as Record<string, unknown>;
    const choice = (out.choices as Array<Record<string, unknown>>)[0];
    expect((choice?.message as Record<string, unknown>).content).toBeNull();
    expect(out.usage).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
  });

  it("defaults the finish_reason to 'stop' for an unknown stop_reason", () => {
    const out = anthropicToOpenAIResponse(
      {
        id: "x",
        content: [{ type: "text", text: "hi" }],
        stop_reason: "something_new",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      "m",
    ) as Record<string, unknown>;
    expect((out.choices as Array<Record<string, unknown>>)[0]?.finish_reason).toBe("stop");
  });

  it("maps Anthropic cache read/write usage into OpenAI prompt token details", () => {
    const out = anthropicToOpenAIResponse(
      {
        id: "msg_cache",
        content: [{ type: "text", text: "cached" }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 40,
          cache_creation_input_tokens: 10,
          cache_creation: {
            ephemeral_5m_input_tokens: 6,
            ephemeral_1h_input_tokens: 4,
          },
          inference_geo: "us",
          output_tokens: 5,
        },
      },
      "m",
    ) as Record<string, unknown>;

    expect(out.usage).toEqual({
      prompt_tokens: 150,
      completion_tokens: 5,
      total_tokens: 155,
      inference_geo: "us",
      prompt_tokens_details: {
        cached_tokens: 40,
        cache_creation_tokens: 10,
        ephemeral_5m_input_tokens: 6,
        ephemeral_1h_input_tokens: 4,
      },
    });
  });
});

function sseResponse(events: object[]): Response {
  const body = events
    .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const testResponseWorkAdmission = createResponseWorkAdmission({
  capacityBytes: 1024 * 1024,
  jsonAmplification: 2,
  minChargeBytes: 1024,
});

function translateForTest(res: Response, idleMs = 0) {
  return translateAnthropicSSE(res, "m", idleMs, undefined, testResponseWorkAdmission);
}

describe("translateAnthropicSSE", () => {
  it("maps message_start/content_block_delta/message_delta/message_stop to OpenAI chunks + [DONE]", async () => {
    const res = sseResponse([
      { type: "message_start", message: { id: "m" } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"role":"assistant"');
    expect(joined).toContain('"content":"Hel"');
    expect(joined).toContain('"content":"lo"');
    expect(joined).toContain('"finish_reason":"stop"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  // order 14: an OpenAI client sends stream_options.include_usage (execute.ts forces
  // it). The Anthropic->OpenAI SSE translation must emit a terminal usage-bearing
  // chunk (choices:[] + usage) before [DONE], else the client (and budget settle) see
  // no token counts. Anthropic carries input/cache on message_start, output on message_delta.
  it("emits a terminal usage chunk (include_usage) before [DONE]", async () => {
    const res = sseResponse([
      {
        type: "message_start",
        message: {
          id: "m",
          usage: {
            input_tokens: 12,
            output_tokens: 1,
            speed: "fast",
            inference_geo: "us",
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 2,
            cache_creation: {
              ephemeral_5m_input_tokens: 1,
              ephemeral_1h_input_tokens: 1,
            },
          },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    // The usage chunk is the last data frame before [DONE].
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
      service_tier?: string;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        inference_geo?: string;
        prompt_tokens_details?: { cached_tokens?: number; cache_creation_tokens?: number };
      };
    };
    expect(parsed.choices).toEqual([]);
    expect(parsed.service_tier).toBe("fast");
    expect(parsed.usage).toMatchObject({
      prompt_tokens: 17,
      completion_tokens: 7,
      total_tokens: 24,
      inference_geo: "us",
      prompt_tokens_details: {
        cached_tokens: 3,
        cache_creation_tokens: 2,
        ephemeral_5m_input_tokens: 1,
        ephemeral_1h_input_tokens: 1,
      },
    });
  });

  it("maps a streaming tool_use (content_block_start + input_json_delta) to OpenAI tool_call deltas", async () => {
    // content_block_start{type:tool_use} -> tool_call header; input_json_delta ->
    // streamed arguments (lines 856-887). finish_reason=tool_calls on tool_use stop.
    const res = sseResponse([
      { type: "message_start", message: { id: "m" } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "tu1", name: "get_weather" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"city":' },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '"SF"}' },
      },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"id":"tu1"');
    expect(joined).toContain('"name":"get_weather"');
    // The first tool_call delta carries index 0 + the function header.
    expect(joined).toContain('"index":0');
    // Streamed args land inside the chunk JSON (inner quotes escaped).
    expect(joined).toContain('{\\"city\\":');
    expect(joined).toContain('\\"SF\\"}');
    expect(joined).toContain('"finish_reason":"tool_calls"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("accumulates cache tokens reported on message_delta and falls back to 'stop' for an unknown stop_reason", async () => {
    // message_delta may carry cache usage (cache_read/creation) and an unmapped
    // stop_reason; the cache fields accumulate (lines 892-895) and the finish falls
    // back to "stop" (line 897 default), while the terminal usage chunk reflects them.
    const res = sseResponse([
      { type: "message_start", message: { id: "m", usage: { input_tokens: 5 } } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
      {
        type: "message_delta",
        delta: { stop_reason: "pause_turn" },
        usage: {
          output_tokens: 3,
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 2,
        },
      },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    const joined = chunks.join("");
    // Unmapped "pause_turn" -> default "stop".
    expect(joined).toContain('"finish_reason":"stop"');
    // Terminal usage frame carries the message_delta cache numbers.
    const dataFrames = joined
      .trimEnd()
      .split("\n\n")
      .filter((fr) => fr.startsWith("data:"));
    const doneIdx = dataFrames.findIndex((fr) => fr.includes("[DONE]"));
    const usageFrame = dataFrames[doneIdx - 1] as string;
    expect(JSON.parse(usageFrame.slice(5).trim())).toMatchObject({
      usage: {
        prompt_tokens: 14, // 5 input + 7 cacheRead + 2 cacheCreation
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: 7, cache_creation_tokens: 2 },
      },
    });
  });

  it("skips a content_block_start that is not a tool_use (e.g. a text block start)", async () => {
    // The content_block_start branch only emits for tool_use; a text block start is a
    // no-op (the else-of-if path inside content_block_start).
    const res = sseResponse([
      { type: "message_start", message: { id: "m" } },
      { type: "content_block_start", index: 0, content_block: { type: "text" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "yo" } },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"content":"yo"');
    expect(joined).not.toContain("tool_calls");
  });

  it("skips malformed SSE frames and frames without a data line", async () => {
    // A frame whose data: is not valid JSON is skipped (JSON.parse catch); a frame with
    // no data: line is skipped too. The valid frames around them still translate.
    const enc = new TextEncoder();
    const body = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
      "event: ping\n\n", // no data line -> skipped
      "event: junk\ndata: {not json}\n\n", // unparseable -> skipped
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(body));
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    const joined = chunks.join("");
    expect(joined).toContain('"content":"ok"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("returns immediately on an empty body (no events, no [DONE])", async () => {
    const res = new Response(null, { status: 200 });
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    expect(chunks).toEqual([]);
  });

  it("re-throws a non-stall reader error unchanged (not wrapped as a timeout)", async () => {
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(async () => {
      for await (const _ of translateForTest(res)) {
        // drain
      }
    }).rejects.toBe(boom);
  });

  it("returns at message_stop without waiting on the idle guard (terminal event stops the read)", async () => {
    vi.useFakeTimers();
    try {
      const enc = new TextEncoder();
      const events = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ];
      // Enqueue the terminal event then DELIBERATELY hold the body open (no close):
      // the generator must return at message_stop, never issuing the idle-guarded read.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const e of events) controller.enqueue(enc.encode(e));
        },
      });
      const res = new Response(stream, { status: 200 });
      const chunks: string[] = [];
      const run = (async () => {
        for await (const c of translateForTest(res, 500)) chunks.push(c);
      })();
      // A regression (no early return) would pend on the next read; advancing past
      // the deadline would then reject. With the fix, run already resolved.
      await vi.advanceTimersByTimeAsync(500);
      await run;
      expect(chunks.join("").trimEnd().endsWith("data: [DONE]")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws UpstreamError(timeout) and cancels when the stream stalls past idleMs", async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      // Emit one event, then hang (no close) so the next read pends.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      });
      const res = new Response(stream, { status: 200 });
      const run = (async () => {
        for await (const _ of translateForTest(res, 500)) {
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

describe("unconfigured Anthropic native parameters", () => {
  it("records configured native mutations on the attempt carrier", async () => {
    const input = createNativePassthroughCarrier({
      protocol: "anthropic_messages",
      headers: {},
      body: {
        model: "custom-future-sonnet",
        temperature: 0.4,
        messages: [{ role: "user", content: "hi" }],
      },
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "test" },
      fetch: async () => jsonResponse({ id: "m", content: [] }),
    });
    await client.nativePassthrough?.(input, { requestCompatibility: sonnetCompatibility });
    expect(input.mutations.body_shims_applied).toContain("temperature_removed_for_model");
    expect(input.body.temperature).toBe(0.4);
  });

  it("preserves known model fields and the native upstream rejection", async () => {
    const body = {
      model: "claude-opus-5-6",
      temperature: 0.4,
      top_p: 0.9,
      thinking: { type: "enabled", budget_tokens: 2048 },
      messages: [{ role: "developer", content: "opaque instruction" }],
    };
    let wire: unknown;
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "test" },
      fetch: async (_url, init) => {
        wire = JSON.parse(String(init?.body));
        return jsonResponse(
          { error: { type: "invalid_request_error", message: "unsupported role" } },
          400,
        );
      },
    });
    await expect(client.nativePassthrough?.(body)).rejects.toMatchObject({ upstreamStatus: 400 });
    expect(wire).toEqual(body);
  });
});

describe.each(["claude-opus-5-6", "claude-sonnet-5-6"])("%s wire compatibility", (model) => {
  const compatibility = loadRuntimeCatalog({ configDir: "config" }).get(`anthropic/${model}`)
    ?.capabilities.requestCompatibility;
  it.each([
    "native",
    "translated",
    "count",
    "native-stream",
    "translated-stream",
  ] as const)("normalizes legacy settings and preserves signed tool history on %s requests", async (path) => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        claudeCliFingerprintMode: "strict",
      },
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        if (path.endsWith("stream"))
          return new Response(
            'event: message_start\ndata: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":1}}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          );
        return jsonResponse({
          id: "m",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      },
    });
    const signed = { type: "thinking", thinking: "", signature: "opaque-signed-history" };
    const body = {
      model,
      max_tokens: 1024,
      temperature: 0.2,
      top_p: 0.9,
      top_k: 40,
      thinking: { type: "enabled", budget_tokens: 2048 },
      output_config: { effort: "medium" },
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [signed, { type: "text", text: "Hello" }] },
        { role: "user", content: "continue" },
      ],
    };
    if (path === "native")
      await client.nativePassthrough?.(body, { requestCompatibility: compatibility });
    else if (path === "count")
      await client.countTokens?.(body, { requestCompatibility: compatibility });
    else if (path === "translated")
      await client.chatCompletion(body, { requestCompatibility: compatibility });
    else if (path === "native-stream") {
      for await (const _ of client.nativePassthroughStream?.(
        { ...body, stream: true },
        { requestCompatibility: compatibility },
      ) ?? []) {
        /* consume */
      }
    } else {
      for await (const _ of client.chatCompletionStream(body, {
        requestCompatibility: compatibility,
      })) {
        /* consume */
      }
    }
    for (const key of ["temperature", "top_p", "top_k", "thinking"])
      expect(sent).not.toHaveProperty(key);
    expect(sent.output_config).toEqual({ effort: "medium" });
    expect(sent.max_tokens).toBe(1024);
    if (path === "native" || path === "native-stream" || path === "count") {
      expect(sent.messages).toEqual(body.messages);
    }
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
  });

  it.each([
    { type: "adaptive", display: "summarized" },
    { type: "between_tools" },
  ])("normalizes native thinking %j without modifying signed history", async (thinking) => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "test" },
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return jsonResponse({
          id: "m",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      },
    });
    const body = {
      model,
      max_tokens: 128000,
      thinking,
      output_config: { effort: "medium" },
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "", signature: "opaque" },
            { type: "text", text: "hello" },
          ],
        },
        { role: "user", content: "continue", output_config: { effort: "medium" } },
      ],
    };
    await client.nativePassthrough?.(body, { requestCompatibility: compatibility });
    if (model === "claude-sonnet-5-6" && thinking.type === "between_tools") {
      expect(sent).not.toHaveProperty("thinking");
      expect(sent.messages).toEqual(body.messages);
      expect(sent.output_config).toEqual(body.output_config);
    } else expect(sent).toMatchObject(body);
  });

  it("preserves adaptive display and forced-tool rejection instead of weakening the request", async () => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "test" },
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return jsonResponse(
          { error: { type: "invalid_request_error", message: "forced tools unsupported" } },
          400,
        );
      },
    });
    const body = {
      model,
      thinking: { type: "adaptive", display: "summarized" },
      tool_choice: { type: "any" },
      messages: [{ role: "user", content: "hi" }],
    };
    await expect(
      client.nativePassthrough?.(body, { requestCompatibility: compatibility }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(sent.thinking).toEqual(body.thinking);
    expect(sent.tool_choice).toEqual(body.tool_choice);
  });
});

describe("Sonnet 5.6 temperature at the wire boundary", () => {
  it.each(["translated", "native"] as const)("omits temperature on %s requests", async (path) => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test",
        claudeCliFingerprintMode: "strict",
      },
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({
          id: "msg_test",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      },
    });
    const body = {
      model: "custom-future-sonnet",
      messages: [{ role: "user", content: "hello" }],
      temperature: 0.2,
      thinking: { type: "adaptive" },
      max_tokens: 64,
    };
    if (path === "translated")
      await client.chatCompletion(body, { requestCompatibility: sonnetCompatibility });
    else await client.nativePassthrough?.(body, { requestCompatibility: sonnetCompatibility });
    expect(sent).not.toHaveProperty("temperature");
    expect(sent.thinking).toEqual({ type: "adaptive" });
    expect(body.temperature).toBe(0.2);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function countCacheControlBlocks(body: Record<string, unknown>): number {
  let count = 0;
  const countBlocks = (value: unknown) => {
    if (!Array.isArray(value)) return;
    for (const block of value as Array<Record<string, unknown>>) {
      if (block.cache_control !== undefined) count += 1;
    }
  };

  countBlocks(body.system);
  for (const message of Array.isArray(body.messages)
    ? (body.messages as Array<Record<string, unknown>>)
    : []) {
    countBlocks(message.content);
  }
  countBlocks(body.tools);
  return count;
}

describe("createAnthropicClient", () => {
  it("keeps official paid API requests free of subscription identity and prompts", async () => {
    let sent: RequestInit | undefined;
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-test" },
      fetch: (async (_url, init) => {
        sent = init;
        return jsonResponse({
          id: "msg",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      }) as typeof fetch,
    });
    await client.chatCompletion({
      model: "claude-haiku-4-5-20251001",
      messages: [
        { role: "system", content: "You summarize receipts." },
        { role: "developer", content: "Keep currency codes." },
        { role: "user", content: "Hi" },
      ],
    });
    expect(JSON.parse(String(sent?.body)).system).toEqual([
      { type: "text", text: "You summarize receipts." },
      { type: "text", text: "Keep currency codes." },
    ]);
    const headers = new Headers(sent?.headers);
    expect(headers.get("x-api-key")).toBe("sk-ant-test");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-app")).toBe(false);
    expect(headers.has("user-agent")).toBe(false);
    expect(headers.get("anthropic-beta") ?? "").not.toMatch(/oauth|claude-code/);
  });

  it("marks the client as the Anthropic Messages native protocol profile", () => {
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: vi.fn() as unknown as typeof fetch,
    });

    expect(client.nativeProtocolProfile).toBe("anthropic_messages");
  });

  it("captureUpstream receives the EXACT Anthropic-native wire body on the TRANSLATE path (not the OpenAI input)", async () => {
    let wireBody = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      wireBody = String(init?.body);
      return jsonResponse({
        id: "msg",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    let captured: string | null = null;
    // An OpenAI-Chat request routed to Anthropic → the adapter translates it to
    // Anthropic-native before POSTing. Codex P2: the capture must be the NATIVE body,
    // not this OpenAI input.
    await client.chatCompletion(
      { model: "claude-x", messages: [{ role: "user", content: "hi" }], max_tokens: 64 },
      {
        captureUpstream: (b) => {
          captured = b;
        },
      },
    );
    // Captured the EXACT bytes that hit the wire …
    expect(captured).toBe(wireBody);
    // … and they are Anthropic-native (max_tokens is a required Anthropic field set by
    // the OpenAI→Anthropic translation), proving we capture post-translation, not the
    // pre-translation adapter input.
    const parsed = JSON.parse(captured ?? "null") as Record<string, unknown>;
    expect(parsed.model).toBe("claude-x");
    expect(parsed.max_tokens).toBe(64);
    expect(Array.isArray(parsed.messages)).toBe(true);
  });

  it("lets the gateway optimize the translated Anthropic body before POST and capture", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(parsed).toMatchObject({ visual_context_compressed: true });
      return jsonResponse({
        id: "msg",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    let captured: string | null = null;

    await client.chatCompletion(
      { model: "claude-x", messages: [{ role: "user", content: "hi" }], max_tokens: 64 },
      {
        captureUpstream: (body) => {
          captured = body;
        },
        optimizeAnthropicBody: async (body) => ({
          ...body,
          visual_context_compressed: true,
        }),
      },
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(captured ?? "null")).toMatchObject({ visual_context_compressed: true });
  });

  it("sends Bearer + Claude-Code identity headers + system spoof; 401-retries once", async () => {
    let calls = 0;
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const h = new Headers(init?.headers);
      seenAuth.push(h.get("Authorization") ?? "");
      expect(h.get("anthropic-beta")).toContain("oauth-2025-04-20");
      expect(h.get("user-agent")).toContain("claude-cli/");
      expect(h.get("x-app")).toBe("cli");
      const sys = (JSON.parse(String(init?.body)) as { system: Array<{ text: string }> }).system;
      expect(sys[0]?.text).toMatch(/^x-anthropic-billing-header:/);
      expect(sys[1]?.text).toContain("You are Claude Code");
      expect(h.get("user-agent")).toBe(`claude-cli/${CLAUDE_CODE_CLIENT_VERSION} (external, cli)`);
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return jsonResponse({
        id: "msg",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    let token = "AT1";
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "AT2";
        },
        currentSecrets: () => [token],
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const resp = (await client.chatCompletion({
      model: "claude-x",
      messages: [{ role: "user", content: "hi" }],
    })) as Record<string, unknown>;
    expect(calls).toBe(2);
    expect(seenAuth).toEqual(["Bearer AT1", "Bearer AT2"]);
    expect(
      ((resp.choices as Array<Record<string, unknown>>)[0]?.message as Record<string, unknown>)
        .content,
    ).toBe("ok");
  });

  it("does not inject unsupported Fast speed on direct Opus 5.6", async () => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static", fastMode: true },
      fetch: async (_url, init) => {
        sent = JSON.parse(String(init?.body));
        return jsonResponse({ content: [], stop_reason: "end_turn" });
      },
    });
    const compatibility = loadRuntimeCatalog({ configDir: "config" }).get(
      "anthropic-api/claude-opus-5-6",
    )?.capabilities.requestCompatibility;
    await client.nativePassthrough?.(
      { model: "claude-opus-5-6", max_tokens: 10, messages: [{ role: "user", content: "ok" }] },
      { requestCompatibility: compatibility },
    );
    expect(sent.model).toBe("claude-opus-5-6");
    expect(sent).not.toHaveProperty("speed");
  });

  it("forces speed=fast when per-account Fast mode is enabled", async () => {
    let sentBody: Record<string, unknown> | null = null;
    let beta = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
      return jsonResponse({
        id: "msg",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static", fastMode: true },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "claude-x",
      messages: [{ role: "user", content: "hi" }],
      speed: "standard",
    });

    expect(sentBody).toEqual(expect.objectContaining({ speed: "fast" }));
    expect(beta).toContain("fast-mode-2026-02-01");
  });

  it("derives the user-agent from the CLIENT's captured version so header + billing block agree", async () => {
    let seenUA = "";
    let seenBilling = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seenUA = new Headers(init?.headers).get("user-agent") ?? "";
      seenBilling =
        (JSON.parse(String(init?.body)) as { system: Array<{ text: string }> }).system[0]?.text ??
        "";
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test-token",
        claudeCliFingerprintMode: "conservative",
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.chatCompletion({
      model: "claude-x",
      messages: [{ role: "user", content: "hi" }],
      metadata: { client_billing_header: "cc_version=2.1.173.d11; cc_entrypoint=cli" },
    } as unknown as Parameters<typeof client.chatCompletion>[0]);
    // user-agent uses the client's semver (no 3-hex suffix); billing block carries the
    // full version+suffix — both reflect 2.1.173, never the fallback client version.
    expect(seenUA).toBe("claude-cli/2.1.173 (external, cli)");
    expect(seenBilling).toMatch(/^x-anthropic-billing-header: cc_version=2\.1\.173\.d11;/);
  });

  it("sends openclaw header parity + a STABLE metadata.user_id on every request (Device ID never rotates)", async () => {
    // Header parity with openclaw's OAuth recipe (accept + dangerous-direct-browser-access)
    // and the anti-ban requirement: the SAME device identity must ride on EVERY request —
    // never regenerated per call (the claude-relay-service session_id-rotation anti-pattern).
    const uid = '{"device_id":"D","account_uuid":"","session_id":"S"}';
    const seenMeta: unknown[] = [];
    const seenSessionHeaders: string[] = [];
    const seenRequestIds: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      expect(h.get("accept")).toBe("application/json");
      expect(h.get("anthropic-dangerous-direct-browser-access")).toBe("true");
      expect(h.get("x-app")).toBe("cli");
      expect(h.get("x-stainless-lang")).toBeNull();
      expect(h.get("x-stainless-runtime")).toBeNull();
      expect(h.get("x-stainless-retry-count")).toBeNull();
      expect(h.get("x-stainless-timeout")).toBeNull();
      seenSessionHeaders.push(h.get("x-claude-code-session-id") ?? "");
      seenRequestIds.push(h.get("x-client-request-id") ?? "");
      seenMeta.push((JSON.parse(String(init?.body)) as { metadata?: unknown }).metadata);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer T",
        metadataUserId: uid,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "a" }] });
    await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "b" }] });
    expect(seenMeta).toHaveLength(2);
    expect(seenMeta[0]).toEqual({ user_id: uid });
    expect(seenMeta[1]).toEqual(seenMeta[0]); // identical across requests → no rotation
    expect(seenSessionHeaders).toEqual(["S", "S"]);
    expect(seenRequestIds).toHaveLength(2);
    expect(seenRequestIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(seenRequestIds[1]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(seenRequestIds[0]).not.toBe(seenRequestIds[1]);
  });

  it("defaults OAuth subscription traffic to strict Claude CLI shape with cache-stable CCH", async () => {
    const uid = '{"device_id":"D","account_uuid":"","session_id":"S"}';
    const seenBodies: string[] = [];
    const seenHeaderOrders: string[][] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seenBodies.push(String(init?.body));
      seenHeaderOrders.push(Object.keys(init?.headers as Record<string, string>));
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer T",
        metadataUserId: uid,
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 64,
    });
    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 65,
    });
    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "changed system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 65,
    });

    const first = JSON.parse(seenBodies[0] ?? "{}") as {
      system: Array<{ text: string }>;
    };
    const second = JSON.parse(seenBodies[1] ?? "{}") as {
      system: Array<{ text: string }>;
    };
    const third = JSON.parse(seenBodies[2] ?? "{}") as {
      system: Array<{ text: string }>;
    };
    const firstCch = first.system[0]?.text.match(/\bcch=([0-9a-f]{5});/)?.[1];
    const secondCch = second.system[0]?.text.match(/\bcch=([0-9a-f]{5});/)?.[1];
    const thirdCch = third.system[0]?.text.match(/\bcch=([0-9a-f]{5});/)?.[1];
    expect(firstCch).toMatch(/^[0-9a-f]{5}$/);
    expect(firstCch).not.toBe("00000");
    // Strict mode keeps Claude-like shape/order, but CCH must remain cache-prefix
    // stable so changing non-prefix request fields does not burn prompt cache.
    expect(secondCch).toBe(firstCch);
    expect(thirdCch).not.toBe(firstCch);
    expect(Object.keys(first)).toEqual(["model", "messages", "system", "metadata", "max_tokens"]);
    expect(seenHeaderOrders[0]?.slice(0, 6)).toEqual([
      "Accept",
      "Authorization",
      "Content-Type",
      "User-Agent",
      "X-Claude-Code-Session-Id",
      "anthropic-beta",
    ]);
  });

  it("strict signing only replaces the billing CCH placeholder, never user text", async () => {
    let sentBody = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = String(init?.body);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer T" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "m",
      messages: [
        {
          role: "user",
          content: "Please quote this exactly: x-anthropic-billing-header: cch=abcde;",
        },
      ],
      max_tokens: 64,
    });

    const parsed = JSON.parse(sentBody) as {
      messages: Array<{ content: Array<{ text: string }> }>;
      system: Array<{ text: string }>;
    };
    expect(parsed.messages[0]?.content[0]?.text).toContain("cch=abcde;");
    const billing = parsed.system[0]?.text ?? "";
    expect(billing).toMatch(/^x-anthropic-billing-header:/);
    expect(billing).toMatch(/\bcch=[0-9a-f]{5};$/);
    expect(billing).not.toContain("cch=00000;");
  });

  it("does not inject billing fingerprints into official static-key requests", async () => {
    const seenCch: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { system: Array<{ text: string }> };
      seenCch.push(body.system[0]?.text.match(/\bcch=([0-9a-f]{5});/)?.[1] ?? "");
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 64,
    });
    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 65,
    });

    expect(seenCch).toHaveLength(2);
    expect(seenCch).toEqual(["", ""]);
  });

  it("defaults non-official Anthropic-compatible relays to strict shape with cache-stable CCH", async () => {
    const seenCch: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { system: Array<{ text: string }> };
      seenCch.push(body.system[0]?.text.match(/\bcch=([0-9a-f]{5});/)?.[1] ?? "");
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://claude-code-relay.example", apiKey: "relay-key" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 64,
    });
    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "stable system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 65,
    });
    await client.chatCompletion({
      model: "m",
      messages: [
        { role: "system", content: "changed system" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 65,
    });

    expect(seenCch).toHaveLength(3);
    expect(seenCch[0]).toMatch(/^[0-9a-f]{5}$/);
    expect(seenCch[0]).not.toBe("00000");
    expect(seenCch[1]).toBe(seenCch[0]);
    expect(seenCch[2]).not.toBe(seenCch[0]);
  });

  it("strict Claude CLI tool pipeline matches the golden fixture and restores tool names", async () => {
    let sentBody = "";
    let sentHeaderOrder: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = String(init?.body);
      sentHeaderOrder = Object.keys(init?.headers as Record<string, string>);
      const body = JSON.parse(sentBody) as { tools: Array<{ name: string }> };
      return jsonResponse({
        id: "m",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: body.tools[0]?.name,
            input: { path: "README.md" },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer T",
        metadataUserId: '{"device_id":"D","account_uuid":"","session_id":"S"}',
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const response = await client.chatCompletion({
      model: "claude-opus-4-8",
      messages: [
        {
          role: "system",
          content: [{ type: "text", text: "stable system", cache_control: { type: "ephemeral" } }],
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "read the file",
              cache_control: { type: "ephemeral", ttl: "1h" },
            },
          ],
        },
      ],
      max_tokens: 4096,
      thinking: { type: "enabled", budget_tokens: 1024 },
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
      tool_choice: { type: "function", function: { name: "read_file" } },
      tools: [
        {
          type: "function",
          cache_control: { type: "ephemeral" },
          function: {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object" },
          },
        },
        {
          type: "function",
          cache_control: { type: "ephemeral" },
          function: {
            name: "mcp__codegraph__codegraph_context",
            description: "Load code context",
            parameters: { type: "object", properties: { query: { type: "string" } } },
          },
        },
      ],
    });

    const parsed = JSON.parse(sentBody) as Record<string, unknown> & {
      tools: Array<{
        name: string;
        input_schema: Record<string, unknown>;
        cache_control?: unknown;
      }>;
      tool_choice: Record<string, unknown>;
    };
    expect(Object.keys(parsed)).toEqual(STRICT_CLAUDE_CLI_TOOL_GOLDEN.bodyKeys);
    expect(sentHeaderOrder.slice(0, STRICT_CLAUDE_CLI_TOOL_GOLDEN.headerPrefix.length)).toEqual(
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.headerPrefix,
    );
    expect(parsed.tools.map((tool) => tool.name)).toEqual([
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.toolAliases.read_file,
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.toolAliases.mcp__codegraph__codegraph_context,
    ]);
    expect(parsed.tools[0]?.input_schema).toEqual({ type: "object", properties: {} });
    expect(parsed.tool_choice).toEqual({ type: "tool", name: "Read" });
    expect(parsed.thinking).toBeUndefined();
    expect(parsed.context_management).toBeUndefined();
    const system = parsed.system as Array<Record<string, unknown>>;
    const messages = parsed.messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(system[2]?.cache_control).toBeUndefined();
    expect(system[3]?.cache_control).toEqual({ type: "ephemeral" });
    expect(messages[0]?.content[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(parsed.tools[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(parsed.tools[1]?.cache_control).toEqual({ type: "ephemeral" });
    expect(countCacheControlBlocks(parsed)).toBe(
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.maxCacheControlBlocks,
    );
    const narrowedResponse = response as {
      choices: Array<{
        message: { tool_calls?: Array<{ function: { name: string } }> };
      }>;
    };
    expect(narrowedResponse.choices[0]?.message.tool_calls?.[0]?.function.name).toBe("read_file");
  });

  it("leaves excessive client cache markers for the upstream validation error", async () => {
    let sent: Record<string, unknown> = {};
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer test-only",
        claudeCliFingerprintMode: "strict",
      },
      fetch: (async (_url, init) => {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            error: { type: "invalid_request_error", message: "too many cache breakpoints" },
          }),
          { status: 400 },
        );
      }) as typeof fetch,
    });
    await expect(
      client.chatCompletion({
        model: "claude-opus-5",
        messages: [
          {
            role: "user",
            content: Array.from({ length: 5 }, (_, i) => ({
              type: "text",
              text: `section ${i}`,
              cache_control: { type: "ephemeral" },
            })),
          },
        ],
      }),
    ).rejects.toMatchObject({ upstreamStatus: 400 });
    expect(countCacheControlBlocks(sent)).toBe(5);
  });

  it("strict Claude CLI tool pipeline preserves the reverse map across a 401 retry", async () => {
    let calls = 0;
    let token = "AT1";
    const sentToolNames: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as { tools: Array<{ name: string }> };
      sentToolNames.push(body.tools[0]?.name ?? "");
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return jsonResponse({
        id: "m",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: body.tools[0]?.name,
            input: { path: "README.md" },
          },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "AT2";
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const response = await client.chatCompletion({
      model: "claude-x",
      messages: [{ role: "user", content: "read" }],
      tools: [
        {
          type: "function",
          function: { name: "read_file", parameters: { type: "object" } },
        },
      ],
    });

    const narrowedResponse = response as {
      choices: Array<{
        message: { tool_calls?: Array<{ function: { name: string } }> };
      }>;
    };
    expect(calls).toBe(2);
    expect(sentToolNames).toEqual([
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.toolAliases.read_file,
      STRICT_CLAUDE_CLI_TOOL_GOLDEN.toolAliases.read_file,
    ]);
    expect(narrowedResponse.choices[0]?.message.tool_calls?.[0]?.function.name).toBe("read_file");
  });

  it("adds feature beta headers for Anthropic context_management and fast mode", async () => {
    let seen: Headers | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.chatCompletion({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
      speed: "fast",
    });

    const beta = (seen as unknown as Headers).get("anthropic-beta") ?? "";
    expect(beta).toContain("context-management-2025-06-27");
    expect(beta).toContain("fast-mode-2026-02-01");
  });

  it("adds feature beta headers for structured output, advisor, and tool search", async () => {
    let seen: Headers | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.nativePassthrough?.({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      output_config: { type: "json_schema", schema: { type: "object" } },
      tools: [
        { type: "advisor_20260301", name: "advisor" },
        { type: "tool_search_tool_bm25_20251119", name: "search" },
      ],
    });

    const beta = (seen as unknown as Headers).get("anthropic-beta") ?? "";
    expect(beta).toContain("structured-outputs-2025-11-13");
    expect(beta).toContain("advisor-tool-2026-03-01");
    expect(beta).toContain("advanced-tool-use-2025-11-20");
  });

  it("calls the Anthropic count_tokens endpoint with token-counting beta", async () => {
    let seenUrl = "";
    let seen: Headers | null = null;
    let sentBody: unknown;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seenUrl = url;
      seen = new Headers(init?.headers);
      sentBody = JSON.parse(String(init?.body));
      return jsonResponse({ input_tokens: 123 });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const body = {
      model: "claude-x",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    };
    const out = await client.countTokens?.(body);

    expect(out).toEqual({ input_tokens: 123 });
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages/count_tokens");
    expect(sentBody).toEqual(body);
    const beta = (seen as unknown as Headers).get("anthropic-beta") ?? "";
    expect(beta).toContain("token-counting-2024-11-01");
  });

  it("throws UpstreamError on a persistent non-401 error", async () => {
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse({ error: "boom" }, 500)) as unknown as typeof fetch,
    });
    await expect(
      client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  it("requires exactly one of apiKey / getAuthHeader", () => {
    expect(() =>
      createAnthropicClient({
        config: { baseUrl: "https://x", apiKey: "k", getAuthHeader: async () => "Bearer y" },
      }),
    ).toThrow(/exactly one/);
  });

  it("streams: translates the Anthropic SSE to OpenAI chunks (chatCompletionStream) and injects stream:true", async () => {
    let sentBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return sseResponse([
        { type: "message_start", message: { id: "m", usage: { input_tokens: 4 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ]);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.chatCompletionStream({
      model: "claude-x",
      messages: [{ role: "user", content: "hi" }],
    })) {
      chunks.push(c);
    }
    // The chat-stream path forces stream:true onto the translated Anthropic body.
    expect(sentBody?.stream).toBe(true);
    const joined = chunks.join("");
    expect(joined).toContain('"role":"assistant"');
    expect(joined).toContain('"content":"Hi"');
    expect(joined).toContain('"finish_reason":"stop"');
    expect(joined.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("streams: restores strict-cloaked tool names back to the client names", async () => {
    let sentToolName = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { tools: Array<{ name: string }> };
      sentToolName = body.tools[0]?.name ?? "";
      return sseResponse([
        { type: "message_start", message: { id: "m", usage: { input_tokens: 4 } } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_1", name: sentToolName, input: {} },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"path":"README.md"}' },
        },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ]);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer T" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const c of client.chatCompletionStream({
      model: "claude-x",
      messages: [{ role: "user", content: "read" }],
      tools: [
        {
          type: "function",
          function: { name: "read_file", parameters: { type: "object" } },
        },
      ],
    })) {
      chunks.push(c);
    }

    expect(sentToolName).toBe(STRICT_CLAUDE_CLI_TOOL_GOLDEN.toolAliases.read_file);
    const joined = chunks.join("");
    expect(joined).toContain('"name":"read_file"');
    expect(joined).not.toContain('"name":"Read"');
  });

  it("streams: throws UpstreamError before the first chunk on a non-2xx (no breaker-tripping mid-stream)", async () => {
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse({ error: "rate" }, 429)) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      for await (const _ of client.chatCompletionStream({
        model: "m",
        messages: [{ role: "user", content: "x" }],
      })) {
        // must never yield
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect((caught as UpstreamError).upstreamStatus).toBe(429);
  });

  it("streams: 401-retries once before the first chunk (chatCompletionStream)", async () => {
    let calls = 0;
    let token = "AT1";
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      seenAuth.push(new Headers(init?.headers).get("Authorization") ?? "");
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return sseResponse([
        { type: "message_start", message: { id: "m" } },
        { type: "message_stop" },
      ]);
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "AT2";
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.chatCompletionStream({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    })) {
      chunks.push(c);
    }
    expect(calls).toBe(2);
    expect(seenAuth).toEqual(["Bearer AT1", "Bearer AT2"]);
    expect(chunks.join("").trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("maps a connect/TTFB timeout (internal abort, no external signal) to UpstreamError(timeout)", async () => {
    vi.useFakeTimers();
    try {
      // fetch that rejects the moment its signal aborts — the internal withTimeout
      // controller fires at timeoutMs. isTimeout() && !isExternalAbort() -> timeout.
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
      const client = createAnthropicClient({
        config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static", timeoutMs: 50 },
        fetch: fetchMock as unknown as typeof fetch,
      });
      const run = client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
      const assertion = expect(run).rejects.toMatchObject({ errorClass: "timeout" });
      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a proven pre-connect timeout then preserves its credential-safe cause", async () => {
    // The non-timeout catch arm: fetch rejects for a reason OTHER than the internal
    // abort. UND_ERR_CONNECT_TIMEOUT is a transient connection error, so it is retried at the
    // fetch boundary ([0,0] backoff keeps the test instant); once the budget is
    // exhausted the ORIGINAL error propagates (executor treats it as a provider failure).
    const boom = Object.assign(new Error("UND_ERR_CONNECT_TIMEOUT sk-static"), {
      code: "UND_ERR_CONNECT_TIMEOUT",
    });
    const fetch = vi.fn(async () => {
      throw boom;
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        apiKey: "sk-static",
        connectRetryBackoffMs: [0, 0],
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    let caught: unknown;
    try {
      await client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    expect(JSON.stringify(caught)).not.toContain("sk-static");
    expect(JSON.stringify(caught)).toContain("UND_ERR_CONNECT_TIMEOUT");
    expect(fetch).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
  });

  it.each([
    "ECONNRESET",
    "EPIPE",
    "UND_ERR_SOCKET",
  ])("does not replay a possibly accepted native POST after %s", async (code) => {
    const fetch = vi.fn(async () => {
      throw Object.assign(new Error("socket failure"), { code });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        apiKey: "sk-static",
        connectRetryBackoffMs: [0, 0],
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(
      client.nativePassthrough?.({
        model: "claude-opus-5-6",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 16,
      }),
    ).rejects.toBeInstanceOf(UpstreamError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [529, "x-should-retry", "false", "stream"],
    [503, "x-should-retry", "false", "json"],
    [401, "x-should-retry", "false", "count"],
    [401, "retry-after", "2", "count"],
    [529, "retry-after", "120", "json"],
    [503, "retry-after", "11", "stream"],
  ] as const)("preserves %i with %s=%s without replaying %s", async (status, name, value, mode) => {
    vi.useFakeTimers();
    try {
      const error = { type: "error", error: { message: "busy" } };
      const fetch = vi.fn(async () => Response.json(error, { status, headers: { [name]: value } }));
      const refresh = vi.fn();
      const client = createAnthropicClient({
        config: {
          baseUrl: "https://api.anthropic.com",
          getAuthHeader: async () => "Bearer fixture",
          onUnauthorized: refresh,
        },
        fetch,
      });
      const body = {
        model: "claude-test",
        messages: [{ role: "user", content: "hi" }],
        stream: mode === "stream",
      };
      const result =
        mode === "stream"
          ? client.nativePassthroughStream?.(body)[Symbol.asyncIterator]().next()
          : mode === "count"
            ? client.countTokens?.(body)
            : client.nativePassthrough?.(body);
      const assertion = expect(result).rejects.toMatchObject({
        upstreamStatus: status,
        upstreamHeaders: { [name]: value },
        providerRaw: error,
      });
      await vi.runAllTimersAsync();
      await assertion;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits the full ten-second Retry-After before retrying an Anthropic overload", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(null, { status: 529, headers: { "retry-after": "10" } }),
        )
        .mockResolvedValueOnce(Response.json({ id: "ok" }));
      const client = createAnthropicClient({
        config: { baseUrl: "https://api.anthropic.com", apiKey: "fixture" },
        fetch,
      });
      const result = client.nativePassthrough?.({
        model: "claude-test",
        messages: [{ role: "user", content: "hi" }],
      });
      await vi.advanceTimersByTimeAsync(9999);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toEqual({ id: "ok" });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // Anthropic 529 "Overloaded" is the loudest source of transient capacity failures.
  // Surfacing the first one burns a fallback candidate (or 502s a single-candidate
  // chain) for a blip the client would have survived with a short pause.
  it("sleeps and re-issues the SAME request on a 529 overload, then serves the retry", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { type: "overloaded_error" } }), { status: 529 }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              id: "msg_1",
              content: [{ type: "text", text: "hi" }],
              usage: { input_tokens: 1, output_tokens: 1 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      const client = createAnthropicClient({
        config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      const call = client.chatCompletion({
        model: "m",
        messages: [{ role: "user", content: "x" }],
      });
      // The retry only fires AFTER a real pause — no busy-loop hammering the upstream.
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(call).resolves.toMatchObject({ id: "msg_1" });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1]?.[1]?.body).toBe(fetch.mock.calls[0]?.[1]?.body);
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces the 529 as UpstreamError once the overload retry budget is exhausted", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { type: "overloaded_error" } }), { status: 529 }),
      );
      const client = createAnthropicClient({
        config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      const call = client.chatCompletion({
        model: "m",
        messages: [{ role: "user", content: "x" }],
      });
      const assertion = expect(call).rejects.toMatchObject({
        errorClass: "upstream_error",
        upstreamStatus: 529, // real status preserved for the executor + telemetry
      });
      await vi.advanceTimersByTimeAsync(4_000); // 1s + 3s backoff schedule
      await assertion;
      expect(fetch).toHaveBeenCalledTimes(3); // 1 initial + 2 overload retries
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a 500 — an unspecified server fault is not capacity pressure", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }),
    );
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    await expect(
      client.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ upstreamStatus: 500 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("abandons the overload retry when the client disconnects during the backoff", async () => {
    vi.useFakeTimers();
    try {
      const ac = new AbortController();
      const fetch = vi.fn(async () => new Response("overloaded", { status: 529 }));
      const client = createAnthropicClient({
        config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      const call = client.chatCompletion(
        { model: "m", messages: [{ role: "user", content: "x" }] },
        { signal: ac.signal },
      );
      const assertion = expect(call).rejects.toMatchObject({ upstreamStatus: 529 });
      ac.abort();
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;
      expect(fetch).toHaveBeenCalledTimes(1); // no attempt burned after the disconnect
    } finally {
      vi.useRealTimers();
    }
  });

  it("does NOT convert an external client abort into a timeout (client disconnect is not a provider failure)", async () => {
    // Real timers: the internal timeout is huge so it never fires; the CLIENT aborts.
    // isExternalAbort() is then true, so the catch re-throws the raw abort error, NOT
    // UpstreamError(timeout) (a client disconnect must not look like a provider fault).
    const ext = new AbortController();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        // The combined signal may already be aborted by the time fetch is invoked
        // (a listener added to an already-aborted signal never fires), so check first.
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static", timeoutMs: 600_000 },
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
});

// Native protocol passthrough (issue #217, Phase 1): an Anthropic-native /v1/messages
// body routed to an Anthropic subscription backend skips BOTH translators — the body
// is forwarded VERBATIM (no openai->anthropic mangling, no system spoof injection) and
// the upstream JSON is returned VERBATIM (no anthropic->openai response translation).
// Reuses the same HTTP core (headers/withTimeout/401-retry/scrub/errorFromResponse).
describe("createAnthropicClient — nativePassthrough", () => {
  // The verbatim native Anthropic body a real Claude Code request would send. Note it
  // ALREADY carries its own system[0] billing block + spoof preamble; passthrough must
  // NOT re-derive or inject anything.
  function nativeBody(): Record<string, unknown> {
    return {
      model: "claude-opus-4-6",
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.173.d11; cch=abcde;" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
        { type: "text", text: "house rules" },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      max_tokens: 1024,
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
      speed: "fast",
    };
  }

  it("recovers a whitelisted XML tool call in a native JSON response when explicitly enabled", async () => {
    const invoke = [
      '<invoke name="Bash">',
      '<parameter name="command">git status</parameter>',
      '<parameter name="timeout">600000</parameter>',
      "</invoke>",
    ].join("\n");
    const upstream = {
      id: "msg_xml",
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: invoke }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(
      {
        ...nativeBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    );

    expect(out).toMatchObject({
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_synthetic_0",
          name: "Bash",
          input: { command: "git status", timeout: 600000 },
        },
      ],
    });
  });

  it("recovers a terminal whitelisted XML tool call from a native end-turn JSON response", async () => {
    const upstream = {
      id: "msg_xml_end_turn",
      type: "message",
      role: "assistant",
      content: [
        {
          type: "text",
          text: '<invoke name="Bash"><parameter name="command">git status</parameter></invoke>',
        },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(
      { ...nativeBody(), tools: [{ name: "Bash", input_schema: { type: "object" } }] },
      { toolCallXmlRecovery: true },
    );

    expect(out).toMatchObject({
      stop_reason: "tool_use",
      content: [expect.objectContaining({ type: "tool_use", name: "Bash" })],
    });
  });

  it("does not recover XML when the native JSON already has a structured tool_use", async () => {
    const upstream = {
      id: "msg_mixed_tools",
      type: "message",
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_real", name: "Read", input: { file_path: "/tmp/a" } },
        {
          type: "text",
          text: '<invoke name="Bash"><parameter name="command">rm -rf /tmp/a</parameter></invoke>',
        },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(
      {
        ...nativeBody(),
        tools: [
          { name: "Read", input_schema: { type: "object" } },
          { name: "Bash", input_schema: { type: "object" } },
        ],
      },
      { toolCallXmlRecovery: true },
    );

    expect(out).toEqual(upstream);
  });

  it.each([
    {
      label: "the request-scoped flag is off",
      stopReason: "tool_use",
      toolName: "Bash",
      flag: false,
    },
    {
      label: "the stop reason is not tool_use or end_turn",
      stopReason: "max_tokens",
      toolName: "Bash",
      flag: true,
    },
    {
      label: "the leaked name is not declared",
      stopReason: "tool_use",
      toolName: "Read",
      flag: true,
    },
  ])("leaves native XML JSON untouched when $label", async ({ stopReason, toolName, flag }) => {
    const invoke = [
      '<invoke name="Bash">',
      '<parameter name="command">git status</parameter>',
      "</invoke>",
    ].join("\n");
    const upstream = {
      id: "msg_xml_guard",
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: invoke }],
      stop_reason: stopReason,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });

    const out = await client.nativePassthrough?.(
      { ...nativeBody(), tools: [{ name: toolName, input_schema: { type: "object" } }] },
      { toolCallXmlRecovery: flag },
    );

    expect(out).toEqual(upstream);
  });

  it("forwards the native body VERBATIM (no spoof injection, no openai->anthropic mangling)", async () => {
    const body = nativeBody();
    let sentBody: unknown;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return jsonResponse({
        id: "msg_pt",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://relay.example/anthropic", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.nativePassthrough?.(body);
    // Byte-for-byte equal to the input — the body is the carrier, unmodified.
    expect(sentBody).toEqual(body);
  });

  it("overrides native passthrough speed when per-account Fast mode is enabled", async () => {
    const body = { ...nativeBody(), speed: "standard" };
    let sentBody: Record<string, unknown> | null = null;
    let beta = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      beta = new Headers(init?.headers).get("anthropic-beta") ?? "";
      return jsonResponse({
        id: "msg_pt",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static", fastMode: true },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.nativePassthrough?.(body);

    expect(sentBody).toEqual(expect.objectContaining({ speed: "fast" }));
    expect(beta).toContain("fast-mode-2026-02-01");
  });

  it("returns the upstream native JSON VERBATIM (no anthropicToOpenAIResponse translation)", async () => {
    const upstream = {
      id: "msg_pt",
      type: "message",
      role: "assistant",
      content: [
        { type: "text", text: "native answer" },
        { type: "tool_use", id: "tu1", name: "Bash", input: { cmd: "ls" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 },
    };
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => jsonResponse(upstream)) as unknown as typeof fetch,
    });
    const out = await client.nativePassthrough?.(nativeBody());
    // Native shape preserved — `content` blocks survive, no `choices` wrapping.
    expect(out).toEqual(upstream);
  });

  it("derives anthropic-version/beta/auth headers from the native body (system/context_management/speed)", async () => {
    let seen: Headers | null = null;
    let seenUrl = "";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      seenUrl = url;
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer ATX" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.nativePassthrough?.(nativeBody());
    const h = seen as unknown as Headers;
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(h.get("anthropic-version")).toBe("2023-06-01");
    expect(h.get("Authorization")).toBe("Bearer ATX");
    const beta = h.get("anthropic-beta") ?? "";
    // Betas derived from the native body's context_management + speed:fast.
    expect(beta).toContain("oauth-2025-04-20");
    expect(beta).toContain("context-management-2025-06-27");
    expect(beta).toContain("fast-mode-2026-02-01");
    // user-agent derived from the body's system[0] billing version (2.1.173).
    expect(h.get("user-agent")).toBe("claude-cli/2.1.173 (external, cli)");
  });

  it("preserves client headers/raw body through the native carrier while replacing auth", async () => {
    const body = nativeBody();
    const rawBody = JSON.stringify(body, null, 2);
    let sentBody = "";
    let seen: Headers | null = null;
    const carrier = {
      protocol: "anthropic_messages" as const,
      body,
      raw_body: rawBody,
      headers: {
        "content-type": "application/json",
        "anthropic-beta": "client-beta-2026-01-01",
        "user-agent": "client-claude/9.9.9",
        "x-client-feature": "keep-me",
        authorization: "Bearer client-secret",
        "x-api-key": "client-key",
        "x-functions-key": "unrelated-credential",
        password: "unrelated-password",
        "x-access-code": "unrelated-code",
        "x-client-cert": "unrelated-cert",
        "x-stainless-lang": "js",
        "idempotency-key": "request-once",
        "x-session-key": "client-session",
        connection: "keep-alive",
        "content-length": "999",
        "x-helm-trace": "internal",
      },
      mutations: {},
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = String(init?.body);
      seen = new Headers(init?.headers);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer ATX" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    await client.nativePassthrough?.(carrier);

    const h = seen as unknown as Headers;
    expect(sentBody).toBe(rawBody);
    expect(h.get("x-client-feature")).toBeNull();
    expect(h.get("password")).toBeNull();
    expect(h.get("x-access-code")).toBeNull();
    expect(h.get("x-client-cert")).toBeNull();
    expect(h.get("Authorization")).toBe("Bearer ATX");
    expect(h.get("x-api-key")).toBeNull();
    expect(h.get("connection")).toBeNull();
    expect(h.get("x-functions-key")).toBeNull();
    expect(h.get("idempotency-key")).toBe("request-once");
    expect(h.get("x-session-key")).toBe("client-session");
    expect(h.get("content-length")).toBeNull();
    expect(h.get("x-helm-trace")).toBeNull();
    expect(h.get("user-agent")).toBe("client-claude/9.9.9");
    expect(h.get("x-stainless-lang")).toBe("js");
    expect(h.get("x-client-request-id")).toBeNull();
    expect(h.get("x-claude-code-session-id")).toBeNull();
    const beta = h.get("anthropic-beta") ?? "";
    expect(beta).toContain("client-beta-2026-01-01");
    expect(beta).toBe("client-beta-2026-01-01");
    expect(carrier.mutations).toMatchObject({
      auth_replaced: true,
      content_length_recomputed: true,
    });
    expect((carrier.mutations as Record<string, unknown>).headers_dropped).toEqual(
      expect.arrayContaining([
        "authorization",
        "content-length",
        "connection",
        "x-api-key",
        "x-helm-trace",
      ]),
    );
    expect((carrier.mutations as Record<string, unknown>).headers_overwritten ?? []).not.toContain(
      "anthropic-beta",
    );
    expect((carrier.mutations as Record<string, unknown>).headers_overwritten ?? []).not.toContain(
      "user-agent",
    );
  });

  it("throws UpstreamError with the real upstreamStatus + scrubbed body on a non-2xx", async () => {
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer SECRET-TOKEN",
        currentSecrets: () => ["SECRET-TOKEN"],
      },
      fetch: (async () =>
        jsonResponse(
          { error: { type: "rate_limit", token: "SECRET-TOKEN" } },
          429,
        )) as unknown as typeof fetch,
    });
    let caught: unknown;
    try {
      await client.nativePassthrough?.(nativeBody());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UpstreamError);
    const err = caught as UpstreamError;
    expect(err.upstreamStatus).toBe(429);
    // The redacted body must not leak the secret token.
    expect(JSON.stringify(err.providerRaw)).not.toContain("SECRET-TOKEN");
    expect(JSON.stringify(err.providerRaw)).toContain("[redacted]");
  });

  it("triggers onUnauthorized and replays once on a 401", async () => {
    let calls = 0;
    let token = "AT1";
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      seenAuth.push(new Headers(init?.headers).get("Authorization") ?? "");
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return jsonResponse({
        id: "m",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "AT2";
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const out = await client.nativePassthrough?.(nativeBody());
    expect(calls).toBe(2);
    expect(seenAuth).toEqual(["Bearer AT1", "Bearer AT2"]);
    expect((out as Record<string, unknown>).id).toBe("m");
  });
});

// readAnthropicSSERaw (issue #217, Phase 2): the BYTE-FAITHFUL passthrough reader.
// It yields the upstream Anthropic SSE body's decoded text VERBATIM — same reader
// pattern (getReader + TextDecoder + readChunkWithIdle idle guard + StreamStalledError
// → UpstreamError("timeout")) as translateAnthropicSSE, but with NO frame splitting and
// NO translation. The data JSON payload reaches the client untouched; this ELIMINATES
// the convertOpenAIStreamToAnthropic state machine (the #221/#222 bug source) instead
// of replacing it.
describe("readAnthropicSSERaw", () => {
  it("yields the upstream SSE chunks VERBATIM (no openai chunk shape, no translation)", async () => {
    // Two distinct upstream writes; each must surface unchanged (raw passthrough, not
    // re-framed per-event, not converted to chat.completion.chunk).
    const enc = new TextEncoder();
    const writes = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m","usage":{"input_tokens":10}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const w of writes) controller.enqueue(enc.encode(w));
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const chunks: string[] = [];
    for await (const c of readAnthropicSSERaw(res)) chunks.push(c);
    // Each decoded chunk equals the upstream write byte-for-byte (no per-event split).
    expect(chunks).toEqual(writes);
    const joined = chunks.join("");
    // Native Anthropic event names survive; nothing got converted to OpenAI shape.
    expect(joined).toContain("message_start");
    expect(joined).toContain("content_block_delta");
    expect(joined).toContain("message_stop");
    expect(joined).not.toContain("chat.completion.chunk");
    expect(joined).not.toContain("[DONE]");
  });

  it("returns immediately on an empty body", async () => {
    const res = new Response(null, { status: 200 });
    const chunks: string[] = [];
    for await (const c of readAnthropicSSERaw(res)) chunks.push(c);
    expect(chunks).toEqual([]);
  });

  it("re-throws a non-stall reader error unchanged (not wrapped as a timeout)", async () => {
    // A stream that errors mid-read rejects reader.read() with a NON-StreamStalledError,
    // exercising the `throw err` re-throw arm (the error is propagated verbatim).
    const boom = new Error("stream broke");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(boom);
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(async () => {
      for await (const _ of readAnthropicSSERaw(res)) {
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
              'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
            ),
          );
        },
        cancel() {
          cancelled = true;
        },
      });
      const res = new Response(stream, { status: 200 });
      const run = (async () => {
        for await (const _ of readAnthropicSSERaw(res, 500)) {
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

// nativePassthroughStream (issue #217, Phase 2): the streaming sibling of
// nativePassthrough. The native body (from a STREAMING client) ALREADY carries
// stream:true, so it is forwarded VERBATIM (no stream:true injection, no
// openaiToAnthropicRequest). The upstream SSE is byte-relayed via readAnthropicSSERaw.
describe("createAnthropicClient — nativePassthroughStream", () => {
  // A verbatim native Anthropic STREAMING body: it carries its own stream:true and
  // system[0] billing block — passthrough must NOT re-derive or inject anything.
  function nativeStreamBody(): Record<string, unknown> {
    return {
      model: "claude-opus-4-6",
      stream: true,
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.173.d11; cch=abcde;" },
        { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      max_tokens: 1024,
      context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
      speed: "fast",
    };
  }

  function sseStreamResponse(writes: string[]): Response {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const w of writes) controller.enqueue(enc.encode(w));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }

  function sseEvent(type: string, event: Record<string, unknown>): string {
    return `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
  }

  function parsedSSEEvents(raw: string): Array<Record<string, unknown>> {
    return raw
      .split("\n\n")
      .map((frame) =>
        frame
          .split("\n")
          .find((line) => line.startsWith("data: "))
          ?.slice(6),
      )
      .filter((data): data is string => data !== undefined)
      .map((data) => JSON.parse(data) as Record<string, unknown>);
  }

  function mixedEndingSseEvent(type: string, event: Record<string, unknown>): string {
    // Legal mixed SSE line endings: CRLF closes `event`, LF closes `data`, then
    // CRLF is the blank-line terminator. The parser must treat all combinations.
    return `event: ${type}\r\ndata: ${JSON.stringify(event)}\n\r\n`;
  }

  it("does not buffer ordinary less-than text as an XML candidate", async () => {
    vi.useFakeTimers();
    try {
      const ordinary = sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "if (a < b) return a" },
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ordinary));
          // Deliberately keep the transport open: a false candidate would wait for
          // the idle timeout instead of releasing this complete ordinary frame.
        },
      });
      const client = createAnthropicClient({
        config: {
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-static",
          timeoutMs: 500,
        },
        fetch: (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch,
      });
      const iterable = client.nativePassthroughStream?.(
        {
          ...nativeStreamBody(),
          tools: [{ name: "Bash", input_schema: { type: "object" } }],
        },
        { toolCallXmlRecovery: true },
      );
      if (iterable === undefined) throw new Error("native passthrough stream unavailable");
      const iterator = iterable[Symbol.asyncIterator]();
      const first = iterator.next();

      await vi.advanceTimersByTimeAsync(500);
      expect(await first).toEqual({ done: false, value: ordinary });
      await iterator.return?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers XML split across text deltas and network chunks after the late tool_use stop reason", async () => {
    const wire = [
      sseEvent("message_start", {
        type: "message_start",
        message: {
          id: "msg_xml_stream",
          type: "message",
          role: "assistant",
          model: "claude-opus-4-8",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      }),
      sseEvent("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "before <in" },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: 'voke name="Bash"><parameter name="command">git status</parameter></invoke> after',
        },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
      sseEvent("content_block_start", {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "" },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "later block" },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 1 }),
      sseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 20 },
      }),
      sseEvent("message_stop", { type: "message_stop" }),
    ].join("");
    // Split in the middle of both the SSE JSON and the literal XML start token.
    const cut1 = wire.indexOf("<in") + 2;
    const cut2 = wire.indexOf("voke name") + 4;
    const writes = [wire.slice(0, cut1), wire.slice(cut1, cut2), wire.slice(cut2)];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    const raw = chunks.join("");
    expect(raw).not.toContain("<invoke");
    const events = parsedSSEEvents(raw);
    const starts = events.filter((event) => event.type === "content_block_start");
    expect(starts).toEqual([
      expect.objectContaining({ index: 0, content_block: { type: "text", text: "" } }),
      expect.objectContaining({
        index: 1,
        content_block: expect.objectContaining({
          type: "tool_use",
          id: "toolu_synthetic_1",
          name: "Bash",
          input: {},
        }),
      }),
      expect.objectContaining({ index: 2, content_block: { type: "text", text: "" } }),
      expect.objectContaining({ index: 3, content_block: { type: "text", text: "" } }),
    ]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "before " },
        }),
        expect.objectContaining({
          type: "content_block_delta",
          index: 1,
          delta: { type: "input_json_delta", partial_json: '{"command":"git status"}' },
        }),
        expect.objectContaining({
          type: "content_block_delta",
          index: 2,
          delta: { type: "text_delta", text: " after" },
        }),
        expect.objectContaining({
          type: "content_block_delta",
          index: 3,
          delta: { type: "text_delta", text: "later block" },
        }),
      ]),
    );
    const stopIndexes = events
      .filter((event) => event.type === "content_block_stop")
      .map((event) => event.index);
    expect(stopIndexes).toEqual([0, 1, 2, 3]);
    expect(events.at(-2)).toMatchObject({
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
    });
    expect(events.at(-1)).toEqual({ type: "message_stop" });
  });

  it("recovers a terminal XML invoke and upgrades an end_turn native SSE terminal", async () => {
    const writes = [
      sseEvent("message_start", {
        type: "message_start",
        message: {
          id: "msg_xml_end_turn",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
      sseEvent("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: '<invoke name="Bash"><parameter name="command">git status</parameter></invoke>',
        },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
      sseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      }),
      sseEvent("message_stop", { type: "message_stop" }),
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      { ...nativeStreamBody(), tools: [{ name: "Bash", input_schema: { type: "object" } }] },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    const events = parsedSSEEvents(chunks.join(""));
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "content_block_start",
        content_block: expect.objectContaining({ type: "tool_use", name: "Bash" }),
      }),
    );
    expect(events.at(-2)).toMatchObject({
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
    });
  });

  it("does not recover XML when the native stream already emitted structured tool_use", async () => {
    const writes = [
      sseEvent("message_start", {
        type: "message_start",
        message: { id: "m", stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
      }),
      sseEvent("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_real", name: "Read", input: {} },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"file_path":"/tmp/a"}' },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
      sseEvent("content_block_start", {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "" },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 1,
        delta: {
          type: "text_delta",
          text: '<invoke name="Bash"><parameter name="command">rm /tmp/a</parameter></invoke>',
        },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 1 }),
      sseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 2 },
      }),
      sseEvent("message_stop", { type: "message_stop" }),
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [
          { name: "Read", input_schema: { type: "object" } },
          { name: "Bash", input_schema: { type: "object" } },
        ],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(writes);
  });

  it("does not recover XML when message_start already carries structured tool_use content", async () => {
    const writes = [
      sseEvent("message_start", {
        type: "message_start",
        message: {
          id: "m",
          content: [{ type: "tool_use", id: "toolu_real", name: "Read", input: {} }],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 1,
        delta: {
          type: "text_delta",
          text: '<invoke name="Bash"><parameter name="command">rm /tmp/a</parameter></invoke>',
        },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 1 }),
      sseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 2 },
      }),
      sseEvent("message_stop", { type: "message_stop" }),
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [
          { name: "Read", input_schema: { type: "object" } },
          { name: "Bash", input_schema: { type: "object" } },
        ],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(writes);
  });

  it.each([
    {
      label: "message_stop is missing",
      expectedChunks: 3,
      terminal: [
        sseEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "tool_use", stop_sequence: null },
          usage: { output_tokens: 2 },
        }),
      ],
    },
    {
      label: "the authorizing delta arrives after message_stop",
      expectedChunks: 3,
      terminal: [
        sseEvent("message_stop", { type: "message_stop" }),
        sseEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "tool_use", stop_sequence: null },
          usage: { output_tokens: 2 },
        }),
      ],
    },
  ])("keeps XML raw when $label", async ({ terminal, expectedChunks }) => {
    const writes = [
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: '<invoke name="Bash"><parameter name="command">pwd</parameter></invoke>',
        },
      }),
      sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
      ...terminal,
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(writes.slice(0, expectedChunks));
  });

  it("recovers a valid XML tool call across mixed SSE line endings", async () => {
    const writes = [
      mixedEndingSseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: '<invoke name="Bash"><parameter name="command">pwd</parameter></invoke>',
        },
      }),
      mixedEndingSseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
      mixedEndingSseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 2 },
      }),
      mixedEndingSseEvent("message_stop", { type: "message_stop" }),
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).not.toContain("<invoke");
    expect(chunks.join("")).toContain('"type":"tool_use"');
  });

  it("finalizes recovery at message_stop without waiting for transport EOF", async () => {
    vi.useFakeTimers();
    try {
      const events = [
        sseEvent("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: '<invoke name="Bash"><parameter name="command">pwd</parameter></invoke>',
          },
        }),
        sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }),
        sseEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "tool_use", stop_sequence: null },
          usage: { output_tokens: 2 },
        }),
        sseEvent("message_stop", { type: "message_stop" }),
      ];
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of events) controller.enqueue(new TextEncoder().encode(event));
          // Deliberately hold the body open after the protocol terminal event.
        },
      });
      const client = createAnthropicClient({
        config: {
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-static",
          timeoutMs: 500,
        },
        fetch: (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch,
      });
      const chunks: string[] = [];
      const run = (async () => {
        for await (const chunk of client.nativePassthroughStream?.(
          {
            ...nativeStreamBody(),
            tools: [{ name: "Bash", input_schema: { type: "object" } }],
          },
          { toolCallXmlRecovery: true },
        ) ?? []) {
          chunks.push(chunk);
        }
      })();

      await vi.advanceTimersByTimeAsync(500);
      await run;
      expect(chunks.join("")).not.toContain("<invoke");
      expect(chunks.join("")).toContain('"type":"tool_use"');
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes candidate chunks unchanged and permanently bypasses after the 1 MiB UTF-8 cap", async () => {
    const candidate = sseEvent("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: '<invoke name="Bash">' },
    });
    // Non-ASCII text proves the guard counts UTF-8 bytes, not UTF-16 code units.
    const overflow = "界".repeat(350_000);
    expect(Buffer.byteLength(candidate + overflow, "utf8")).toBeGreaterThan(1024 * 1024);
    const terminal =
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "text_delta",
          text: '<parameter name="command">echo safe</parameter></invoke>',
        },
      }) +
      sseEvent("content_block_stop", { type: "content_block_stop", index: 0 }) +
      sseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 2 },
      });
    const writes = [candidate, overflow, terminal];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(writes);
  });

  it("still finalizes at message_stop after the 1 MiB recovery bypass", async () => {
    vi.useFakeTimers();
    try {
      const candidate = sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: '<invoke name="Bash">' },
      });
      const overflow = "界".repeat(350_000);
      expect(Buffer.byteLength(candidate + overflow, "utf8")).toBeGreaterThan(1024 * 1024);
      const messageStop = sseEvent("message_stop", { type: "message_stop" });
      const splitAt = Math.floor(messageStop.length / 2);
      const writes = [
        candidate,
        overflow,
        messageStop.slice(0, splitAt),
        messageStop.slice(splitAt),
      ];
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const write of writes) controller.enqueue(new TextEncoder().encode(write));
          // Deliberately keep the HTTP body open after the protocol terminal event.
        },
      });
      const client = createAnthropicClient({
        config: {
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-static",
          timeoutMs: 500,
        },
        fetch: (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch,
      });
      const chunks: string[] = [];
      const run = (async () => {
        for await (const chunk of client.nativePassthroughStream?.(
          {
            ...nativeStreamBody(),
            tools: [{ name: "Bash", input_schema: { type: "object" } }],
          },
          { toolCallXmlRecovery: true },
        ) ?? []) {
          chunks.push(chunk);
        }
      })();

      await vi.advanceTimersByTimeAsync(500);
      await run;
      expect(chunks).toEqual(writes);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes pending candidate chunks before rethrowing a source error", async () => {
    const candidate = sseEvent("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: '<invoke name="Bash">' },
    });
    const boom = new Error("native stream broke");
    let reads = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) {
          controller.enqueue(new TextEncoder().encode(candidate));
        } else {
          controller.error(boom);
        }
      },
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch,
    });
    const iterable = client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    );
    if (iterable === undefined) throw new Error("native passthrough stream unavailable");
    const iterator = iterable[Symbol.asyncIterator]();

    expect(await iterator.next()).toEqual({ done: false, value: candidate });
    await expect(iterator.next()).rejects.toBe(boom);
  });

  it("keeps every raw SSE network chunk unchanged when enabled but no XML is present", async () => {
    const writes = [
      sseEvent("message_start", {
        type: "message_start",
        message: { id: "m", stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
      }),
      sseEvent("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "ordinary text" },
      }) +
        sseEvent("message_delta", {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 2 },
        }),
      sseEvent("message_stop", { type: "message_stop" }),
    ];
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: (async () => sseStreamResponse(writes)) as unknown as typeof fetch,
    });

    const chunks: string[] = [];
    for await (const chunk of client.nativePassthroughStream?.(
      {
        ...nativeStreamBody(),
        tools: [{ name: "Bash", input_schema: { type: "object" } }],
      },
      { toolCallXmlRecovery: true },
    ) ?? []) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual(writes);
  });

  it("forwards the native body VERBATIM and yields upstream SSE chunks unchanged", async () => {
    const body = nativeStreamBody();
    let sentBody: unknown;
    const writes = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"yo"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return sseStreamResponse(writes);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://relay.example/anthropic", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.nativePassthroughStream?.(body) ?? []) chunks.push(c);
    // Body sent byte-for-byte equal to the input — stream:true was already present, NOT
    // injected; no openaiToAnthropicRequest spoof mangling.
    expect(sentBody).toEqual(body);
    // Each upstream chunk relayed verbatim (no translation, no [DONE]).
    expect(chunks).toEqual(writes);
    expect(chunks.join("")).not.toContain("chat.completion.chunk");
  });

  it("does NOT inject stream:true when the native body omits it (forwards verbatim)", async () => {
    // A native body WITHOUT stream:true is forwarded exactly as given — the method must
    // not mutate it (the streaming face is the caller's contract, not the client's).
    const body = nativeStreamBody();
    delete body.stream;
    let sentBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return sseStreamResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://relay.example/anthropic", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.(body) ?? []) {
      // drain
    }
    expect(sentBody).toEqual(body);
    expect(Object.hasOwn(sentBody ?? {}, "stream")).toBe(false);
  });

  it("derives version/beta/auth headers from the native body and hits /v1/messages", async () => {
    let seen: Headers | null = null;
    let seenUrl = "";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      seenUrl = url;
      return sseStreamResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer ATX" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    for await (const _ of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      // drain
    }
    const h = seen as unknown as Headers;
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(h.get("anthropic-version")).toBe("2023-06-01");
    expect(h.get("Authorization")).toBe("Bearer ATX");
    const beta = h.get("anthropic-beta") ?? "";
    expect(beta).toContain("oauth-2025-04-20");
    expect(beta).toContain("context-management-2025-06-27");
    expect(beta).toContain("fast-mode-2026-02-01");
    expect(h.get("user-agent")).toBe("claude-cli/2.1.173 (external, cli)");
  });

  it("forces accept-encoding: identity only for dynamic-auth native streams", async () => {
    let seen: Headers | null = null;
    const carrier = {
      protocol: "anthropic_messages" as const,
      body: nativeStreamBody(),
      raw_body: JSON.stringify(nativeStreamBody(), null, 2),
      headers: {
        "accept-encoding": "br, gzip",
        "content-type": "application/json",
      },
      mutations: {},
    };
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen = new Headers(init?.headers);
      return sseStreamResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", getAuthHeader: async () => "Bearer ATX" },
      fetch: fetchMock as unknown as typeof fetch,
    });

    for await (const _ of client.nativePassthroughStream?.(carrier) ?? []) {
      // drain
    }

    expect((seen as unknown as Headers).get("accept-encoding")).toBe("identity");
    expect(carrier.mutations).toMatchObject({ accept_encoding_forced_identity: true });
  });

  it("throws UpstreamError with the real upstreamStatus + scrubbed body before the first chunk on a non-2xx", async () => {
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => "Bearer SECRET-TOKEN",
        currentSecrets: () => ["SECRET-TOKEN"],
      },
      fetch: (async () =>
        jsonResponse(
          { error: { type: "rate_limit", token: "SECRET-TOKEN" } },
          429,
        )) as unknown as typeof fetch,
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
    expect(JSON.stringify(err.providerRaw)).not.toContain("SECRET-TOKEN");
    expect(JSON.stringify(err.providerRaw)).toContain("[redacted]");
  });

  it("triggers onUnauthorized and replays once on a 401 before yielding", async () => {
    let calls = 0;
    let token = "AT1";
    const seenAuth: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      seenAuth.push(new Headers(init?.headers).get("Authorization") ?? "");
      if (calls === 1) return jsonResponse({ error: "expired" }, 401);
      return sseStreamResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    });
    const client = createAnthropicClient({
      config: {
        baseUrl: "https://api.anthropic.com",
        getAuthHeader: async () => `Bearer ${token}`,
        onUnauthorized: () => {
          token = "AT2";
        },
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const chunks: string[] = [];
    for await (const c of client.nativePassthroughStream?.(nativeStreamBody()) ?? []) {
      chunks.push(c);
    }
    expect(calls).toBe(2);
    expect(seenAuth).toEqual(["Bearer AT1", "Bearer AT2"]);
    expect(chunks.join("")).toContain("message_start");
  });
});

// Issue #303 — Anthropic outbound tool names must be spec-normalized on ALL translate
// paths (not just strict fingerprint mode), with a reversible map so responses restore
// the client's original names. Native passthrough stays verbatim.
const TOOL_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;

type NarrowedToolResponse = {
  choices: Array<{ message: { tool_calls?: Array<{ function: { name: string } }> } }>;
};

describe("issue #303: outbound tool-name normalization (translate path)", () => {
  function fnTool(name: string) {
    return { type: "function", function: { name, parameters: { type: "object" } } };
  }

  // Fetch mock that captures the wire body and replies with a tool_use echoing the
  // wire name of tools[idx], so the response path must reverse-map it to the original.
  function echoToolUseFetch(sink: { body?: string }, idx = 0) {
    return vi.fn(async (_url: string, init?: RequestInit) => {
      const wire = String(init?.body);
      sink.body = wire;
      const tools = (JSON.parse(wire).tools ?? []) as Array<{ name: string }>;
      return jsonResponse({
        id: "msg",
        type: "message",
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: tools[idx]?.name ?? "tool", input: {} }],
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
  }

  function staticClient(fetchMock: unknown) {
    return createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as typeof fetch,
    });
  }

  it("normalizes illegal-char / space-collision / over-length names and restores the original", async () => {
    const sink: { body?: string } = {};
    const client = staticClient(echoToolUseFetch(sink, 0));
    const res = (await client.chatCompletion({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [
        fnTool("search-web"), // illegal char (dash)
        fnTool("search web"), // space + collides with search-web after sanitize
        fnTool("x".repeat(65)), // over-length
      ],
    })) as NarrowedToolResponse;

    const wire = JSON.parse(sink.body ?? "{}") as { tools: Array<{ name: string }> };
    const names = wire.tools.map((t) => t.name);
    // Every wire name conforms to the Anthropic spec…
    for (const n of names) expect(n).toMatch(TOOL_NAME_RE);
    // …over-length → 64, and the collision is deterministically split.
    expect(names[0]).toBe("search_web");
    expect(names[1]).toMatch(/^search_web_[a-z0-9]{8}$/);
    expect(names[1]).not.toBe(names[0]);
    expect(names[2]).toHaveLength(64);
    // …and the response restores the client's ORIGINAL name (reverse map).
    expect(res.choices[0]?.message?.tool_calls?.[0]?.function.name).toBe("search-web");
  });

  it("drops an empty-named tool (cannot be called; never reaches the wire malformed)", async () => {
    const sink: { body?: string } = {};
    const client = staticClient(echoToolUseFetch(sink, 0));
    await client.chatCompletion({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [fnTool("")],
    });
    const wire = JSON.parse(sink.body ?? "{}") as { tools?: unknown };
    expect(wire.tools).toBeUndefined();
  });

  it("normalizes tool_choice consistently with the tools array", async () => {
    const sink: { body?: string } = {};
    const client = staticClient(echoToolUseFetch(sink, 0));
    await client.chatCompletion({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [fnTool("db.query")],
      tool_choice: { type: "function", function: { name: "db.query" } },
    });

    const wire = JSON.parse(sink.body ?? "{}") as {
      tools: Array<{ name: string }>;
      tool_choice: { type: string; name: string };
    };
    expect(wire.tools[0]?.name).toBe("db_query");
    expect(wire.tool_choice).toMatchObject({ type: "tool", name: "db_query" });
  });

  it("restores the original tool name on the STREAMING path", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const tools = (JSON.parse(String(init?.body)).tools ?? []) as Array<{ name: string }>;
      const wireName = tools[0]?.name ?? "tool";
      return sseResponse([
        { type: "message_start", message: { id: "m" } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "t1", name: wireName, input: {} },
        },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" } },
        { type: "message_stop" },
      ]);
    });
    const client = staticClient(fetchMock);
    const chunks: string[] = [];
    for await (const c of client.chatCompletionStream({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [fnTool("search-web")],
    })) {
      chunks.push(c);
    }
    const joined = chunks.join("");
    expect(joined).toContain('"name":"search-web"'); // restored, not "search_web"
    expect(joined).not.toContain("search_web");
  });

  it("composes with strict cloaking: invalid name → spec-valid wire, original restored", async () => {
    const sink: { body?: string } = {};
    const fetchMock = echoToolUseFetch(sink, 0);
    // A non-official base URL puts fingerprint mode into strict (auto), so the strict
    // cloak pipeline ALSO runs — the spec gate must compose with it, not fight it.
    const client = createAnthropicClient({
      config: { baseUrl: "https://relay.example.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const res = (await client.chatCompletion({
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [fnTool("db.query")],
    })) as NarrowedToolResponse;

    const wire = JSON.parse(sink.body ?? "{}") as { tools: Array<{ name: string }> };
    expect(wire.tools[0]?.name).toMatch(TOOL_NAME_RE); // spec-valid on the wire
    // Round-trips back to the client's original through the composed reverse map.
    expect(res.choices[0]?.message?.tool_calls?.[0]?.function.name).toBe("db.query");
  });
});

describe("issue #303: native passthrough forwards tool names verbatim (by design)", () => {
  it("does NOT normalize tool names on the native passthrough path", async () => {
    let wireBody = "";
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      wireBody = String(init?.body);
      return jsonResponse({
        id: "msg",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    });
    const client = createAnthropicClient({
      config: { baseUrl: "https://api.anthropic.com", apiKey: "sk-static" },
      fetch: fetchMock as unknown as typeof fetch,
    });
    // Client sent an Anthropic-native body; it owns tool-name compliance, and the
    // streaming relay is byte-faithful — so Helm forwards the name unchanged.
    const nativeBody: Record<string, unknown> = {
      model: "claude-x",
      max_tokens: 64,
      messages: [{ role: "user", content: "go" }],
      tools: [{ name: "db.query", input_schema: { type: "object" } }],
    };
    await client.nativePassthrough?.(nativeBody);

    const wire = JSON.parse(wireBody) as { tools: Array<{ name: string }> };
    expect(wire.tools[0]?.name).toBe("db.query"); // verbatim, NOT "db_query"
  });
});

// ── coverage completions ──────────────────────────────────────────────────────

describe("anthropicToOpenAIResponse — tool_use block with non-string name (line 1378)", () => {
  it("passes the name through unchanged when block.name is not a string", () => {
    // Line 1378: the ternary else-branch fires when `typeof block.name !== "string"`.
    const out = anthropicToOpenAIResponse(
      {
        content: [{ type: "tool_use", id: "t1", name: 42, input: {} }],
        stop_reason: "tool_use",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      "claude-x",
    );
    const choices = out.choices as Array<{
      message?: { tool_calls?: Array<{ function?: { name?: unknown } }> };
    }>;
    expect(choices[0]?.message?.tool_calls?.[0]?.function?.name).toBe(42);
  });
});

describe("translateAnthropicSSE — content_block_start tool_use with non-string name (line 1890)", () => {
  it("passes non-string block.name through unchanged in the streaming path", async () => {
    // Line 1890: the ternary else-branch in the streaming content_block_start handler.
    const res = sseResponse([
      { type: "message_start", message: { id: "m", usage: { input_tokens: 1 } } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "tu1", name: 99 },
      },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    const chunks: string[] = [];
    for await (const c of translateForTest(res)) chunks.push(c);
    // The name field should be emitted as 99 (number), not coerced
    const joined = chunks.join("");
    expect(joined).toContain('"name":99');
  });
});
