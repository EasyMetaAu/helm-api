import { dreaminaImageRequest, dreaminaVideoRequest } from "@helm/core";
import {
  ArkImageGenerationRequestSchema,
  ArkImageGenerationResponseSchema,
  ArkPublicTaskResultSchema,
  ArkThreeDGenerationRequestSchema,
  ArkVideoGenerationRequestSchema,
  BailianImageRequestSchema,
  BailianTranscriptionRequestSchema,
  BailianVideoRequestSchema,
  DecisionsEnvelopeSchema,
  DecisionsGatewayRequestSchema,
  GrokImagineImageGenerationRequestSchema,
  ImageEditRequestSchema,
  ImageGenerationRequestSchema,
  ImageGenerationResponseSchema,
  InteractionsRequestSchema,
  InteractionsResponseSchema,
  MediaSpeechRequestSchema,
  MiniMaxVideoRequestSchema,
  ModelObjectSchema,
  ModelsListSchema,
  OpenAIChatRequestSchema,
  RealtimeSessionSchema,
  TraceIdQuerySchema,
  TraceUsageQuerySchema,
  TraceUsageResponseSchema,
  TtsSpeechRequestSchema,
  VideoExtensionRequestSchema,
  VideoGenerationRequestSchema,
  VideoGenerationResponseSchema,
  VideoRetrieveResponseSchema,
} from "@helm/shared";
import { swaggerUI } from "@hono/swagger-ui";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import type { BuildInfo } from "../build-info.js";
import { dreaminaCanvasRequest } from "../dreamina-canvas.js";
import { dreaminaSelection } from "../dreamina-media.js";

// OpenAPI 3.1 spec + Swagger UI for the public API surface. The spec is BUILT
// FROM the Zod schemas (z.toJSONSchema) so request/response shapes stay a single
// source of truth (CLAUDE.md): the docs cannot drift from what the router
// actually validates. 3.1 is chosen deliberately — it is a superset of JSON
// Schema draft-2020-12, exactly what z.toJSONSchema emits, so generated component
// schemas drop in without translation. Paths are hand-described (the existing
// routes are plain Hono handlers, not OpenAPIHono) and cover the PRIMARY surface
// — the four client protocols (OpenAI chat, Anthropic messages, OpenAI Responses,
// Gemini generateContent) plus the two image-generation endpoints; admin endpoints
// are intentionally omitted (internal). Request/response bodies reuse the Zod
// schemas wherever one exists (chat, images, interactions); the loose-passthrough
// surfaces (Anthropic, Responses, Gemini) carry a runnable `example` instead of a
// fabricated full schema, since the route forwards those bodies provider-native.
// The doc endpoints (/openapi.json, /docs) are PUBLIC — they expose only the
// schema, never data.

type JsonSchema = Record<string, unknown>;

// Convert a Zod schema to a JSON-Schema component. z.toJSONSchema emits a top-level
// `$schema` (meta) we strip — OpenAPI components must not carry it.
// Public model names resolve through configuration before strict wire-model validation.
function arkRequestComponent(schema: z.ZodType, examples: string[]): JsonSchema {
  const result = component(schema);
  const properties = result.properties as Record<string, unknown>;
  result.properties = {
    ...properties,
    model: {
      type: "string",
      minLength: 1,
      examples,
      description:
        "Configured media lane, or exact configured alias/wire ID with allow_custom_model.",
    },
  };
  return result;
}

function component(schema: z.ZodType, io: "input" | "output" = "output"): JsonSchema {
  const js = z.toJSONSchema(schema, { target: "draft-2020-12", io }) as JsonSchema;
  delete js.$schema;
  return js;
}

// The OpenAI error envelope (`{ error: { message, type, code, trace_id } }`) — the
// wire shape every gateway error is rendered into (middleware/error-handler). Hand-
// authored: it is a protocol-layer shape, not a Zod-validated input.
const ERROR_ENVELOPE: JsonSchema = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: {
        message: { type: "string" },
        type: { type: "string" },
        code: { type: "string" },
        trace_id: { type: "string" },
      },
      required: ["message", "type", "code", "trace_id"],
    },
  },
  required: ["error"],
};

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
});

