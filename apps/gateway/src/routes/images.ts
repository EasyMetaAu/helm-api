import { createHash } from "node:crypto";
import {
  type BudgetCaps,
  type BudgetCheckResult,
  type BudgetProbe,
  type CircuitBreaker,
  createBlockedModelMatcher,
  DreaminaError,
  type ImageEditInput,
  type NativeImageCost,
  priceArkImage,
  priceMiniMaxImage,
  priceQwenImage,
  validateDreaminaRequest,
} from "@helm/core";
import {
  ArkImageGenerationRequestSchema,
  ArkImageGenerationResponseSchema,
  ArkImageModelSchema,
  ArkThreeDModelSchema,
  ArkVideoModelSchema,
  GrokImagineImageGenerationRequestSchema,
  ImageEditRequestSchema,
  ImageGenerationRequestSchema,
  isMiniMaxImageModel,
  type MediaPricing,
  MiniMaxImageEditSchema,
  MiniMaxImageGenerationSchema,
} from "@helm/shared";
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../app.js";
import type { DreaminaConnection } from "../dreamina-connection.js";
import { dreaminaImageChain, selectDreaminaMedia } from "../dreamina-media.js";
import { clientPolicyRejection } from "../middleware/client-policy.js";
import { type ConcurrencyGatePort, concurrencyReleaseGuard } from "../middleware/concurrency.js";
import { estimateRequestTokens } from "../middleware/estimate-tokens.js";
import { requestSignal, requestTimedOut } from "../middleware/limits.js";
import type { AtomicResponsesRegistryPort } from "../responses-registry.js";
import {
  type BodyMemoryAdmission,
  memoryAdmissionReleaseGuard,
  RequestAdmissionError,
  readAdmittedRequestBody,
} from "../runtime/memory-admission.js";
import { clientErrorMessage } from "./client-error.js";
import type { GeminiRateLimiterPort } from "./gemini.js";
import {
  type ImageAttempt,
  type ImageChainTarget,
  type ResolveImageChain,
  runImageChain,
} from "./image-chain.js";
import { buildImageDecision, numField } from "./image-telemetry.js";
import { geminiImageUsageBody } from "./image-usage.js";
import { MEDIA_TASK_RETENTION_MS } from "./media-task-binding.js";
import type { MessagesIdentity } from "./messages.js";
import {
  dreaminaOperationPattern,
  reserveDreaminaBudget,
  scopedOperationId,
} from "./native-media-tasks.js";
import {
  captureEnabled,
  type RecordServedDeps,
  recordServed,
  withRequestContentMode,
} from "./payload-capture.js";

// POST /v1/images/generations — OpenAI Images API (the gpt-image-* / DALL·E surface).
// A model-pinned endpoint distinct from the chat/messages/responses/gemini pipeline,
// where the requested id may be a bare image model or an image lane. Local gates may
// remove unavailable candidates before execution, but a paid create is never replayed
// through another provider after one call starts. PURE HTTP glue (principle 1): the
// upstream wire call stays in core.

export interface ImagesRouteDeps {
  dreamina?: DreaminaConnection;
  registry?: AtomicResponsesRegistryPort;
  imageRequestTimeoutMs?: number;
  rateLimiter?: GeminiRateLimiterPort;
  concurrencyGate?: ConcurrencyGatePort;
  /** Machine-derived request-body budget shared by every AI ingress surface. */
  memoryAdmission?: BodyMemoryAdmission;
  auth: { resolve(credential: string | null): Promise<MessagesIdentity | null> };
  /** Resolve the client id (bare model OR image lane) → the ordered provider chain.
   *  Both upstream KINDS ride through: `openai` → OpenAI Images API
   *  (client.imageGeneration); `gemini` → generateContent (client.nativePassthrough;
   *  the route translates the images request ↔ generateContent, inlineData ↔ b64_json). */
  resolveImageChain:
    | ResolveImageChain
    | ((...args: Parameters<ResolveImageChain>) => Promise<ReturnType<ResolveImageChain>>);
  /** Per-alias circuit breaker — the SAME instance the chat executor uses, so an image
   *  provider's health is one shared view across the chat + image faces. */
  breaker: CircuitBreaker;
  /** Price the served upstream body at the SERVED alias's catalog pricing (resolveCostUsd). */
  costOf(alias: string, body: unknown): number | null;
  mediaPricing?(alias: string): MediaPricing | undefined;
  isPriced?(alias: string): boolean;
  captureServingAccount?<T>(call: () => Promise<T>): Promise<{
    result: T;
    servingAccount: { providerId: string; account: string } | null;
  }>;
  recordOAuthUsage?(
    servingAccount: { providerId: string; account: string } | null,
    servedAlias: string | null,
    usage: { tokens: number; costUsd: number | null },
  ): void;
  /** Per-key usage-budget gate + settle (docs/06) — the SAME instances the chat face
   *  uses. Omitted = no budget enforcement (test doubles). */
  reserveRequest?: (keyId: string, caps: BudgetCaps, nowMs: number) => Promise<boolean>;
  budgetGate?: { check(probe: BudgetProbe): Promise<BudgetCheckResult> };
  settleBudget?: (
    keyId: string,
    caps: BudgetCaps,
    usage: { requests: number; tokens: number; costUsd: number | null },
    nowMs: number,
  ) => Promise<void>;
  /** Telemetry + payload recorder. Omitted = record nothing (test doubles). */
  record?: RecordServedDeps;
}

// Admit omitted prompt only long enough to resolve a possible Seedream layer
// request. Every resolved target is checked below before budget or upstream work.
const ImageGenerationIngressSchema = ImageGenerationRequestSchema.extend({
  prompt: ImageGenerationRequestSchema.shape.prompt.optional(),
}).refine((body) => body.prompt !== undefined || body.layer_decomposition === true, {
  path: ["prompt"],
  message: "Image generation requires a prompt unless using Seedream layer decomposition",
});

function isArkImageModel(model: string): boolean {
  return ArkImageModelSchema.safeParse(model).success;
}

const GROK_IMAGE_MODELS = new Set([
  "grok-imagine-image",
  "grok-imagine-image-quality",
  "grok-imagine-image-2.0",
]);

function hasImageResult(body: Record<string, unknown>): boolean {
  if (!Array.isArray(body.data)) return false;
  return body.data.some((item) => {
    if (typeof item !== "object" || item === null) return false;
    const image = item as { b64_json?: unknown; url?: unknown };
    return (
      (typeof image.b64_json === "string" && image.b64_json.trim().length > 0) ||
      (typeof image.url === "string" && image.url.trim().length > 0)
    );
  });
}

function errorJson(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  type: string,
  message: string,
  code: string | null = null,
): Response {
  return c.json({ error: { message, type, code, param: null } }, status);
}

function extractBearer(auth: string | undefined): string | null {
  if (!auth) return null;
  const m = /^Bearer\s+(.+)$/.exec(auth);
  return m?.[1] ?? null;
}

// Map a Gemini generateContent native response → the OpenAI Images shape, so the
// rest of the route (cost, telemetry, client response) is provider-uniform. Image
// parts (inlineData) become data[].b64_json; usageMetadata (candidatesTokenCount =
// the image's output tokens) becomes the OpenAI usage shape resolveCostUsd prices.
function mapGeminiToImages(native: Record<string, unknown>): Record<string, unknown> {
  const data: Array<{ b64_json: string }> = [];
  const candidates = Array.isArray(native.candidates) ? native.candidates : [];
  for (const cand of candidates) {
    const parts = (cand as { content?: { parts?: unknown } }).content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      const inline = (part as { inlineData?: { data?: unknown } }).inlineData;
      if (inline && typeof inline.data === "string") data.push({ b64_json: inline.data });
    }
  }
  const usageBody = geminiImageUsageBody((native.usageMetadata ?? {}) as Record<string, unknown>);
  return {
    created: 0,
    data,
    usage: usageBody.usage,
  };
}

// Multipart uses strings for options and repeated image fields for reference files.
// Validate the options without copying file contents into JSON or capture.
function miniMaxEditOptions(input: ImageEditInput) {
  if (input.kind === "json") return input.body;
  const images: { image_url: string }[] = [];
  const options: Record<string, unknown> = { images };
  for (const field of input.fields) {
    if ((field.name === "image" || field.name === "image[]") && typeof field.value !== "string") {
      images.push({ image_url: field.value.byteLength > 0 ? "multipart" : "" });
    } else if (Object.hasOwn(options, field.name)) {
      return null;
    } else if (
      typeof field.value === "string" &&
      ["n", "output_compression"].includes(field.name)
    ) {
      options[field.name] = /^\d+$/.test(field.value) ? Number(field.value) : field.value;
    } else {
      options[field.name] =
        field.name === "stream" && field.value === "false" ? false : field.value;
    }
  }
  return options;
}