export function buildOpenApiDocument(buildInfo?: BuildInfo): JsonSchema {
  const dreaminaKey = {
    name: "Idempotency-Key",
    in: "header",
    description:
      "即梦写入或生成时必填。每次新操作使用独立的小写 UUID v4，发送前保存。只读查询无需此头。",
    schema: component(z.uuidv4().lowercase()),
  };
  const dreaminaMedia =
    "仅绑定账号时，普通 Key 省略 `project_id`，Helm 自动为每把 Key 建立并复用独立画布。仅不受限的 root Key 可指定已有画布。传入" +
    "从 `model ls` 选取的 `dreamina_model` 和本次允许使用的最高积分 `credit_ceiling`。" +
    "须提供 `Idempotency-Key`。0 仍可能写入节点或执行免费任务。旧固定绑定省略画布和型号。";
  const dreaminaAuth = {
    tags: ["Dreamina"],
    security: [{ bearerAuth: [] }],
  };
  const traceUsageOperation = {
    tags: ["Usage"],
    security: [{ bearerAuth: [] }],
    description:
      "Committed telemetry for this bearer only. The time window [since, until) defaults to the last 90 days and may span at most 90 days. Missing traces return zero requests. Results follow first occurrence in the input.",
    responses: {
      "200": {
        description: "Usage by trace",
        content: { "application/json": { schema: component(TraceUsageResponseSchema) } },
      },
      "400": { description: "Invalid trace IDs, batch size or time window" },
      "401": errorResponse("Missing or invalid API key"),
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Helm API",
      version: buildInfo?.version ?? "unknown",
      description:
        "Open-source, self-hosted LLM router gateway. Send OpenAI, Anthropic, or " +
        "Gemini-shaped requests; Helm classifies and routes them across providers. " +
        "Authenticate protected endpoints with `Authorization: Bearer <api-key>`.",
    },
    servers: [{ url: "/", description: "This gateway" }],
    externalDocs: {
      description: "Helm documentation (routing, lanes, protocol translation, image generation)",
      url: "https://github.com/EasyMetaAu/helm-api#readme",
    },
    tags: [
      { name: "Meta", description: "Landing page, readiness, and build info — no auth." },
      { name: "Models", description: "What the key can route to: lanes, `auto`, and aliases." },
      {
        name: "Dreamina",
        externalDocs: {
          description: "即梦 API 接入指南",
          url: "https://github.com/EasyMetaAu/helm-api/blob/main/docs/integrations/dreamina.zh-CN.md",
        },
        description:
          "绑定个人账号后，普通 Key 可按通道和额度查询型号、生成图片与视频。省略 project_id 时按 Key 隔离画布，账号积分共享。" +
          "跨画布命令仅限可信后端使用不受限的 Helm root key，" +
          "后端须校验项目访问权限，勿将密钥交给浏览器。",
      },
      {
        name: "Usage",
        description: "Read-only telemetry aggregates scoped to the authenticated API key.",
      },
      {
        name: "Inference",
        description:
          'The four client protocols plus image generation. Send `model: "auto"` to let ' +
          "Helm classify and route, a lane name to pin a lane, or an exact image model id " +
          "on the image endpoints. Streaming replies are `text/event-stream` (SSE).",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Helm API key — `Authorization: Bearer <api-key>`.",
        },
        googleApiKey: {
          type: "apiKey",
          in: "header",
          name: "x-goog-api-key",
          description:
            "Helm API key in the Gemini SDK's native header (the Gemini endpoints also " +
            "accept `Authorization: Bearer`).",
        },
      },
      schemas: {
        DreaminaCanvasRequest: component(dreaminaCanvasRequest, "input"),
        DreaminaImageGenerationRequest: component(
          dreaminaImageRequest.extend({
            ...dreaminaSelection.shape,
            model: z.literal("dreamina-image"),
          }),
        ),
        DreaminaVideoGenerationRequest: component(
          dreaminaVideoRequest.extend({
            ...dreaminaSelection.shape,
            model: z.literal("dreamina-video"),
          }),
        ),
        BailianImageRequest: arkRequestComponent(BailianImageRequestSchema, ["qwen-image"]),
        BailianVideoRequest: arkRequestComponent(BailianVideoRequestSchema, ["wan-video"]),
        MiniMaxVideoRequest: arkRequestComponent(MiniMaxVideoRequestSchema, ["minimax-video"]),
        BailianTranscriptionRequest: component(BailianTranscriptionRequestSchema),
        MediaSpeechRequest: component(MediaSpeechRequestSchema),
        ArkImageGenerationRequest: arkRequestComponent(ArkImageGenerationRequestSchema, [
          "seedream-flash",
          "seedream-pro",
        ]),
        ArkImageGenerationResponse: component(ArkImageGenerationResponseSchema),
        ArkVideoGenerationRequest: arkRequestComponent(ArkVideoGenerationRequestSchema, [
          "seedance-video",
          "seedance-video-flash",
        ]),
        ArkThreeDGenerationRequest: arkRequestComponent(ArkThreeDGenerationRequestSchema, [
          "seed3d",
        ]),
        ArkTaskResult: component(ArkPublicTaskResultSchema),
        ModelsList: component(ModelsListSchema),
        ModelObject: component(ModelObjectSchema),
        ChatCompletionRequest: component(OpenAIChatRequestSchema),
        ImageEditRequest: component(ImageEditRequestSchema),
        GrokImagineImageGenerationRequest: component(GrokImagineImageGenerationRequestSchema),
        ImageGenerationRequest: component(ImageGenerationRequestSchema),
        ImageGenerationResponse: component(ImageGenerationResponseSchema),
        InteractionsRequest: component(InteractionsRequestSchema),
        InteractionsResponse: component(InteractionsResponseSchema),
        RealtimeSession: component(RealtimeSessionSchema),
        VideoExtensionRequest: component(VideoExtensionRequestSchema),
        VideoGenerationRequest: component(VideoGenerationRequestSchema),
        VideoGenerationResponse: component(VideoGenerationResponseSchema),
        VideoRetrieveResponse: component(VideoRetrieveResponseSchema),
        TtsSpeechRequest: component(TtsSpeechRequestSchema),
        DecisionsRequest: component(DecisionsGatewayRequestSchema),
        DecisionsResponse: component(DecisionsEnvelopeSchema),
        UsageStats: {
          type: "object",
          properties: {
            object: { const: "usage_stats" },
            api_key_id: { type: "string" },
            range: {
              type: "object",
              properties: {
                start_ms: { type: "integer", minimum: 0 },
                end_ms: { type: "integer", minimum: 0 },
                bucket: { enum: ["hour", "day"] },
                tz_offset_minutes: { type: "integer", minimum: -720, maximum: 840 },
              },
              required: ["start_ms", "end_ms", "bucket", "tz_offset_minutes"],
            },
            totals: {
              type: "object",
              properties: {
                requests: { type: "integer", minimum: 0 },
                ok_count: { type: "integer", minimum: 0 },
                error_count: { type: "integer", minimum: 0 },
                prompt_tokens: { type: "integer", minimum: 0 },
                completion_tokens: { type: "integer", minimum: 0 },
                total_tokens: { type: "integer", minimum: 0 },
                cached_tokens: { type: "integer", minimum: 0 },
                cache_creation_tokens: { type: "integer", minimum: 0 },
                cost_usd: { type: "number", minimum: 0 },
              },
              required: [
                "requests",
                "ok_count",
                "error_count",
                "prompt_tokens",
                "completion_tokens",
                "total_tokens",
                "cached_tokens",
                "cache_creation_tokens",
                "cost_usd",
              ],
            },
          },
          required: ["object", "api_key_id", "range", "totals"],
        },
        ErrorEnvelope: ERROR_ENVELOPE,
      },
    },
    paths: {
      "/": {
        get: {
          tags: ["Meta"],
          summary: "Landing page",
          description: "Public status dashboard (HTML).",
          security: [],
          responses: { "200": { description: "HTML status dashboard" } },
        },
      },
      "/healthz": {
        get: {
          tags: ["Meta"],
          summary: "Readiness probe",
          security: [],
          responses: {
            "200": { description: "Ready" },
            "503": { description: "Not ready / degraded" },
          },
        },
      },
      "/version": {
        get: {
          tags: ["Meta"],
          summary: "Build info",
          security: [],
          responses: { "200": { description: "version / gitSha / builtAt" } },
        },
      },
      "/v1/models": {
        get: {
          tags: ["Models"],
          summary: "List available models",
          description:
            "Key-aware listing. Every key sees the lanes (economy, balanced, …) plus " +
            "`auto`. Keys with `allow_custom_model` also see concrete provider aliases " +
            "with capabilities and pricing.",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "Model list",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/ModelsList" } },
              },
            },
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/models/{id}": {
        get: {
          tags: ["Models"],
          summary: "Retrieve a model",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
              description: "A lane name, `auto`, or (for allow_custom_model keys) a model alias.",
            },
          ],
          responses: {
            "200": {
              description: "Model object",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/ModelObject" } },
              },
            },
            "400": errorResponse("Unknown model / not available to this key"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/usage/by-trace": {
        get: {
          ...traceUsageOperation,
          summary: "Get usage for one client trace",
          parameters: [
            {
              name: "trace_id",
              in: "query",
              required: true,
              schema: component(TraceIdQuerySchema),
            },
            ...["since", "until"].map((name) => ({
              name,
              in: "query",
              schema: { type: "string", format: "date-time" },
            })),
          ],
        },
        post: {
          ...traceUsageOperation,
          summary: "Get usage for up to 200 client traces",
          requestBody: {
            required: true,
            content: { "application/json": { schema: component(TraceUsageQuerySchema) } },
          },
        },
      },
      "/v1/usage/stats": {
        get: {
          tags: ["Usage"],
          summary: "Get usage stats for the authenticated key",
          description:
            "Returns compact token, request, and cost totals scoped to the API key used " +
            "for authentication. `key_id` query parameters are ignored; callers cannot " +
            "read another key's usage through this endpoint.",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "start",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 0 },
              description: "Inclusive epoch-ms lower bound. Defaults to 0 for cumulative usage.",
            },
            {
              name: "end",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 0 },
              description: "Exclusive epoch-ms upper bound. Defaults to the current server time.",
            },
            {
              name: "bucket",
              in: "query",
              required: false,
              schema: { enum: ["hour", "day"], default: "day" },
              description: "Telemetry aggregation bucket. Present for query parity with stats.",
            },
            {
              name: "tzOffsetMinutes",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: -720, maximum: 840, default: 0 },
              description: "East-positive timezone offset used for bucket flooring.",
            },
          ],
          responses: {
            "200": {
              description: "Usage totals scoped to the authenticated key",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/UsageStats" } },
              },
            },
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/chat/completions": {
        post: {
          tags: ["Inference"],
          summary: "OpenAI-compatible chat completions",
          description:
            "Set `stream: true` for an SSE stream (`text/event-stream`). The `model` " +
            "field may be a lane, `auto`, or — for allow_custom_model keys — a model alias.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ChatCompletionRequest" },
                example: {
                  model: "auto",
                  messages: [
                    { role: "user", content: "Explain consistent hashing in two sentences." },
                  ],
                  stream: false,
                },
              },
            },
          },
          responses: {
            "200": { description: "Chat completion (JSON) or SSE stream when stream=true" },
            "400": errorResponse("Invalid request (e.g. forbidden lane on a custom-model key)"),
            "401": errorResponse("Missing or invalid API key"),
            "502": errorResponse("All providers failed"),
          },
        },
      },
      "/v1/messages": {
        post: {
          tags: ["Inference"],
          summary: "Anthropic-compatible Messages API",
          description:
            "Send an Anthropic Messages body verbatim — Helm routes it and translates the " +
            'reply back to the Anthropic shape. `model: "auto"` classifies; a lane name ' +
            "pins a lane. Set `stream: true` for SSE. The body is forwarded provider-native, " +
            "so any Anthropic field rides through; errors render as the Anthropic error envelope.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { type: "object" },
                example: {
                  model: "auto",
                  max_tokens: 1024,
                  messages: [
                    { role: "user", content: "Explain consistent hashing in two sentences." },
                  ],
                },
              },
            },
          },
          responses: {
            "200": { description: "Anthropic message (JSON) or SSE stream" },
            "400": errorResponse("Invalid request"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/responses": {
        post: {
          tags: ["Inference"],
          summary: "OpenAI Responses API",
          description:
            'OpenAI Responses body (the `input` + `instructions` shape). `model: "auto"` ' +
            "classifies; a lane name pins a lane. Set `stream: true` for SSE. Forwarded " +
            "provider-native, so unmodelled fields pass through.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { type: "object" },
                example: { model: "auto", input: "Explain consistent hashing in two sentences." },
              },
            },
          },
          responses: {
            "200": { description: "Response (JSON) or SSE stream" },
            "400": errorResponse("Invalid request"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/dreamina/commands": {
        get: {
          ...dreaminaAuth,
          summary: "查看当前 Key 可执行的即梦命令和参数",
          responses: {
            "200": { description: "`commands[]` 列出命令、位置参数、选项、是否写入及画布要求。" },
            "401": { description: "缺少有效的 Helm API key" },
            "403": { description: "当前客户端无权访问" },
          },
        },
      },
      "/v1/dreamina/execute": {
        post: {
          ...dreaminaAuth,
          summary: "选择或创建画布、查询模型、执行画布命令",
          description:
            '普通 Key 仅支持 `{"command":"model ls","options":{"type":"video"}}`，也可将 type 换为 image。生成时直接调用标准接口，省略 project_id。\n\n以下步骤仅用于不受限的 root Key。\n' +
            "1. 选择已有画布用 `canvas ls`，读取 `data.items[].projectId`。新建用 `canvas create`，读取 `data.project.projectId`。两者选一。\n" +
            "2. 将选中的 UUID 保存在业务项目中。账号级命令不传画布。调用 `node ls` 等画布命令时用顶层 `project_id` 传回该 UUID。\n" +
            "3. 用 `model ls` 查询 `image` 或 `video` 的 `data.items[].model`。把型号作为 `dreamina_model`，连同 `project_id` 和单次积分上限 `credit_ceiling` 发给 `POST /v1/images/generations` 或 `POST /v1/videos/generations`。\n\n" +
            "实际写入须传 `confirm: true` 和 `Idempotency-Key`。新建画布会修改账号。结果不明时先查询原操作，避免重复创建。",
          parameters: [dreaminaKey],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/DreaminaCanvasRequest" },
                examples: {
                  list: { summary: "选择已有画布（只读）", value: { command: "canvas ls" } },
                  create: {
                    summary: "新建画布（写入，须提供幂等键）",
                    value: { command: "canvas create", args: ["商品主图"], confirm: true },
                  },
                  models: {
                    summary: "查询图片型号",
                    value: { command: "model ls", options: { type: "image" } },
                  },
                  videos: {
                    summary: "查询视频型号",
                    value: { command: "model ls", options: { type: "video" } },
                  },
                  nodes: {
                    summary: "复用画布（替换示例 UUID）",
                    value: {
                      command: "node ls",
                      project_id: "12345678-1234-4123-8123-123456789abc",
                      options: { limit: 10 },
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "命令结果在 `data` 中。写入另返回 `operation_id` 和 `submit_ids`。",
            },
            "400": { description: "检查命令、画布 ID、写入确认和幂等键" },
            "401": { description: "缺少有效的 Helm API key" },
            "403": { description: "检查 root 权限和画布访问权限" },
            "409": { description: "幂等键已登记，请查询原操作" },
            "503": { description: "即梦不可用或执行结果不明" },
          },
        },
      },
      "/v1/dreamina/operations/{operationId}": {
        get: {
          ...dreaminaAuth,
          summary: "用原 Idempotency-Key 查询写入记录",
          description:
            "使用原 Helm key。记录保留 7 天，登记不代表上游成功。建画布超时后，用 `canvas ls` 核实结果。",
          parameters: [
            {
              in: "path",
              name: "operationId",
              required: true,
              schema: dreaminaKey.schema,
              description: "原请求头 Idempotency-Key 的值，请勿填响应中的 operation_id。",
            },
            {
              in: "query",
              name: "project_id",
              schema: component(z.uuid()),
              description: "查询旧固定画布的历史记录时传原画布 UUID。新建画布时省略。",
            },
          ],
          responses: {
            "200": { description: "返回 command、operation_id 和 submit_ids。" },
            "401": { description: "缺少有效的 Helm API key" },
            "403": { description: "需要不受限的 Helm root key" },
            "404": { description: "未找到对应记录" },
          },
        },
      },
      "/v1/images/generations": {
        post: {
          tags: ["Inference"],
          summary: "OpenAI-compatible image generation, including Dreamina",
          description:
            "Generate images from a text prompt. `model` may be an exact image model id " +
            "(e.g. `gpt-image-2`, `gemini-3.1-flash-image`) or an image lane such as " +
            "`gpt-image` / `gemini-image`; `auto` is not used, and `allow_custom_model` " +
            "is required for direct Ark model selection. Ark lanes also enforce allowed_lanes. " +
            "Helm skips text classification. After a paid create begins it never retries or falls back. Gemini image " +
            "targets are translated to/from `generateContent`. Non-streaming. Per-key " +
            "budget and rate limits apply. Seedream uses seedream-flash / seedream-pro; image references and layer decomposition use this JSON endpoint. Unknown Ark USD pricing rejects spend-capped keys." +
            "\n\n即梦文生图使用 `model: dreamina-image`，成功后读取 `data[0].url`。" +
            dreaminaMedia,
          parameters: [dreaminaKey],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  anyOf: [
                    { $ref: "#/components/schemas/ArkImageGenerationRequest" },
                    { $ref: "#/components/schemas/DreaminaImageGenerationRequest" },
                    { $ref: "#/components/schemas/GrokImagineImageGenerationRequest" },
                    {
                      allOf: [
                        { $ref: "#/components/schemas/ImageGenerationRequest" },
                        {
                          not: {
                            type: "object",
                            properties: {
                              model: {
                                enum: [
                                  "grok-imagine-image",
                                  "grok-imagine-image-quality",
                                  "grok-imagine-image-2.0",
                                ],
                              },
                            },
                            required: ["model"],
                          },
                        },
                      ],
                    },
                  ],
                },
                example: {
                  model: "gpt-image-2",
                  prompt: "a single red apple on a plain white background",
                  size: "1024x1024",
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Generated image(s). Dreamina returns a URL and uses credits.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ImageGenerationResponse" },
                },
              },
            },
            "400": errorResponse("Invalid image generation request"),
            "401": errorResponse("Missing or invalid API key"),
            "403": errorResponse("Key cannot use this lane or select this canvas"),
            "404": errorResponse("Model is not a configured image model"),
            "503": errorResponse("Image provider unavailable (missing credential)"),
          },
        },
      },
      "/v1/audio/speech": {
        post: {
          tags: ["Inference"],
          summary: "Generate speech audio (Bailian or MiniMax)",
          description:
            "OpenAI-style speech fields. stream=true returns raw audio chunks; a failed stream is interrupted. Unknown pricing rejects spend-capped keys. No automatic paid-call replay.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/MediaSpeechRequest" } },
            },
          },
          responses: {
            "200": {
              description: "Audio bytes",
              content: { "audio/mpeg": { schema: { type: "string", format: "binary" } } },
            },
            "400": errorResponse("Invalid request"),
            "401": errorResponse("Invalid key"),
            "422": errorResponse("Unknown price or unsupported parameter"),
          },
        },
      },
      "/v1/audio/tts": {
        get: {
          tags: ["Inference"],
          summary: "Upgrade to a Helm bidirectional speech WebSocket",
          description:
            "Helm extension, not OpenAI Realtime. Authorization: Bearer is required. Send start (request), append (text), finish; flush/cancel depend on provider capabilities. Server emits sequenced events and binary audio. See docs/native-media.md.",
          security: [{ bearerAuth: [] }],
          responses: {
            "101": { description: "Authenticated speech session" },
            "401": errorResponse("Invalid key"),
          },
        },
      },
      "/v1/audio/transcription-jobs": {
        post: {
          tags: ["Inference"],
          summary: "Create an asynchronous file transcription job",
          description:
            "Native JSON URL input. model is a configured lane or permitted model alias. qwen3-asr-flash-filetrans uses input.file_url; fun-asr and paraformer-v2 use exactly one URL in input.file_urls. transcription-fun-asr supports parameters.vocabulary (up to 2000 text-to-weight entries, integer weights 1–5) or vocabulary_id. transcription-paraformer supports vocabulary_id. See docs/recorded-file-asr.md for model-specific options. Not Whisper multipart. Creation is never retried.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BailianTranscriptionRequest" },
                example: {
                  model: "transcription-fun-asr",
                  input: { file_urls: ["https://your-cdn.example/clip.mp4"] },
                  parameters: { vocabulary: { 阿里巴巴: 4 }, language_hints: ["zh"] },
                },
              },
            },
          },
          responses: {
            "200": { description: "Helm request_id and queued status" },
            "400": errorResponse("Invalid input"),
            "503": errorResponse("Unknown create outcome; retain error.operation_id"),
          },
        },
      },
      "/v1/audio/transcription-jobs/{requestId}": {
        get: {
          tags: ["Inference"],
          summary: "Read an owned transcription job",
          security: [{ bearerAuth: [] }],
          parameters: [
            { in: "path", name: "requestId", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description:
                "Status and per-file results, including materialized transcript JSON and partial_failure. Words are at transcription.results[].transcript.transcripts[].sentences[].words[]; native begin_time/end_time are milliseconds and punctuation is preserved. Fun-ASR/Paraformer usage.duration is also exposed as usage.seconds with type=duration.",
            },
            "404": errorResponse("Unknown or unowned task"),
            "409": errorResponse("Provider identity changed"),
            "410": errorResponse("Query window expired"),
          },
        },
      },
      ...Object.fromEntries(
        ["/v1/videos", "/v1/audio/transcription-jobs"].map((root) => [
          `${root}/operations/{operationId}`,
          {
            get: {
              tags: ["Inference"],
              summary: "Reconcile an owned media create operation without resending",
              security: [{ bearerAuth: [] }],
              parameters: [
                { in: "path", name: "operationId", required: true, schema: { type: "string" } },
              ],
              responses: {
                "200": {
                  description:
                    "Operation state; request_id when a known upstream task mapping is recovered",
                },
                "404": errorResponse("Unknown or unowned operation"),
              },
            },
          },
        ]),
      ),
      "/v1/videos/validate": {
        post: {
          tags: ["Inference"],
          summary: "Validate Seedance input and enrolled asset grants without generation",
          description:
            "Checks the current Helm key, model policy, request schema and per-key asset grants. Does not contact Ark, reserve a task or verify upstream enrollment. A later create is checked again.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ArkVideoGenerationRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Local validation passed; no task created",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { valid: { const: true }, upstream_verified: { const: false } },
                    required: ["valid", "upstream_verified"],
                  },
                },
              },
            },
            "400": errorResponse("Invalid Seedance request"),
            "401": errorResponse("Invalid key"),
            "403": errorResponse("Asset or lane access denied"),
            "422": errorResponse("Unsupported budget"),
            "429": errorResponse("Budget exceeded"),
            "503": errorResponse("Provider or authorization storage unavailable"),
          },
        },
      },
      "/v1/videos/generations": {
        post: {
          tags: ["Inference"],
          summary: "Start Grok, Seedance, Wan, MiniMax or Dreamina video generation",
          description:
            "Starts one asynchronous, account-pinned SuperGrok OAuth video task. " +
            "A native text-only task needs only `model: grok-imagine-video` and `prompt`; " +
            "the paid create is attempted once. Seedance uses model seedance-video or seedance-video-flash with Ark content items; its request_id is a Helm-owned UUID retained for seven days. Enrolled asset:// references require an administrator grant bound to this Helm key and the current Ark credential. Unknown USD pricing rejects spend-capped keys." +
            "\n\n即梦使用 `model: dreamina-video`，保存返回的 `request_id`。图生视频传 `first_frame_png_base64`（首帧 PNG 的纯 Base64，编码后最多 8 MiB，最多 1600 万像素），省略时为文生视频。" +
            dreaminaMedia,
          parameters: [dreaminaKey],
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  anyOf: [
                    { $ref: "#/components/schemas/VideoGenerationRequest" },
                    { $ref: "#/components/schemas/DreaminaVideoGenerationRequest" },
                    { $ref: "#/components/schemas/ArkVideoGenerationRequest" },
                    { $ref: "#/components/schemas/BailianVideoRequest" },
                    { $ref: "#/components/schemas/MiniMaxVideoRequest" },
                  ],
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Video task accepted.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/VideoGenerationResponse" },
                },
              },
            },
            "400": errorResponse("Invalid video generation request"),
            "401": errorResponse("Missing or invalid API key"),
            "403": errorResponse("Key cannot use this lane or select this canvas"),
            "404": errorResponse("Model is not a configured video model"),
            "503": errorResponse("Video provider unavailable or create outcome unknown"),
          },
        },
      },
      "/v1/videos/extensions": {
        post: {
          tags: ["Inference"],
          summary: "Extend a Grok Imagine video",
          description:
            "Starts one asynchronous, account-pinned SuperGrok OAuth video extension. " +
            "The paid create is attempted once and returns the upstream request_id.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/VideoExtensionRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Video extension task accepted.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/VideoGenerationResponse" },
                },
              },
            },
            "400": errorResponse("Invalid video extension request"),
            "401": errorResponse("Missing or invalid API key"),
            "404": errorResponse("Model is not a configured video model"),
            "503": errorResponse("Video provider unavailable or create outcome unknown"),
          },
        },
      },
      "/v1/videos/{requestId}": {
        get: {
          tags: ["Inference"],
          summary: "Poll an owned video task",
          description:
            "Polls the original SuperGrok OAuth account selected at creation. " +
            "The same Helm account and API key must own the request id." +
            "\n\n即梦任务使用原画布查询，无需重传 `project_id` 或型号。完成后读取 `video.url`。",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "requestId",
              in: "path",
              required: true,
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "200": {
              description: "Current upstream video status.",
              content: {
                "application/json": {
                  schema: {
                    anyOf: [
                      { $ref: "#/components/schemas/VideoRetrieveResponse" },
                      { $ref: "#/components/schemas/ArkTaskResult" },
                    ],
                  },
                },
              },
            },
            "401": errorResponse("Missing or invalid API key"),
            "404": errorResponse("Video request not found for this key"),
            "502": errorResponse("Video poll failed"),
          },
        },
      },
      "/v1/3d/generations": {
        post: {
          tags: ["Inference"],
          summary: "Start Seed3D single-image generation",
          description:
            "Use seed3d with one image_url. A paid create is sent once; no automatic retry. Spend-capped keys are rejected until USD pricing can be enforced.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ArkThreeDGenerationRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Task accepted with a Helm-owned request_id.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/VideoGenerationResponse" },
                },
              },
            },
            "400": errorResponse("Invalid request or unknown USD pricing"),
            "401": errorResponse("Missing or invalid API key"),
            "503": errorResponse("Provider unavailable or create outcome unknown"),
          },
        },
      },
      "/v1/3d/{requestId}": {
        get: {
          tags: ["Inference"],
          summary: "Poll an owned Seed3D task",
          description:
            "Same key/account only; task association survives restart for seven days. A successful file is a ZIP containing GLB/PBR assets; links expire after 24 hours. artifact_expires_at is Unix milliseconds.",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: "requestId",
              in: "path",
              required: true,
              schema: { type: "string", minLength: 1 },
            },
          ],
          responses: {
            "200": {
              description: "Normalized task state and optional ZIP result.",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/ArkTaskResult" } },
              },
            },
            "401": errorResponse("Missing or invalid API key"),
            "404": errorResponse("Task not found for this key"),
            "502": errorResponse("Invalid upstream task response"),
          },
        },
      },
      "/v1/images/edits": {
        post: {
          tags: ["Inference"],
          summary: "OpenAI-compatible image edit",
          description:
            "Edit one or more images through the same authenticated image provider chain. " +
            "Codex JSON `images[].image_url` carriers and OpenAI multipart `image` files are supported.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ImageEditRequest" },
              },
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["model", "prompt", "image"],
                  properties: {
                    model: { type: "string" },
                    prompt: { type: "string" },
                    image: { type: "array", items: { type: "string", format: "binary" } },
                    mask: { type: "string", format: "binary" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Edited image(s).",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ImageGenerationResponse" },
                },
              },
            },
            "400": errorResponse("Invalid image edit request"),
            "401": errorResponse("Missing or invalid API key"),
            "404": errorResponse("Model is not a configured image model"),
          },
        },
      },
      "/v1/decisions": {
        post: {
          tags: ["Inference"],
          summary: "Evaluate typed decision questions",
          description:
            "Use gpt-6-luna for OpenAI, gemini-decision-1 for Google, or an OpenRouter ID for Jev, GPT-6 Luna Decisions or Gemini Decision. Returns keyed noul, choice and score answers. Google omits the serving version (model_source=request). Requires allow_custom_model; token/spend budget keys are rejected. Request-count budgets reserve atomically. Helm never retains request or answer bodies on this route, including failures. Maximum body: 32000 bytes. No chat fallback. Missing usage/cost is null.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/DecisionsRequest" } },
            },
          },
          responses: {
            "200": {
              description: "Typed answers; unknown usage fields are null",
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/DecisionsResponse" } },
              },
            },
            "400": { description: "Invalid request" },
            "401": errorResponse("Missing or invalid key"),
            "403": { description: "Model permission denied" },
            "413": { description: "Body too large" },
            "422": {
              description: "Token/spend hard budgets unsupported; upstream may also reject input",
            },
            "429": { description: "Rate, concurrency, request budget or upstream limit" },
            "502": { description: "Invalid or failed Decisions response" },
            "503": { description: "Credential, admission or upstream unavailable" },
            "504": { description: "Request timed out" },
          },
        },
      },
      "/v1/tts/voices": {
        get: {
          tags: ["Inference"],
          summary: "List xAI TTS voices",
          description: "Read-only SuperGrok OAuth entitlement probe and voice catalog.",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "Voice catalog",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": errorResponse("Missing or invalid API key"),
            "503": errorResponse("xAI TTS provider unavailable"),
          },
        },
      },
      "/v1/tts": {
        post: {
          tags: ["Inference"],
          summary: "Generate speech with xAI TTS",
          description: "One-shot paid speech generation through the xAI OAuth provider.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/TtsSpeechRequest" } },
            },
          },
          responses: {
            "200": {
              description: "Audio bytes",
              content: { "audio/mpeg": { schema: { type: "string", format: "binary" } } },
            },
            "400": errorResponse("Invalid TTS request"),
            "401": errorResponse("Missing or invalid API key"),
            "503": errorResponse("xAI TTS provider unavailable"),
          },
        },
      },
      "/v1/realtime/calls": {
        post: {
          tags: ["Inference"],
          summary: "Create a Realtime V1/V2 WebRTC call",
          description:
            "Returns the answer SDP and binds the call id to this Helm key. Join the sideband at " +
            "`wss://<helm>/v1/realtime?call_id=<id>` with the same key.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["sdp", "session"],
                  properties: {
                    sdp: { type: "string", contentMediaType: "application/sdp" },
                    session: { $ref: "#/components/schemas/RealtimeSession" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Answer SDP", content: { "application/sdp": {} } },
            "400": errorResponse("Invalid call request"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1/live": {
        post: {
          tags: ["Inference"],
          summary: "Create a Realtime V3 Frameless call",
          description:
            "Creates a Frameless call. Join its sideband at `wss://<helm>/v1/live/<call_id>` " +
            "with the same Helm key.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["sdp", "session"],
                  properties: {
                    sdp: { type: "string", contentMediaType: "application/sdp" },
                    session: { $ref: "#/components/schemas/RealtimeSession" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Answer SDP", content: { "application/sdp": {} } },
            "400": errorResponse("Invalid call request"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
      "/v1beta/interactions": {
        post: {
          tags: ["Inference"],
          summary: "Gemini Interactions API image generation",
          description:
            "Generate images via the Google Gemini Interactions API (the SDK's " +
            "`client.interactions.create`). Model-pinned to a Gemini image model " +
            "(`gemini-3.1-flash-image`, `gemini-3-pro-image`) — `allow_custom_model` is " +
            "not required (any key). Auth via `x-goog-api-key` (Bearer fallback). Helm " +
            "translates the request to a `generateContent` call and maps the response " +
            "back to the interactions `steps[]` shape. An OpenAI image model (gpt-image-2) " +
            "is a 400 → use /v1/images/generations. Non-streaming; budget + rate limits apply.",
          security: [{ googleApiKey: [] }, { bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/InteractionsRequest" },
                example: {
                  model: "gemini-3.1-flash-image",
                  input: "a single red apple on a plain white background",
                  response_format: { type: "image", aspect_ratio: "1:1" },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Interactions response — the image lives at `steps[].content[]`.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/InteractionsResponse" },
                },
              },
            },
            "400": errorResponse("Invalid request, or an OpenAI image model"),
            "401": errorResponse("Missing or invalid API key"),
            "404": errorResponse("Model is not a configured image model"),
            "503": errorResponse("Image provider unavailable (missing credential)"),
          },
        },
      },
      "/v1beta/models/{model}:generateContent": {
        post: {
          tags: ["Inference"],
          summary: "Google Gemini generateContent",
          description:
            "The Gemini SDK's native `generateContent` path. `{model}` is a lane, `auto`, " +
            "or (for allow_custom_model keys) a Gemini model alias; auth via `x-goog-api-key` " +
            "(Bearer also accepted). For streaming, call the sibling `:streamGenerateContent` " +
            "(SSE). Naming a Gemini **image** model and asking for image output " +
            "(`responseModalities: [TEXT, IMAGE]`) returns the picture inline at " +
            "`candidates[].content.parts[].inlineData`.",
          security: [{ googleApiKey: [] }, { bearerAuth: [] }],
          parameters: [
            {
              name: "model",
              in: "path",
              required: true,
              schema: { type: "string" },
              description:
                "A lane name, `auto`, or a Gemini model id (e.g. `gemini-3.1-flash-image`).",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { type: "object" },
                example: {
                  contents: [
                    { parts: [{ text: "a single red apple on a plain white background" }] },
                  ],
                  generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
                },
              },
            },
          },
          responses: {
            "200": { description: "Gemini `generateContent` response (`{ candidates: [...] }`)" },
            "400": errorResponse("Invalid request"),
            "401": errorResponse("Missing or invalid API key"),
          },
        },
      },
    },
  };
}

export interface OpenApiRouteDeps {
  buildInfo?: BuildInfo;
}

export function registerOpenApiRoutes(app: Hono<AppEnv>, deps: OpenApiRouteDeps = {}): void {
  // Build once at registration — the spec is static for the process lifetime.
  const doc = buildOpenApiDocument(deps.buildInfo);
  app.get("/openapi.json", (c) => c.json(doc));
  app.get("/docs", swaggerUI({ url: "/openapi.json" }));
}