export function registerImagesRoute(app: Hono<AppEnv>, deps: ImagesRouteDeps): void {
  for (const path of ["/v1/images/generations", "/v1/images/edits"]) {
    app.use(path, concurrencyReleaseGuard());
    app.use(path, memoryAdmissionReleaseGuard());
  }

  const handle = async (c: Context<AppEnv>): Promise<Response> => {
    const editing = c.req.path === "/v1/images/edits";
    // Production always receives both ids from createApp. The UUID fallback keeps
    // this route safely usable in isolated/headless Hono composition tests without
    // ever consulting a client header for the storage key.
    const requestId = c.get("request_id") ?? crypto.randomUUID();
    const traceId = c.get("trace_id") ?? requestId;
    const log = (msg: string) =>
      console.warn(JSON.stringify({ level: "warn", event: msg, trace_id: traceId }));

    // 1) Auth (Bearer — OpenAI clients).
    const identity = await deps.auth.resolve(extractBearer(c.req.header("Authorization")));
    if (identity === null) {
      return errorJson(
        c,
        401,
        "invalid_request_error",
        "missing or invalid API key",
        "invalid_api_key",
      );
    }
    const denied = clientPolicyRejection(c, identity, "openai");
    if (denied) return denied;
    const captureRecord =
      deps.record === undefined
        ? undefined
        : withRequestContentMode(deps.record, identity.caps?.requestContentMode);
    const keyPrefix = typeof identity.keyPrefix === "string" ? identity.keyPrefix : null;

    // 2) Rate limit AFTER auth.
    if (deps.rateLimiter !== undefined) {
      const rl = await deps.rateLimiter.check({
        keyId: identity.keyId,
        estimatedTokens: estimateRequestTokens(c),
        now: Date.now(),
        override: identity.caps?.rateLimit
          ? { rpm: identity.caps.rateLimit.rpm, tpm: identity.caps.rateLimit.tpm }
          : undefined,
      });
      if (!(rl.allowed && rl.limit === 0)) {
        c.header("x-ratelimit-limit", String(rl.limit));
        c.header("x-ratelimit-remaining", String(rl.remaining));
        c.header("x-ratelimit-reset", String(rl.resetSeconds));
        if (!rl.allowed) {
          c.header("retry-after", String(rl.retryAfterSeconds));
          return errorJson(c, 429, "rate_limit_exceeded", `rate limit exceeded (${rl.limitedBy})`);
        }
      }
    }

    // 3) Concurrency overflow queue AFTER rate-limit; release rides the context for
    //    the concurrencyReleaseGuard middleware to free on exit.
    if (deps.concurrencyGate !== undefined) {
      const acquired = await deps.concurrencyGate.acquire({
        keyId: identity.keyId,
        limit: identity.caps?.concurrencyLimit ?? null,
        signal: requestSignal(c),
      });
      if (!acquired.ok) {
        if (acquired.reason === "unavailable") {
          return errorJson(c, 503, "server_error", "concurrency lease unavailable");
        }
        c.header("retry-after", String(acquired.retryAfterSeconds));
        return errorJson(
          c,
          429,
          "rate_limit_exceeded",
          acquired.reason === "queue_full"
            ? "concurrency queue is full"
            : "timed out waiting for a concurrency slot",
        );
      }
      c.set(
        "concurrency_signal",
        AbortSignal.any([requestSignal(c), acquired.signal ?? requestSignal(c)]),
      );
      c.set("concurrencyRelease", acquired.release);
    }

    // 4) Parse + validate. Edits support both the Codex JSON carrier and the public
    // multipart carrier. The admitted bytes make multipart fallback attempts replayable.
    let requestJson = "";
    let requestBodyBytes = 0;
    let model = "";
    let prompt = "";
    let generationBody: Record<string, unknown> | null = null;
    let editInput: ImageEditInput | null = null;
    try {
      const admitted =
        deps.memoryAdmission === undefined
          ? null
          : await readAdmittedRequestBody(c.req.raw, deps.memoryAdmission);
      const bytes = admitted?.bytes ?? new Uint8Array(await c.req.arrayBuffer());
      requestBodyBytes = bytes.byteLength;
      requestJson = admitted?.text ?? Buffer.from(bytes).toString("utf8");
      if (admitted !== null) c.set("requestMemoryRelease", admitted.release);
      const contentType = c.req.header("Content-Type")?.toLowerCase() ?? "";
      if (editing && contentType.startsWith("multipart/form-data")) {
        const form = await new Request("http://helm.internal/v1/images/edits", {
          method: "POST",
          headers: { "content-type": c.req.header("Content-Type") ?? "" },
          body: Buffer.from(bytes),
        }).formData();
        const fields: ImageEditInput & { kind: "multipart" } = {
          kind: "multipart",
          fields: await Promise.all(
            [...form.entries()].map(async ([name, value]) =>
              typeof value === "string"
                ? { name, value }
                : {
                    name,
                    value: new Uint8Array(await value.arrayBuffer()),
                    filename: value.name,
                    contentType: value.type || "application/octet-stream",
                  },
            ),
          ),
        };
        model = form.get("model")?.toString().trim() ?? "";
        prompt = form.get("prompt")?.toString().trim() ?? "";
        const hasImage = fields.fields.some(
          (field) =>
            (field.name === "image" || field.name === "image[]") &&
            typeof field.value !== "string" &&
            field.value.byteLength > 0,
        );
        if (model.length === 0 || prompt.length === 0 || !hasImage) {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            "multipart image edit requires model, prompt, and at least one image file",
          );
        }
        editInput = fields;
        requestJson = JSON.stringify({
          model,
          prompt,
          files: fields.fields
            .filter((field) => typeof field.value !== "string")
            .map((field) => ({
              name: field.name,
              filename: "filename" in field ? field.filename : "",
            })),
        });
      } else {
        const raw = JSON.parse(requestJson) as unknown;
        const parsed = (editing ? ImageEditRequestSchema : ImageGenerationIngressSchema).safeParse(
          raw,
        );
        if (!parsed.success) {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            parsed.error.issues[0]?.message ??
              `invalid image ${editing ? "edit" : "generation"} request`,
          );
        }
        model = parsed.data.model;
        prompt = parsed.data.prompt ?? "";
        if (editing) editInput = { kind: "json", body: parsed.data };
        else generationBody = parsed.data;
      }
      admitted?.materialized();
    } catch (error) {
      if (error instanceof RequestAdmissionError) {
        c.header("retry-after", "1");
        return errorJson(c, error.status, "server_error", error.message, error.code);
      }
      return errorJson(c, 400, "invalid_request_error", "malformed image request body");
    }

    // 5) Resolve the model/lane → the ordered provider chain.
    const optimize = generationBody?.optimize_prompt_options;
    let chain: ReturnType<ResolveImageChain>;
    if (deps.dreamina && model === "dreamina-image" && generationBody && !editing) {
      const selected = await selectDreaminaMedia(
        deps.dreamina,
        "image",
        generationBody,
        identity,
        requestSignal(c),
      );
      if (!selected.ok)
        return errorJson(
          c,
          selected.status,
          selected.status === 503 ? "api_error" : "invalid_request_error",
          selected.code.replaceAll("_", " "),
          selected.code,
        );
      generationBody = selected.body;
      chain = dreaminaImageChain(selected.provider, selected.prepareCanvas);
    } else
      chain =
        optimize && typeof optimize === "object" && "mode" in optimize && optimize.mode === "fast"
          ? await deps.resolveImageChain(model, true)
          : await deps.resolveImageChain(model);
    if (!chain.ok) {
      return chain.status === 404
        ? errorJson(
            c,
            404,
            "invalid_request_error",
            `model '${model}' is not a configured image model`,
            "model_not_found",
          )
        : errorJson(
            c,
            503,
            "api_error",
            `image provider for '${model}' is unavailable (missing credential)`,
            "provider_unavailable",
          );
    }
    // A resolver knows whether selection was a real lane or a concrete model.
    // The legacy convention remains supported, but new resolvers must set isLane
    // explicitly (especially when the input name is itself "image").
    const isLane = chain.isLane ?? chain.laneName === model;
    const allowedLanes = identity.caps?.allowedLanes;
    const customAllowed = identity.caps?.allowCustomModel === true;
    if (isLane) {
      if (allowedLanes != null && !allowedLanes.includes(chain.laneName)) {
        return errorJson(
          c,
          400,
          "invalid_request_error",
          "image lane is not permitted for this key",
          "lane_not_allowed",
        );
      }
    } else {
      // Dedicated Ark and MiniMax wire IDs require the same permission as their aliases.
      const concreteSelection =
        model.includes("/") ||
        chain.targets.some(
          (target) =>
            target.client.dreamina !== undefined ||
            isArkImageModel(target.providerModel) ||
            isMiniMaxImageModel(target.providerModel),
        );
      if (concreteSelection && !customAllowed) {
        return errorJson(
          c,
          400,
          "invalid_request_error",
          "image model is not available to this key",
          "model_not_found",
        );
      }
      if (!customAllowed && allowedLanes != null && !allowedLanes.includes("image")) {
        return errorJson(
          c,
          400,
          "invalid_request_error",
          "image lane is not permitted for this key",
          "lane_not_allowed",
        );
      }
    }
    // Resolve first: checking the public name alone lets arbitrary aliases bypass
    // model-specific validation. Reject wrong Ark media kinds even if misconfigured.
    const operationKey = c.req.header("Idempotency-Key");
    for (const target of chain.targets) {
      if (target.client.dreamina) {
        if (
          editing ||
          chain.targets.length !== 1 ||
          !operationKey ||
          !dreaminaOperationPattern.test(operationKey)
        )
          return errorJson(
            c,
            400,
            "invalid_request_error",
            "Dreamina requires a dedicated generation lane and UUID v4 Idempotency-Key",
            "invalid_request",
          );
        try {
          validateDreaminaRequest("image", generationBody, target.client.dreamina.maxCredits);
        } catch {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            "Invalid Dreamina image options or credit ceiling",
            "invalid_request",
          );
        }
      }
      if (
        ArkVideoModelSchema.safeParse(target.providerModel).success ||
        ArkThreeDModelSchema.safeParse(target.providerModel).success ||
        (editing && isArkImageModel(target.providerModel))
      ) {
        return errorJson(
          c,
          400,
          "invalid_request_error",
          "Resolved Ark model does not support this image operation",
          "unsupported_operation",
        );
      }
      if (isMiniMaxImageModel(target.providerModel)) {
        const options = editInput ? miniMaxEditOptions(editInput) : generationBody;
        const schema = editing ? MiniMaxImageEditSchema : MiniMaxImageGenerationSchema;
        const parsed = schema.safeParse({ ...options, model: target.providerModel });
        if (!parsed.success)
          return errorJson(
            c,
            400,
            "invalid_request_error",
            parsed.error.issues[0]?.message ?? "Invalid MiniMax image request",
          );
      }
      if (!editing && generationBody !== null) {
        const arkImage = isArkImageModel(target.providerModel);
        const parsed = (
          arkImage ? ArkImageGenerationRequestSchema : ImageGenerationRequestSchema
        ).safeParse({
          ...generationBody,
          model: target.providerModel,
        });
        if (!parsed.success) {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            parsed.error.issues[0]?.message ?? "invalid image generation request",
          );
        }
        if (
          arkImage &&
          (target.kind !== "openai" || typeof target.client.imageGeneration !== "function")
        ) {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            "Ark image generation requires the native image transport",
            "unsupported_operation",
          );
        }
      }
    }
    const operationTargets = editing
      ? chain.targets.filter(
          (target) => target.kind === "openai" && typeof target.client.imageEdit === "function",
        )
      : chain.targets;
    if (operationTargets.length === 0) {
      return errorJson(
        c,
        400,
        "invalid_request_error",
        `model '${model}' does not support image edits`,
        "unsupported_operation",
      );
    }
    if (!editing && generationBody !== null) {
      const grokTarget = operationTargets.find((target) =>
        GROK_IMAGE_MODELS.has(target.providerModel),
      );
      if (grokTarget?.providerModel === "grok-imagine-image") {
        const parsed = GrokImagineImageGenerationRequestSchema.safeParse({
          ...generationBody,
          model: grokTarget.providerModel,
        });
        if (!parsed.success) {
          return errorJson(
            c,
            400,
            "invalid_request_error",
            parsed.error.issues[0]?.message ?? "invalid Grok image generation request",
          );
        }
      }
    }
    const blockedModels = createBlockedModelMatcher(identity.caps?.blockedModels);
    const permittedTargets = operationTargets.filter(
      (target) =>
        blockedModels === null ||
        ![model, target.alias, target.providerModel].some((name) => blockedModels.matches(name)),
    );
    const permittedCandidateChain = permittedTargets.map((target) => target.alias);
    if (permittedTargets.length === 0) {
      const directBlocked = chain.laneName !== model && blockedModels?.matches(model) === true;
      return errorJson(
        c,
        400,
        "invalid_request_error",
        directBlocked
          ? `model '${model}' is blocked for this key`
          : `all image candidate models for '${model}' are blocked for this key`,
        "model_blocked",
      );
    }
    const spendCapped = (identity.caps?.budget?.spendUsd ?? 0) > 0;
    // Ark list-price accounting happens after generation. Spend-capped requests
    // still require a reservation before a paid create.
    if (
      spendCapped &&
      permittedTargets.some(
        (target) =>
          target.client.dreamina !== undefined ||
          isArkImageModel(target.providerModel) ||
          isMiniMaxImageModel(target.providerModel),
      )
    ) {
      return errorJson(
        c,
        422,
        "invalid_request_error",
        "image pricing is unavailable for this spend-capped key",
        "media_pricing_unavailable",
      );
    }
    const pricedTargets =
      spendCapped && deps.isPriced
        ? permittedTargets.filter((target) => deps.isPriced?.(target.alias) === true)
        : permittedTargets;
    if (spendCapped && pricedTargets.length === 0) {
      return errorJson(
        c,
        422,
        "invalid_request_error",
        "image pricing is unavailable for this spend-capped key",
        "media_pricing_unavailable",
      );
    }
    // The Gemini adapter only implements these generation options. Keep capable
    // OpenAI candidates; never spend on a request whose options would be dropped.
    const unsupportedGeminiOptions =
      !editing && generationBody !== null
        ? Object.keys(generationBody).filter(
            (key) =>
              key !== "model" &&
              key !== "prompt" &&
              !(key === "n" && generationBody?.n === 1) &&
              !(key === "response_format" && generationBody?.response_format === "b64_json"),
          )
        : [];
    const compatibleTargets =
      unsupportedGeminiOptions.length === 0
        ? pricedTargets
        : pricedTargets.filter((target) => target.kind !== "gemini");
    if (compatibleTargets.length === 0) {
      return errorJson(
        c,
        400,
        "invalid_request_error",
        `Gemini image translation does not support options: ${unsupportedGeminiOptions.join(", ")}`,
        "unsupported_image_options",
      );
    }
    const pricedAliases = new Set(compatibleTargets.map((target) => target.alias));
    const permittedChain = {
      ...chain,
      candidateChain: permittedCandidateChain.filter((alias) => pricedAliases.has(alias)),
      targets: compatibleTargets,
    };

    // 5b) Per-key usage-budget gate (docs/06), mirroring the chat face — ONCE, before
    //     the chain runs (a fallback within one request is still one billable image).
    // Dreamina has no cheaper fallback. Reserve only for the first submission, after claiming its ID.
    const dreamina = permittedChain.targets[0]?.client.dreamina !== undefined;
    if (!dreamina && deps.budgetGate !== undefined && identity.caps?.budget !== undefined) {
      const check = await deps.budgetGate.check({
        keyId: identity.keyId,
        caps: identity.caps.budget,
        nowMs: Date.now(),
      });
      if (check.overBudget && check.behavior === "reject") {
        return errorJson(c, 429, "rate_limit_exceeded", "usage budget exceeded");
      }
    }

    // 6) Run the provider chain. Each attempt forwards verbatim (openai-kind) or
    //    translates to generateContent (gemini-kind), producing an OpenAI-Images body.
    const attempted = {
      servingAccount: null as { providerId: string; account: string } | null,
    };
    const attempt: ImageAttempt = async (target: ImageChainTarget) => {
      let upstreamRequestJson: string | null = null;
      const captureUpstream = (b: string) => {
        upstreamRequestJson = b;
      };
      const onAccountSelected = (account: string) => {
        const slash = target.alias.indexOf("/");
        if (slash > 0)
          attempted.servingAccount = { providerId: target.alias.slice(0, slash), account };
      };
      const invoke = async (): Promise<Record<string, unknown>> => {
        if (editing) {
          if (!editInput || !target.client.imageEdit) {
            throw new Error("image edit provider is unavailable");
          }
          const providerInput: ImageEditInput =
            editInput.kind === "json"
              ? { kind: "json", body: { ...editInput.body, model: target.providerModel } }
              : {
                  kind: "multipart",
                  fields: editInput.fields.map((field) =>
                    field.name === "model" && typeof field.value === "string"
                      ? { name: field.name, value: target.providerModel }
                      : field,
                  ),
                };
          return await target.client.imageEdit(providerInput, {
            signal: requestSignal(c),
            clientUserAgent: c.req.header("user-agent"),
            imageRequestTimeoutMs: deps.imageRequestTimeoutMs,
            captureUpstream,
            onAccountSelected,
          });
        }
        if (target.kind === "gemini") {
          const native = await target.client.nativePassthrough?.(
            {
              model: target.providerModel,
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
            },
            { signal: requestSignal(c), captureUpstream, onAccountSelected },
          );
          return mapGeminiToImages((native ?? {}) as Record<string, unknown>);
        }
        let providerRequestId: string | undefined;
        if (target.client.dreamina) {
          if (!deps.registry || !operationKey)
            throw new DreaminaError("provider_unavailable", "not_sent");
          const id = scopedOperationId("dreamina-image", operationKey, identity);
          providerRequestId = id;
          const responseId = `dreamina-image:${id}`;
          const now = Date.now();
          const fingerprint = createHash("sha256")
            .update(
              JSON.stringify([
                target.client.dreamina.identity,
                target.alias,
                target.providerModel,
                validateDreaminaRequest("image", generationBody, target.client.dreamina.maxCredits),
              ]),
            )
            .digest("hex");
          const reservation = {
            responseId,
            keyId: identity.keyId,
            accountId: identity.accountId,
            providerName: null,
            providerModel: target.providerModel,
            providerAlias: target.alias,
            providerProtocol: null,
            // This fixed media category survives ordinary response-count pruning.
            selectedLane: "dreamina-image",
            createdAt: now,
            expiresAt: now + MEDIA_TASK_RETENTION_MS,
            status: fingerprint,
          };
          if (!(await deps.registry.putIfAbsent(reservation))) {
            const prior = await deps.registry.get(responseId, identity);
            if (
              !prior ||
              prior.keyId !== identity.keyId ||
              prior.accountId !== identity.accountId ||
              prior.status !== fingerprint ||
              prior.expiresAt <= now
            )
              throw new DreaminaError("idempotency_conflict", "not_sent");
            return target.client.dreamina.resumeImage(id, {
              signal: requestSignal(c),
              imageRequestTimeoutMs: deps.imageRequestTimeoutMs,
            });
          }
          try {
            await reserveDreaminaBudget(deps, identity, now);
          } catch (cause) {
            await deps.registry.put({ ...reservation, status: "not_sent" });
            throw cause;
          }
        }
        return (await target.client.imageGeneration?.(
          { ...generationBody, model: target.providerModel },
          {
            signal: requestSignal(c),
            ...(providerRequestId ? { providerRequestId } : {}),
            clientUserAgent: c.req.header("user-agent"),
            imageRequestTimeoutMs: deps.imageRequestTimeoutMs,
            captureUpstream,
            onAccountSelected,
          },
        )) as Record<string, unknown>;
      };
      const captured = deps.captureServingAccount
        ? await deps.captureServingAccount(invoke)
        : { result: await invoke(), servingAccount: null };
      const upstream = captured.result;
      let mediaCost: NativeImageCost | null = null;
      const ark = isArkImageModel(target.providerModel);
      if (ark) {
        const validated = ArkImageGenerationResponseSchema.safeParse(upstream);
        if (!validated.success || validated.data.model !== target.providerModel) {
          throw new Error("Ark image create returned an invalid or mismatched result");
        }
        const layered = generationBody?.layer_decomposition === true;
        const base64 = generationBody?.response_format === "b64_json";
        if (layered && target.providerModel === "doubao-seedream-5-5-261028") {
          const options = generationBody?.layer_decomposition_options;
          const limit =
            options &&
            typeof options === "object" &&
            "max_images" in options &&
            typeof options.max_images === "number"
              ? options.max_images
              : 30;
          if (validated.data.data.length > limit)
            throw new Error("Seedream response exceeds requested layer count");
        }
        if (
          validated.data.data.some(
            (item) =>
              (layered ? item.z_index === undefined : item.z_index !== undefined) ||
              (base64 ? item.b64_json === undefined : item.url === undefined),
          )
        ) {
          throw new Error("Ark image result does not match the requested layer or delivery mode");
        }
        if (generationBody !== null) {
          mediaCost = priceArkImage(
            deps.mediaPricing?.(target.alias),
            generationBody,
            validated.data,
          );
        }
      } else if (isMiniMaxImageModel(target.providerModel)) {
        mediaCost = priceMiniMaxImage(
          deps.mediaPricing?.(target.alias),
          target.providerModel,
          upstream,
        );
      } else if (generationBody !== null && target.providerModel.startsWith("qwen-image-")) {
        const card = deps.mediaPricing?.(target.alias);
        if (card?.providerModel === target.providerModel)
          mediaCost = priceQwenImage(card, generationBody, upstream);
      }
      if (!hasImageResult(upstream)) {
        throw new Error("image create returned no image result");
      }
      const usage = (upstream as { usage?: Record<string, unknown> }).usage ?? null;
      return {
        clientBody: upstream,
        usage,
        cost: mediaCost
          ? mediaCost.cost_usd
          : target.client.dreamina || ark || isMiniMaxImageModel(target.providerModel)
            ? null
            : deps.costOf(target.alias, upstream),
        mediaCost: mediaCost ?? undefined,
        upstreamRequestJson,
        servingAccount: captured.servingAccount ?? attempted.servingAccount,
      };
    };

    const outcome = await runImageChain(
      permittedChain.targets,
      deps.breaker,
      attempt,
      requestSignal(c),
    );

    // 6b) Terminal failure. A client abort is a NON-provider fault → no record, no 5xx.
    if (!outcome.ok) {
      if (outcome.aborted) return errorJson(c, 400, "invalid_request_error", "client disconnected");
      if (captureRecord !== undefined) {
        const decision = buildImageDecision({
          requestId,
          traceId,
          keyPrefix,
          requested: model,
          selectedLane: permittedChain.laneName,
          candidateChain: permittedChain.candidateChain,
          attempts: outcome.attempts,
          served: null,
          finalErrorClass: outcome.errorClass,
          usage: null,
        });
        decision.serving_account = attempted.servingAccount
          ? {
              provider_id: attempted.servingAccount.providerId,
              account: attempted.servingAccount.account,
            }
          : null;
        await recordServed(
          captureRecord,
          {
            requestId,
            apiKeyId: identity.keyId,
            decision,
            requestJson: dreamina ? "" : requestJson,
            omitContent: dreamina,
            requestBodyBytes,
            responseJson: null,
            timedOut: requestTimedOut(c),
            upstreamRequestJson: null,
          },
          log,
        );
      }
      return errorJson(
        c,
        outcome.httpStatus as ContentfulStatusCode,
        outcome.errorClass === "invalid_request" ? "invalid_request_error" : "upstream_error",
        clientErrorMessage(
          outcome.attempts.findLast((attempt) => !attempt.skipped && attempt.error_detail)
            ?.error_detail,
          outcome.message,
          false,
        ),
        outcome.errorCode ??
          (outcome.errorClass === "invalid_request"
            ? "invalid_request"
            : outcome.errorClass === "outcome_unknown"
              ? "outcome_unknown"
              : null),
      );
    }

    // 7) Cost + telemetry. Capture the response body (image stripped) only when on.
    const { served, result } = outcome;
    if (captureRecord !== undefined) {
      const decision = buildImageDecision({
        requestId,
        traceId,
        keyPrefix,
        requested: model,
        selectedLane: permittedChain.laneName,
        candidateChain: permittedChain.candidateChain,
        attempts: outcome.attempts,
        served: { alias: served.alias, providerModel: served.providerModel },
        finalErrorClass: null,
        usage: result.usage,
      });
      decision.serving_account = result.servingAccount
        ? {
            provider_id: result.servingAccount.providerId,
            account: result.servingAccount.account,
          }
        : null;
      // Capture the FULL body — the store's externalizeImages (payload-blobs.ts)
      // content-addresses the base64 image into payload_blobs (deduped + retention-
      // pruned) and rehydrates it for the admin detail view. request_payloads keeps
      // only a sentinel, so it stays lean while the image stays viewable.
      const responseJson =
        !served.client.dreamina && captureEnabled(captureRecord)
          ? JSON.stringify(result.clientBody)
          : null;
      await recordServed(
        captureRecord,
        {
          requestId,
          apiKeyId: identity.keyId,
          decision: { ...decision, ...(result.mediaCost && { media_cost: result.mediaCost }) },
          requestJson: dreamina ? "" : requestJson,
          omitContent: dreamina,
          requestBodyBytes,
          responseJson,
          timedOut: requestTimedOut(c),
          upstreamRequestJson: dreamina ? null : result.upstreamRequestJson,
        },
        log,
      );
    }

    // 7b) Settle the served usage against the per-key budget (docs/06) — ONCE, on the
    //     SERVED target's cost. Fail-open: a settle failure is logged, never 5xx's.
    const tokens =
      (numField(result.usage, "input_tokens", "prompt_tokens") ?? 0) +
      (numField(result.usage, "output_tokens", "completion_tokens") ?? 0);
    deps.recordOAuthUsage?.(result.servingAccount ?? null, served.alias, {
      tokens,
      costUsd: result.cost,
    });
    if (!dreamina && deps.settleBudget !== undefined && identity.caps?.budget !== undefined) {
      try {
        await deps.settleBudget(
          identity.keyId,
          identity.caps.budget,
          { requests: 1, tokens, costUsd: result.cost },
          Date.now(),
        );
      } catch {
        log("budget.settle_failed");
      }
    }

    // 8) Observability headers + the VERBATIM upstream body (full image) to the client.
    c.header("x-helm-lane", permittedChain.laneName);
    c.header("x-helm-final-model", served.alias);
    c.header("x-helm-provider-model", served.providerModel);
    if (served.client.dreamina) c.header("Cache-Control", "no-store");
    return c.json(result.clientBody);
  };

  app.post("/v1/images/generations", handle);
  app.post("/v1/images/edits", handle);
}
