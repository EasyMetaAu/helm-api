import {
  applyEnvironmentTimezone,
  type EnvironmentTimezoneResolver,
} from "./environment-timezone.js";
// Native OpenAI Responses executor (issue #38, Codex) — routes Helm's internal
// OpenAI-Chat IR to the ChatGPT Codex backend (`/backend-api/codex/responses`),
// used by ChatGPT Plus/Pro (Codex) SUBSCRIPTION (OAuth) providers. Implements the
// same ProviderClient interface as the OpenAI/Anthropic clients so dispatch by
// provider name is identical.
//
// Why a native executor (not the OpenAI Chat client): the Codex subscription
// endpoint speaks the OpenAI *Responses* protocol (a different request + SSE shape
// from Chat Completions), is stream-only, and requires ChatGPT identity headers.
// This executor carries the Chat-IR ⇄ Responses translation both ways.
//
// The `chatgpt-account-id` is NOT plumbed separately: the OAuth access token is a
// JWT carrying the `chatgpt_account_id` claim, so we decode it from the Bearer
// header at request time (always correct, even after a token refresh).
//
// ⚠️ ToS: reverse-engineered first-party Codex client; the operator opts in (issue
// #38 README disclaimer). Request/SSE shapes + identity ported from openclaw (MIT).

import { hash } from "node:crypto";
import { arch, platform, release } from "node:os";
import {
  appendMutationList,
  cloneCarrierWithBody,
  isNativePassthroughCarrier,
  type NativePassthroughCarrier,
  type NativePassthroughInput,
  type OutboundRequestAudit,
  type ResponsesToolTranslation,
  ResponsesToolTranslationSchema,
} from "@helm/shared";
import sharp from "sharp";
import { z } from "zod";
import {
  createSSEIncompleteFrameGuard,
  nextSSEFrameBoundary,
  splitCompleteSSEFrames,
} from "../protocol/streaming.js";
import {
  consumeResponseTextWithinBudget,
  ResponseBodyTooLargeError,
} from "../runtime/bounded-response.js";
import {
  createRetainedResponseWork,
  type ResponseWorkAdmission,
  ResponseWorkCapacityError,
  runtimeResponseWorkAdmission,
} from "../runtime/response-work-admission.js";
import { type CodexRecoveryHistory, createCodexBufferedTurn } from "./codex-buffered-recovery.js";
import { isCodexCapacityRejection, isInBandOverloadEvent } from "./codex-capacity.js";
import { CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE, preOutputClassifierFor } from "./failover-guard.js";
import {
  type PreparedNativePassthroughRequest,
  prepareNativePassthroughRequest,
} from "./native-passthrough.js";
import { DEFAULT_OPENAI_CODEX_CLIENT_VERSION } from "./oauth/codex-client-version.generated.js";
import type { CodexModelInfo } from "./oauth/codex-model-info.js";
import { resolveOpenAICodexModelAlias } from "./oauth/models.js";
import {
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type ImageEditInput,
  type ProviderCallOptions,
  type ProviderClient,
  type ProviderConfig,
  readUpstreamErrorBody,
  safeUpstreamHeaders,
  UPSTREAM_ERROR_BODY_MAX_BYTES,
  UpstreamError,
  upstreamTransportError,
} from "./openai.js";
import {
  isFetchTransportError,
  isPreConnectError,
  isTransientConnectionError,
  withConnectionRetry,
  withOverloadRetry,
} from "./retry.js";
import { readChunkWithIdle, StreamStalledError } from "./stream-idle.js";

export interface CodexResponsesClientConfig {
  baseUrl: string; // e.g. https://chatgpt.com/backend-api/codex (endpoint = baseUrl + /responses)
  getAuthHeader?: () => Promise<string>; // dynamic "Bearer <oauth-access>" (required)
  onUnauthorized?: () => void; // 401 hook -> force token refresh, replay once
  currentSecrets?: () => string[]; // live token set for redaction
  timeoutMs?: number;
  // Stable per-account session id (anti-ban / cache coherence). When set it rides on
  // the canonical `session-id` header and `prompt_cache_key` — the official Codex
  // client keys its prompt cache on a stable session, so reuse one per account rather
  // than minting a new one per request.
  sessionId?: string;
  // Optional request-scoped Codex thread identity. When present it rides on `thread-id`
  // and is also the fallback for `x-client-request-id`, matching Codex CLI.
  threadId?: string;
  // Stable per-account Codex installation id. The client's own id is machine-wide, so
  // without this every account driven from one Codex CLI install shares one fingerprint.
  // When set, the client's id is rebound to this one wherever it rides (header,
  // `client_metadata`, turn-metadata JSON). Requests that carry no id stay untouched.
  installationId?: string;
  // Overrides the default Codex-client User-Agent (openclaw proves a custom UA is
  // accepted by the backend; the real first-party value is not required).
  userAgent?: string;
  /** Text model driving the image tool; independent of the requested image model. */
  imageControllerModel?: string;
  // Per-account Fast mode for ChatGPT/Codex subscription traffic. When enabled the
  // account forces OpenAI Responses `service_tier: "priority"` on every request it
  // serves, including native passthrough bodies that already supplied another tier.
  fastMode?: boolean;
  // Response-metadata hook (providers page Tier 3 quota). Invoked with the upstream
  // response Headers AS SOON AS they resolve — BEFORE any SSE chunk is read — so the
  // caller can scrape the `x-codex-*` rate-limit window headers without buffering or
  // perturbing the streamed body (Principle 8). MUST be cheap + non-throwing (the
  // caller wraps its own fail-open); a throw here is swallowed so it never breaks a
  // served request.
  onResponseMeta?: (headers: Headers) => void;
  // Account-scoped live model metadata. The caller owns refresh/cache policy; this
  // client only consumes the resolved request-contract capabilities.
  resolveModelInfo?: (
    model: string,
  ) => CodexModelInfo | undefined | Promise<CodexModelInfo | undefined>;
  // Codex returns X-Models-Etag on inference responses when the account catalog has
  // changed. The caller can force-refresh its model cache from this signal.
  onModelsEtag?: (etag: string) => void;
  // Persisted ChatGPT identity from the id_token/account manager. This is
  // authoritative when refreshed access tokens omit workspace/FedRAMP claims.
  getAccountIdentity?: () => { accountId?: string; isFedramp?: boolean };
  // Backward-compatible static FedRAMP identity.
  isFedramp?: boolean;
  // Transient-connection retry at the fetch boundary (provider/retry.ts). Optional —
  // omitted falls back to defaults (2 retries, [200,500] ms). Pre-first-byte, so the
  // retry is idempotent. See ProviderConfig for the rationale.
  connectRetries?: number;
  connectRetryBackoffMs?: readonly number[];
  // Optional native Responses-over-WebSocket transport. The gateway injects this
  // for ChatGPT subscription accounts; callers without a named ingress session
  // continue using the existing HTTP transport.
  responsesWebSocketConnector?: CodexResponsesWebSocketConnector;
}

export interface CodexResponsesClientDeps {
  resolveEnvironmentTimezone?: EnvironmentTimezoneResolver;
  config: CodexResponsesClientConfig;
  fetch?: typeof globalThis.fetch;
  responseWorkAdmission?: ResponseWorkAdmission;
  /** Test seam for the provider's fixed pre-send safety threshold. */
  autoCompactRequestBytes?: number;
}

export interface GenericOpenAIResponsesClientDeps {
  resolveEnvironmentTimezone?: EnvironmentTimezoneResolver;
  // Explicit Helm relays preserve the authenticated ingress WebSocket lifetime.
  responsesWebSocketConnector?: CodexResponsesWebSocketConnector;
  config: ProviderConfig;
  fetch?: typeof globalThis.fetch;
  // Provider-neutral compatibility profile for Responses endpoints that only
  // accept SSE inference requests (for example a subscription-backed proxy).
  // Omitted by default, preserving the public OpenAI Responses contract.
  requestContract?: GenericOpenAIResponsesRequestContract;
}

export interface GenericOpenAIResponsesRequestHeaderContext {
  /** Final wire body after the request contract has applied its shims. */
  body: Record<string, unknown>;
  model: string;
  /** Exact provider Authorization value, or an empty string when unauthenticated. */
  authorization: string;
}

export interface GenericOpenAIResponsesModelRequestDefaults {
  streamToolCalls?: boolean;
  maxCompletionTokens?: number;
}

export interface GenericOpenAIResponsesRequestContract {
  forceSse?: boolean;
  forceStoreFalse?: boolean;
  // xAI's first-party Responses client always asks the proxy to return opaque
  // encrypted reasoning items so a full-history caller can replay them verbatim.
  ensureReasoningEncryptedContent?: boolean;
  // Some subscription proxies require a non-empty top-level instruction even for
  // otherwise-valid native Responses requests.
  ensureInstructions?: boolean;
  // A stream-only/store:false proxy cannot persist response ids for server-side
  // continuation. Reject deterministically before network I/O instead of surfacing
  // the proxy's eventual 404 as an all-providers-failed 502.
  rejectPreviousResponseId?: boolean;
  // Stateless Responses providers require the client to replay its full history.
  // Prove the incremental request was not sent so the WebSocket bridge can recover.
  previousResponseIdRequiresFullHistory?: boolean;
  // Some providers accept only the Responses item sequence form; reject the
  // proven object form locally instead of sending a deterministic upstream 422.
  rejectObjectInput?: boolean;
  // DeepSeek's Responses endpoint ignores unknown input items but deserializes the
  // built-in SEARCH call items strictly, so an echoed-back `web_search_call` /
  // `file_search_call` 400s ("missing field `queries`"). A full-transcript client
  // (Codex) replays them, so drop those items before the POST. Opt-in: the public
  // OpenAI contract keeps them.
  dropBuiltInSearchCallItems?: boolean;
  // Codex desktop injects a heartbeat `function_call_output` (`automation_update`
  // / `codex_app`) that has `id`/`name`/`namespace` but no `call_id`. OpenAI
  // accepts it; DeepSeek deserializes strictly and 400s "missing field `call_id`".
  // Copy a non-empty `id` into `call_id` when the latter is absent. Opt-in.
  fillMissingFunctionCallOutputCallId?: boolean;
  // Codex also injects that heartbeat with no matching `function_call`. Filling
  // `call_id` from `id` then 400s "No tool call found for tool output with
  // call_id fco_…". Drop unpaired `function_call_output` items. Opt-in.
  dropUnpairedFunctionCallOutputs?: boolean;
  // DeepSeek accepts a `type: "custom"` tool ONLY when it is named `apply_patch`;
  // any other name 400s ("Unsupported custom tool: 'exec'. Only 'apply_patch' is
  // supported."). A Codex code-mode client drives everything through a custom tool
  // named `exec`, and a transcript full of custom_tool_call items with no matching
  // tool declared makes the model abandon the protocol and print its private DSML
  // markers as output_text — a 200 that silently did nothing. Rewriting the
  // unsupported custom tools into equivalent single-string function tools (and the
  // echoed history with them) keeps declaration and transcript consistent; the
  // model then answers in the standard function_call protocol, which is translated
  // back on the way out. Opt-in: the public OpenAI contract supports custom tools.
  translateUnsupportedCustomTools?: boolean;
  // DeepSeek thinking mode 400s unless every reasoning item in a tool-call
  // transcript carries plaintext `reasoning_text`. History with no reasoning
  // items (including translated Chat tool history) needs the same downgrade.
  // Codex-from-OpenAI history only has an encrypted blob the gateway cannot
  // decrypt; live probe: setting
  // `reasoning.effort: "none"` succeeds and still returns tool calls, while
  // `thinking: {type:"disabled"}` does not. Opt-in, and only for that shape —
  // never invent plaintext, never touch a body that already has readable
  // reasoning or has no tool history.
  disableThinkingOnOpaqueReasoningHistory?: boolean;
  // Native Responses items (including standard custom tools and opaque reasoning)
  // are preserved unless a known incompatible provider explicitly opts out.
  // Surfaced on the client as `supportsResponsesNativeItems`.
  acceptsResponsesNativeItems?: boolean;
  /** Only trusted Helm relays carry Codex installation/turn metadata onward. */
  forwardCodexMetadata?: boolean;
  // Account-scoped model metadata discovered from the upstream catalog. The
  // resolver receives the final wire model; no provider-wide defaults are guessed.
  resolveModelRequestDefaults?: (
    model: string,
  ) => GenericOpenAIResponsesModelRequestDefaults | undefined;
  requestHeaders?: (
    context: GenericOpenAIResponsesRequestHeaderContext,
  ) => Record<string, string> | Promise<Record<string, string>>;
}

export const CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER = "x-helm-codex-responses-websocket-session";
export const HELM_RESPONSES_RECOVERY_HEADER = "x-helm-responses-recovery";
const CODEX_RESPONSES_SESSION_UNAVAILABLE_CODE = "previous_response_id_session_unavailable";
const CODEX_RESPONSES_NOT_SENT_CODE = "response_create_not_sent";

export function isCodexResponsesRecoverableDisconnectCode(code: unknown): boolean {
  return code === CODEX_RESPONSES_NOT_SENT_CODE;
}

export function isCodexResponsesPostSendFailureCode(code: unknown): boolean {
  return (
    code === CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE ||
    code === CODEX_RESPONSES_SESSION_UNAVAILABLE_CODE
  );
}

/** The current response.create is proven not to have reached an upstream provider. */
export class CodexResponsesBeforeSendError extends UpstreamError {
  constructor(message: string, recovery: Record<string, unknown> = {}) {
    super(
      "upstream_error",
      message,
      {
        error: {
          type: "server_error",
          code: CODEX_RESPONSES_NOT_SENT_CODE,
          message,
        },
        recovery: {
          safe_to_replay: true,
          lifecycle_phase: "before_send",
          ...recovery,
        },
      },
      null,
    );
    this.name = "CodexResponsesBeforeSendError";
  }
}

export function isCodexResponsesBeforeSendError(error: unknown): boolean {
  return error instanceof CodexResponsesBeforeSendError;
}

export interface CodexResponsesWebSocketConnectInput {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface CodexResponsesWebSocketReceivedMessage {
  text: string;
  release(): void;
}

export interface CodexResponsesWebSocketConnection {
  responseHeaders: Headers;
  send(text: string): Promise<void>;
  receive(): Promise<string | null>;
  receiveWithWork?(): Promise<CodexResponsesWebSocketReceivedMessage | null>;
  closeInfo?(): { code: number; reason: string } | null;
  close(): Promise<void>;
}

/** The socket was closed before the request reached `socket.send`. */
export class CodexResponsesWebSocketNotOpenError extends Error {
  constructor() {
    super("Codex Responses websocket is closed before send");
    this.name = "CodexResponsesWebSocketNotOpenError";
  }
}

export type CodexResponsesWebSocketConnector = (
  input: CodexResponsesWebSocketConnectInput,
) => Promise<CodexResponsesWebSocketConnection>;

export class CodexResponsesWebSocketConnectError extends Error {
  readonly status: number | null;
  readonly headers: Headers;
  readonly body: string;

  constructor(
    message: string,
    options: {
      status?: number | null;
      headers?: Headers;
      body?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CodexResponsesWebSocketConnectError";
    this.status = options.status ?? null;
    this.headers = new Headers(options.headers);
    this.body = options.body ?? "";
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_INSTRUCTIONS = "You are a helpful assistant.";
const ORIGINATOR = "codex_cli_rs";
const DEFAULT_CODEX_VERSION = DEFAULT_OPENAI_CODEX_CLIENT_VERSION;
const CODEX_FAST_SERVICE_TIER = "priority";
const RESPONSES_WEBSOCKET_BETA = "responses_websockets=2026-02-06";
const RESPONSES_LITE_HEADER = "x-openai-internal-codex-responses-lite";
const CODEX_TURN_METADATA_HEADER = "x-codex-turn-metadata";
const CODEX_INSTALLATION_ID_HEADER = "x-codex-installation-id";
const CODEX_TURN_STATE_HEADER = "x-codex-turn-state";
const MAX_CODEX_TURN_STATES = 128;
const DEFAULT_CODEX_AUTO_COMPACT_REQUEST_BYTES = 32 * 1024 * 1024;
const DEFAULT_CODEX_IMAGE_MAX_EDGE = 2048;
const MAX_CODEX_IMAGE_PIXELS = 16_000_000;
const MAX_CODEX_IMAGE_OPTIMIZATION_PIXELS = 32_000_000;
const MAX_CODEX_IMAGE_OPTIMIZATION_COUNT = 12;

function responseBodyTooLargeUpstreamError(error: ResponseBodyTooLargeError): UpstreamError {
  return new UpstreamError("upstream_error", error.message, {
    error: { code: "response_body_too_large", limit_bytes: error.limitBytes },
  });
}

function httpResponseOutcomeUnknown(
  cause: unknown,
  lifecyclePhase = "after_send_before_response",
): UpstreamError {
  const message =
    lifecyclePhase === "after_send_before_response"
      ? "upstream HTTP connection failed after Responses POST; outcome unknown"
      : "upstream HTTP response ended before a terminal Responses event; outcome unknown";
  return new UpstreamError(
    "upstream_error",
    message,
    {
      error: {
        type: "invalid_request_error",
        code: CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE,
        message,
      },
      http: { lifecycle_phase: lifecyclePhase },
      ...(cause instanceof UpstreamError ? { transport: cause.providerRaw } : {}),
    },
    400,
    null,
    cause,
  );
}

function responseWorkCapacityUpstreamError(error: ResponseWorkCapacityError): UpstreamError {
  return new UpstreamError("upstream_error", error.message, {
    error: { code: "response_work_capacity_exhausted", limit_bytes: error.capacityBytes },
  });
}

function throwAcceptedResponseError(error: unknown, signal?: AbortSignal): never {
  if (error instanceof ResponseWorkCapacityError) error = responseWorkCapacityUpstreamError(error);
  const raw =
    error instanceof UpstreamError && isRecord(error.providerRaw) ? error.providerRaw : null;
  if (
    signal?.aborted ||
    (isRecord(raw?.error) && raw.error.code === CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE) ||
    raw?.type === "error" ||
    raw?.type === "response.failed" ||
    raw?.type === "response.incomplete"
  ) {
    throw error;
  }
  throw httpResponseOutcomeUnknown(error, "after_response_before_terminal");
}

const RESPONSES_REASONING_DELTA_TYPES = new Set([
  "response.reasoning_summary.delta",
  "response.reasoning_summary_text.delta",
  "response.reasoning_text.delta",
]);

// ── account id from the access-token JWT (chatgpt_account_id claim) ───────────
// Same recipe as the login-time capture in oauth/openai-codex.ts, applied at
// request time so it always reflects the current token. Returns "" when absent.
export function codexAccountIdFromToken(accessToken: string): string {
  const parts = accessToken.split(".");
  const payloadSeg = parts[1];
  if (parts.length !== 3 || !payloadSeg) return "";
  try {
    const payload = JSON.parse(Buffer.from(payloadSeg, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const auth = payload["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
    const id = auth?.chatgpt_account_id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

// ── request translation: OpenAI-Chat IR -> Responses API ─────────────────────

interface ResponsesContentPart {
  type: string;
  [k: string]: unknown;
}
interface ResponsesItem {
  type: string;
  [k: string]: unknown;
}

// IR/OpenAI content (array or string) -> native Responses content parts. Provider
// clients receive the normalized IR shape (`image`/`audio`/`document`), but direct
// unit callers and legacy paths may still carry Chat's `image_url`; support both.
function inputPartsFromContent(
  content: unknown,
  textType: "input_text" | "output_text" = "input_text",
): ResponsesContentPart[] {
  if (typeof content === "string") return content ? [{ type: textType, text: content }] : [];
  if (Array.isArray(content)) {
    return content.flatMap((part): ResponsesContentPart[] => {
      if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        if (p.type === "text" && typeof p.text === "string")
          return [{ type: textType, text: p.text }];
        if ((p.type === "input_text" || p.type === "output_text") && typeof p.text === "string") {
          return [{ type: textType, text: p.text }];
        }
        if (p.type === "image_url" && p.image_url && typeof p.image_url === "object") {
          const urlVal = (p.image_url as Record<string, unknown>).url;
          if (typeof urlVal === "string") {
            const detail = (p.image_url as Record<string, unknown>).detail;
            return [
              {
                type: "input_image",
                image_url: urlVal,
                ...(typeof detail === "string" ? { detail } : {}),
              },
            ];
          }
        }
        if (p.type === "image" && typeof p.url === "string") {
          return [
            {
              type: "input_image",
              image_url: p.url,
              ...(typeof p.detail === "string" ? { detail: p.detail } : {}),
            },
          ];
        }
        if (p.type === "audio" && typeof p.data === "string" && typeof p.format === "string") {
          return [{ type: "input_audio", input_audio: { data: p.data, format: p.format } }];
        }
        if (p.type === "document") {
          const filename = typeof p.filename === "string" ? { filename: p.filename } : {};
          if (typeof p.fileId === "string") {
            return [{ type: "input_file", file_id: p.fileId, ...filename }];
          }
          if (typeof p.data === "string") {
            const mediaType =
              typeof p.mediaType === "string" ? p.mediaType : "application/octet-stream";
            return [
              {
                type: "input_file",
                ...filename,
                file_data: `data:${mediaType};base64,${p.data}`,
              },
            ];
          }
          if (typeof p.url === "string") {
            return [{ type: "input_file", file_url: p.url, ...filename }];
          }
        }
      }
      return [];
    });
  }
  return [];
}

function plainText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) =>
        p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string"
          ? (p as { text: string }).text
          : "",
      )
      .join("");
  }
  return "";
}

function responsesToolOutput(content: unknown): string | ResponsesContentPart[] {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = inputPartsFromContent(content, "input_text");
    return parts.length > 0 ? parts : "";
  }
  return JSON.stringify(content ?? "");
}

// The system prompt goes in the top-level `instructions`, NOT the input array. Join
// every system message (the Codex backend has no system-spoof requirement).
function buildInstructions(messages: Array<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === "system" || m.role === "developer") parts.push(plainText(m.content));
  }
  const joined = parts.filter((s) => s.length > 0).join("\n\n");
  return joined || DEFAULT_INSTRUCTIONS;
}

export type ResponsesInstructionsFix = "none" | "hoisted_from_input" | "defaulted";

function hasHeader(
  headers: Record<string, string | string[]> | undefined,
  name: string,
  expected?: string,
): boolean {
  if (!headers) return false;
  const value = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];
  if (value === undefined) return false;
  const joined = Array.isArray(value) ? value.join(",") : value;
  return expected === undefined ? true : joined.toLowerCase() === expected.toLowerCase();
}

function bodyUsesResponsesLite(body: Record<string, unknown>): boolean {
  if (Array.isArray(body.input)) {
    const first = body.input[0];
    if (isRecord(first) && first.type === "additional_tools") return true;
  }
  return isRecord(body.reasoning) && body.reasoning.context === "all_turns";
}

// Legacy native clients need developer/system items hoisted. Responses Lite requires
// those same items to remain in `input`, so callers must pass the carrier headers or
// resolved model metadata when available.
export function hoistResponsesInstructions(
  body: Record<string, unknown>,
  opts?: {
    headers?: Record<string, string | string[]>;
    modelInfo?: CodexModelInfo;
  },
): {
  body: Record<string, unknown>;
  fix: ResponsesInstructionsFix;
} {
  if (
    opts?.modelInfo?.use_responses_lite === true ||
    hasHeader(opts?.headers, RESPONSES_LITE_HEADER, "true") ||
    bodyUsesResponsesLite(body)
  ) {
    return { body, fix: "none" };
  }
  // Already carries instructions → forward byte-for-byte (verbatim passthrough).
  if (typeof body.instructions === "string" && body.instructions.trim().length > 0) {
    return { body, fix: "none" };
  }
  const input = body.input;
  if (Array.isArray(input)) {
    const systemParts: string[] = [];
    const remaining: unknown[] = [];
    for (const item of input) {
      const role =
        item !== null && typeof item === "object" ? (item as { role?: unknown }).role : undefined;
      // Only a leading, wholly textual instruction item may move. Later or
      // opaque/multimodal items retain both position and content.
      const content = isRecord(item) ? item.content : undefined;
      const textOnly =
        typeof content === "string" ||
        (Array.isArray(content) &&
          content.every(
            (part) =>
              isRecord(part) &&
              ["input_text", "text", "output_text"].includes(String(part.type)) &&
              typeof part.text === "string" &&
              Object.keys(part).every((key) => key === "type" || key === "text"),
          ));
      if (
        remaining.length === 0 &&
        (role === "system" || role === "developer") &&
        isRecord(item) &&
        (item.type === undefined || item.type === "message") &&
        Object.keys(item).every((key) => ["type", "role", "content"].includes(key)) &&
        textOnly
      ) {
        const text = plainText(content);
        if (text.length > 0) {
          // Hoist this item's text into instructions and drop it from input.
          systemParts.push(text);
          continue;
        }
      }
      remaining.push(item);
    }
    const joined = systemParts.join("\n\n");
    if (joined.length > 0) {
      return {
        body: { ...body, instructions: joined, input: remaining },
        fix: "hoisted_from_input",
      };
    }
  }
  // No system content anywhere (and instructions absent/empty): inject the default so
  // the Codex backend never receives an empty `instructions`.
  return { body: { ...body, instructions: DEFAULT_INSTRUCTIONS }, fix: "defaulted" };
}

export type CodexResponsesNativeBodyFix =
  | "empty_reasoning_items_dropped"
  | "foreign_encrypted_content_stripped"
  | "input_item_metadata_stripped"
  | "input_item_references_stripped"
  | "max_output_tokens_removed"
  | "qualified_function_names_normalized"
  | "temperature_removed";

/** OpenAI/Codex Fernet-style reasoning blobs start with this prefix. */
const OPENAI_ENCRYPTED_CONTENT_PREFIX = "gAAAAA";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The single `type: "custom"` tool name DeepSeek's Responses endpoint accepts.
const DEEPSEEK_SUPPORTED_CUSTOM_TOOL = "apply_patch";
// The property a translated custom tool carries its freeform input in.
const TRANSLATED_CUSTOM_TOOL_INPUT_KEY = "input";

/**
 * Every tool a request declares, flattened in declaration order.
 *
 * Tools reach a Responses body through TWO channels, and a Codex code-mode client
 * uses only the second: the top-level `tools` field, and an `additional_tools`
 * INPUT item whose `tools` hold `namespace` groups with their own nested lists.
 * DeepSeek reads only the first — the item is an unknown type it silently ignores
 * — so a code-mode body arrives with NO tools visible at all.
 */
function collectDeclaredTools(body: Record<string, unknown>): Record<string, unknown>[] {
  const flat: Record<string, unknown>[] = [];
  const visit = (tools: unknown): void => {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      if (!isRecord(tool)) continue;
      // A grouping entry (`namespace`) carries its members in a nested `tools`.
      if (Array.isArray(tool.tools)) {
        visit(tool.tools);
        continue;
      }
      if (typeof tool.name !== "string") continue;
      flat.push(tool);
    }
  };
  visit(body.tools);
  if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (isRecord(item) && item.type === "additional_tools") visit(item.tools);
    }
  }
  // Duplicates are NOT dropped here: a name declared twice is what
  // `unsupportedCustomToolNames` needs to see in order to refuse the rewrite.
  return flat;
}

/**
 * Names of the custom tools that must be rewritten as function tools, i.e. every
 * declared custom tool the upstream would reject. An empty set means no rewrite.
 *
 * A name already taken by a function tool is EXCLUDED: DeepSeek rejects duplicate
 * tool names ("Tool names must be unique."), so rewriting it would replace the
 * upstream's accurate complaint ("Unsupported custom tool: 'exec'.") with a
 * misleading one. Neither request can succeed, so the honest error wins.
 */
function unsupportedCustomToolNames(tools: Record<string, unknown>[]): Set<string> {
  const names = new Set<string>();
  const functionToolNames = new Set<string>();
  for (const tool of tools) {
    if (tool.type === "custom") continue;
    if (typeof tool.name === "string") functionToolNames.add(tool.name);
  }
  for (const tool of tools) {
    if (tool.type !== "custom") continue;
    const name = tool.name;
    if (typeof name !== "string") continue;
    if (name === DEEPSEEK_SUPPORTED_CUSTOM_TOOL || functionToolNames.has(name)) continue;
    names.add(name);
  }
  return names;
}

/**
 * Rewrites the unsupported custom tools into single-string function tools, keeping
 * the first declaration of each name (the upstream rejects duplicates outright).
 */
function translateCustomToolDeclarations(
  tools: Record<string, unknown>[],
  translated: Set<string>,
): Record<string, unknown>[] {
  const emitted = new Set<string>();
  const out: Record<string, unknown>[] = [];
  for (const tool of tools) {
    const name = tool.name;
    if (typeof name !== "string" || emitted.has(name)) continue;
    emitted.add(name);
    if (tool.type !== "custom" || !translated.has(name)) {
      out.push(tool);
      continue;
    }
    const { type: _type, format: _format, ...rest } = tool;
    out.push({
      ...rest,
      type: "function",
      parameters: {
        type: "object",
        properties: { [TRANSLATED_CUSTOM_TOOL_INPUT_KEY]: { type: "string" } },
        required: [TRANSLATED_CUSTOM_TOOL_INPUT_KEY],
        additionalProperties: false,
      },
    });
  }
  return out;
}

const TOOL_HISTORY_ITEM_TYPES = new Set([
  "custom_tool_call",
  "custom_tool_call_output",
  "function_call",
  "function_call_output",
]);

function reasoningItemHasPlaintext(item: Record<string, unknown>): boolean {
  if (item.type !== "reasoning" || !Array.isArray(item.content)) return false;
  return item.content.some(
    (part) =>
      isRecord(part) &&
      part.type === "reasoning_text" &&
      typeof part.text === "string" &&
      part.text.length > 0,
  );
}

/**
 * True when the body would 400 on DeepSeek's thinking-mode reasoning echo:
 * there is tool-call history but reasoning items are absent or at least one
 * has no plaintext `reasoning_text` (typically an OpenAI encrypted blob).
 */
function shouldDisableThinkingForOpaqueReasoning(body: Record<string, unknown>): boolean {
  if (!Array.isArray(body.input)) return false;
  let hasToolHistory = false;
  let hasOpaqueReasoning = false;
  let turnHasPlaintext = false;
  for (const item of body.input) {
    if (!isRecord(item)) continue;
    if (item.role === "user") turnHasPlaintext = false;
    if (item.type === "reasoning") {
      turnHasPlaintext = reasoningItemHasPlaintext(item);
      if (!turnHasPlaintext) hasOpaqueReasoning = true;
    }
    if (typeof item.type !== "string" || !TOOL_HISTORY_ITEM_TYPES.has(item.type)) continue;
    hasToolHistory = true;
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      // Parallel calls share one reasoning turn. A later call after their results starts another.
      turnHasPlaintext = false;
    } else if (!turnHasPlaintext) {
      return true;
    }
  }
  return hasToolHistory && hasOpaqueReasoning;
}

/**
 * Rewrites the echoed transcript so the replayed calls match the translated tool
 * declarations. A `custom_tool_call_output` carries no tool name, so it is keyed
 * off the call it answers.
 */
function translateCustomToolCallHistory(
  input: unknown,
  translated: Set<string>,
  previousCallIds: readonly string[] = [],
): unknown {
  if (!Array.isArray(input)) return input;
  const translatedCallIds = new Set(previousCallIds);
  return input.map((item) => {
    if (!isRecord(item)) return item;
    if (item.type === "custom_tool_call") {
      if (typeof item.name !== "string" || !translated.has(item.name)) return item;
      const { input: callInput, ...rest } = item;
      if (typeof item.call_id === "string") translatedCallIds.add(item.call_id);
      return {
        ...rest,
        type: "function_call",
        arguments: JSON.stringify({
          [TRANSLATED_CUSTOM_TOOL_INPUT_KEY]: typeof callInput === "string" ? callInput : "",
        }),
      };
    }
    if (item.type === "custom_tool_call_output") {
      if (typeof item.call_id !== "string" || !translatedCallIds.has(item.call_id)) return item;
      const { output, ...rest } = item;
      return {
        ...rest,
        type: "function_call_output",
        // Responses accepts content-part arrays; stringifying them turns image
        // Base64 into millions of text tokens instead of vision input.
        output:
          typeof output === "string" || Array.isArray(output) ? output : JSON.stringify(output),
      };
    }
    return item;
  });
}

function fillMissingFunctionCallOutputCallIds(input: unknown): {
  input: unknown;
  filled: boolean;
} {
  if (!Array.isArray(input)) return { input, filled: false };
  let filled = false;
  const next = input.map((item) => {
    if (
      !isRecord(item) ||
      item.type !== "function_call_output" ||
      (typeof item.call_id === "string" && item.call_id.length > 0) ||
      typeof item.id !== "string" ||
      item.id.length === 0
    ) {
      return item;
    }
    filled = true;
    return { ...item, call_id: item.id };
  });
  return { input: filled ? next : input, filled };
}

function dropUnpairedFunctionCallOutputs(input: unknown): {
  input: unknown;
  dropped: boolean;
} {
  if (!Array.isArray(input)) return { input, dropped: false };
  const knownCallIds = new Set<string>();
  for (const item of input) {
    if (
      isRecord(item) &&
      (item.type === "function_call" || item.type === "custom_tool_call") &&
      typeof item.call_id === "string" &&
      item.call_id.length > 0
    ) {
      knownCallIds.add(item.call_id);
    }
  }
  let dropped = false;
  const next = input.filter((item) => {
    if (!isRecord(item) || item.type !== "function_call_output") return true;
    if (typeof item.call_id === "string" && knownCallIds.has(item.call_id)) return true;
    dropped = true;
    return false;
  });
  return { input: dropped ? next : input, dropped };
}

/** Unwraps a translated tool's `{"input": "..."}` envelope back to the raw string. */
function customToolInputFromArguments(args: unknown): string {
  if (typeof args !== "string") return "";
  try {
    const parsed: unknown = JSON.parse(args);
    if (isRecord(parsed)) {
      const inner = parsed[TRANSLATED_CUSTOM_TOOL_INPUT_KEY];
      if (typeof inner === "string") return inner;
    }
  } catch {
    // Fall through: a malformed envelope is surfaced verbatim rather than dropped.
  }
  return args;
}

/** Turns a translated tool's `function_call` output item back into a custom one. */
function untranslateFunctionCallItem(item: unknown, translated: Set<string>): unknown {
  if (!isRecord(item) || item.type !== "function_call") return item;
  if (typeof item.name !== "string" || !translated.has(item.name)) return item;
  const { arguments: args, ...rest } = item;
  return {
    ...rest,
    type: "custom_tool_call",
    input: customToolInputFromArguments(args),
  };
}

/** Applies {@link untranslateFunctionCallItem} across a unary response body. */
function untranslateCustomToolResponse(
  body: Record<string, unknown>,
  translated: Set<string>,
): Record<string, unknown> {
  if (translated.size === 0 || !Array.isArray(body.output)) return body;
  const output = body.output.map((item) => untranslateFunctionCallItem(item, translated));
  return { ...body, output };
}

/**
 * Rewrites the upstream's `function_call` SSE frames back into the client's
 * `custom_tool_call` protocol, for the tools that were translated on the way in.
 *
 * ponytail: the argument deltas are buffered and re-emitted once at `.done`
 * instead of being forwarded incrementally. A delta is a raw byte slice of the
 * `{"input": "..."}` envelope and may split a JSON escape sequence, so streaming
 * the inner string through would need an incremental JSON-string decoder. The
 * ceiling is UX-only: the client renders the tool input when the call completes
 * rather than as it types. Add the decoder if a translated tool's input is slow
 * enough that the wait is felt.
 */
async function* untranslateCustomToolSSE(
  frames: AsyncGenerator<string>,
  translated: Set<string>,
  observe?: (event: Record<string, unknown>) => void,
): AsyncGenerator<string> {
  // item_id -> output_index, for the in-flight calls that need translating.
  const pending = new Map<string, number>();
  // Chunks are byte slices and need not end on a frame boundary; hold the tail.
  let carry = "";

  function encode(event: Record<string, unknown>): string {
    return `data: ${JSON.stringify(event)}\n\n`;
  }

  function translateFrame(rawFrame: string, frameBody: string): string {
    const event = parseResponsesSSEFrame(frameBody);
    if (!event) return rawFrame;
    observe?.(event);
    const type = event.type;
    if (isRecord(event.response)) {
      const response = untranslateCustomToolResponse(event.response, translated);
      if (response !== event.response) return encode({ ...event, response });
    }
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      const item = event.item;
      const translatedItem = untranslateFunctionCallItem(item, translated);
      if (translatedItem === item) return rawFrame;
      if (isRecord(item) && typeof item.id === "string") {
        if (type === "response.output_item.added") {
          pending.set(item.id, typeof event.output_index === "number" ? event.output_index : 0);
        } else {
          pending.delete(item.id);
        }
      }
      return encode({ ...event, item: translatedItem });
    }
    const itemId = typeof event.item_id === "string" ? event.item_id : "";
    if (!pending.has(itemId)) return rawFrame;
    if (type === "response.function_call_arguments.delta") {
      // Swallowed; the whole input is emitted once the envelope is complete.
      return "";
    }
    if (type === "response.function_call_arguments.done") {
      const input = customToolInputFromArguments(event.arguments);
      const outputIndex = pending.get(itemId) ?? 0;
      return (
        encode({
          type: "response.custom_tool_call_input.delta",
          item_id: itemId,
          output_index: outputIndex,
          delta: input,
        }) +
        encode({
          type: "response.custom_tool_call_input.done",
          item_id: itemId,
          output_index: outputIndex,
          input,
        })
      );
    }
    return rawFrame;
  }

  for await (const chunk of frames) {
    carry += chunk;
    let out = "";
    while (true) {
      const boundary = nextSSEFrameBoundary(carry);
      if (!boundary) break;
      const end = boundary.index + boundary.length;
      out += translateFrame(carry.slice(0, end), carry.slice(0, boundary.index));
      carry = carry.slice(end);
    }
    if (out !== "") yield out;
  }
  // A stream that ends without a trailing blank line still has to be relayed.
  if (carry !== "") yield translateFrame(carry, carry);
}

type CodexImageOptimizationState = {
  admission: ResponseWorkAdmission;
  maxEdge: number;
  remainingImages: number;
  remainingPixels: number;
  signal?: AbortSignal;
};

async function optimizeCodexInlineImagesInner(
  value: unknown,
  state: CodexImageOptimizationState,
): Promise<{ value: unknown; optimizedImages: number }> {
  if (state.signal?.aborted) throw state.signal.reason ?? new Error("client aborted");
  if (Array.isArray(value)) {
    let next: unknown[] = value;
    let optimizedImages = 0;
    for (let index = 0; index < value.length; index += 1) {
      const optimized = await optimizeCodexInlineImagesInner(value[index], state);
      optimizedImages += optimized.optimizedImages;
      if (optimized.value !== value[index]) {
        if (next === value) next = [...value];
        next[index] = optimized.value;
      }
    }
    return { value: next, optimizedImages };
  }
  if (!isRecord(value)) return { value, optimizedImages: 0 };

  let next = value;
  let optimizedImages = 0;
  if (
    value.type === "input_image" &&
    typeof value.image_url === "string" &&
    state.remainingImages > 0 &&
    state.remainingPixels > 0
  ) {
    const match = /^data:(image\/(?:png|jpe?g|webp));base64,([a-z\d+/=]+)$/i.exec(value.image_url);
    if (match?.[2]) {
      state.remainingImages -= 1;
      const sourceAcquired = state.admission.acquire(Buffer.byteLength(match[2], "base64"));
      if (sourceAcquired.ok) {
        try {
          const source = Buffer.from(match[2], "base64");
          const pipeline = sharp(source, {
            failOn: "error",
            limitInputPixels: MAX_CODEX_IMAGE_PIXELS,
          });
          const metadata = await pipeline.metadata();
          if (state.signal?.aborted) throw state.signal.reason ?? new Error("client aborted");
          const pixels = (metadata.width ?? 0) * (metadata.height ?? 0);
          if (Number.isSafeInteger(pixels) && pixels > 0 && pixels <= state.remainingPixels) {
            state.remainingPixels -= pixels;
            const pixelsAcquired = state.admission.acquire(pixels * 4);
            if (pixelsAcquired.ok) {
              try {
                const optimized = await pipeline
                  .rotate()
                  .resize({
                    width: state.maxEdge,
                    height: state.maxEdge,
                    fit: "inside",
                    withoutEnlargement: true,
                  })
                  .webp({ quality: 82 })
                  .toBuffer();
                if (state.signal?.aborted) {
                  throw state.signal.reason ?? new Error("client aborted");
                }
                if (optimized.byteLength < source.byteLength) {
                  next = {
                    ...value,
                    image_url: `data:image/webp;base64,${optimized.toString("base64")}`,
                  };
                  optimizedImages = 1;
                }
              } finally {
                pixelsAcquired.lease.release();
              }
            }
          }
        } catch (error) {
          if (state.signal?.aborted) throw state.signal.reason ?? error;
        } finally {
          sourceAcquired.lease.release();
        }
      }
    }
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "image_url" && value.type === "input_image") continue;
    const optimized = await optimizeCodexInlineImagesInner(child, state);
    optimizedImages += optimized.optimizedImages;
    if (optimized.value !== child) {
      if (next === value) next = { ...value };
      next[key] = optimized.value;
    }
  }
  return { value: next, optimizedImages };
}

export async function optimizeCodexInlineImages(
  value: unknown,
  options: {
    admission?: ResponseWorkAdmission;
    maxEdge?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ value: unknown; optimizedImages: number }> {
  return await optimizeCodexInlineImagesInner(value, {
    admission: options.admission ?? runtimeResponseWorkAdmission(),
    maxEdge: options.maxEdge ?? DEFAULT_CODEX_IMAGE_MAX_EDGE,
    remainingImages: MAX_CODEX_IMAGE_OPTIMIZATION_COUNT,
    remainingPixels: MAX_CODEX_IMAGE_OPTIMIZATION_PIXELS,
    signal: options.signal,
  });
}

function hasNonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function hasUsefulReasoningPayload(item: Record<string, unknown>): boolean {
  if (hasNonEmptyArray(item.summary)) return true;
  if (hasNonEmptyArray(item.content)) return true;
  const encrypted = item.encrypted_content;
  if (typeof encrypted === "string") return encrypted.length > 0;
  return encrypted !== undefined && encrypted !== null;
}

function isForeignEncryptedContent(value: unknown): value is string {
  return (
    typeof value === "string" &&
    // Known DeepSeek UUID encodings cannot be decrypted by OpenAI. Unknown
    // encodings are opaque: a future OpenAI format must not lose its history.
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-\d+)?$/i.test(value)
  );
}

function isOpenAIEncryptedContent(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(OPENAI_ENCRYPTED_CONTENT_PREFIX);
}

function reasoningTextParts(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const texts: string[] = [];
  for (const part of content) {
    if (
      isRecord(part) &&
      part.type === "reasoning_text" &&
      typeof part.text === "string" &&
      part.text.length > 0
    ) {
      texts.push(part.text);
    }
  }
  return texts;
}

/**
 * Lite rejects non-empty `content` on reasoning items (`array_above_max_length`).
 * Move leftover DeepSeek `reasoning_text` into `summary` (`summary_text`) and
 * clear `content`. Never copy OpenAI-private thoughts off a `gAAAAA` blob.
 */
function foldReasoningTextIntoLiteSummary(item: Record<string, unknown>): Record<string, unknown> {
  const texts = reasoningTextParts(item.content);
  const next = { ...item };
  if (texts.length > 0 && !hasNonEmptyArray(next.summary)) {
    next.summary = texts.map((text) => ({ type: "summary_text", text }));
  }
  if (hasNonEmptyArray(next.content)) next.content = [];
  return next;
}

/**
 * OpenAI cannot decrypt another provider's `encrypted_content` (DeepSeek
 * echoes a UUID-like blob). Keep plaintext as Lite-legal `summary`.
 */
function stripForeignEncryptedReasoningItems(input: unknown): {
  input: unknown;
  stripped: boolean;
} {
  if (!Array.isArray(input)) return { input, stripped: false };
  let stripped = false;
  const next: unknown[] = [];
  for (const item of input) {
    if (
      !isRecord(item) ||
      item.type !== "reasoning" ||
      !isForeignEncryptedContent(item.encrypted_content)
    ) {
      next.push(item);
      continue;
    }
    stripped = true;
    const cleaned = { ...item };
    delete cleaned.encrypted_content;
    const folded = foldReasoningTextIntoLiteSummary(cleaned);
    if (hasUsefulReasoningPayload(folded)) next.push(folded);
  }
  return { input: stripped ? next : input, stripped };
}

function sanitizeStoreFalseInputItems(input: unknown): {
  input: unknown;
  referencesStripped: boolean;
  metadataStripped: boolean;
  emptyReasoningDropped: boolean;
} {
  if (!Array.isArray(input)) {
    return {
      input,
      referencesStripped: false,
      metadataStripped: false,
      emptyReasoningDropped: false,
    };
  }

  let referencesStripped = false;
  let metadataStripped = false;
  let emptyReasoningDropped = false;
  const next: unknown[] = [];
  for (const item of input) {
    if (!isRecord(item)) {
      next.push(item);
      continue;
    }
    const sanitized = { ...item };
    if ("id" in sanitized) {
      delete sanitized.id;
      referencesStripped = true;
    }
    if ("status" in sanitized) {
      delete sanitized.status;
      metadataStripped = true;
    }
    if (sanitized.type === "reasoning" && !hasUsefulReasoningPayload(sanitized)) {
      emptyReasoningDropped = true;
      continue;
    }
    next.push(sanitized);
  }

  return { input: next, referencesStripped, metadataStripped, emptyReasoningDropped };
}

// Cross-provider history can encode namespace::name in name. Restore only an
// explicitly declared function; guessing or replacing punctuation changes tool identity.
function normalizeQualifiedFunctionNames(body: Record<string, unknown>): unknown[] | undefined {
  if (!Array.isArray(body.input)) return;
  const toolLists = [
    body.tools,
    ...body.input
      .filter((item) => isRecord(item) && item.type === "additional_tools")
      .map((item) => item.tools),
  ];
  const declared = new Map<string, { namespace: string; name: string }>();
  for (const tools of toolLists) {
    if (!Array.isArray(tools)) continue;
    for (const group of tools) {
      if (
        !isRecord(group) ||
        group.type !== "namespace" ||
        typeof group.name !== "string" ||
        !/^[a-zA-Z0-9_-]+$/.test(group.name) ||
        !Array.isArray(group.tools)
      )
        continue;
      for (const tool of group.tools) {
        if (
          !isRecord(tool) ||
          tool.type !== "function" ||
          typeof tool.name !== "string" ||
          !/^[a-zA-Z0-9_-]+$/.test(tool.name)
        )
          continue;
        declared.set(`${group.name}::${tool.name}`, { namespace: group.name, name: tool.name });
      }
    }
  }
  let changed = false;
  const input = body.input.map((item) => {
    if (!isRecord(item) || item.type !== "function_call" || typeof item.name !== "string")
      return item;
    const target = declared.get(item.name);
    if (!target || (item.namespace !== undefined && item.namespace !== target.namespace))
      return item;
    changed = true;
    return { ...item, ...target };
  });
  return changed ? input : undefined;
}

// ChatGPT-account Codex Responses is stricter than the public OpenAI Responses API.
// Legacy requests reject max_output_tokens/temperature and store:false item IDs
// from prior responses. Responses Lite carries stable prefixed IDs (including its
// additional_tools prefix); preserve that native history instead of applying the
// legacy reference cleanup. Generic OpenAI passthrough remains byte-faithful.
export function sanitizeCodexResponsesNativeBody(body: Record<string, unknown>): {
  body: Record<string, unknown>;
  fixes: CodexResponsesNativeBodyFix[];
} {
  let next = body;
  const fixes = new Set<CodexResponsesNativeBodyFix>();
  const ensureCopy = (): Record<string, unknown> => {
    if (next === body) next = { ...body };
    return next;
  };

  if ("max_output_tokens" in next) {
    delete ensureCopy().max_output_tokens;
    fixes.add("max_output_tokens_removed");
  }
  if ("temperature" in next) {
    delete ensureCopy().temperature;
    fixes.add("temperature_removed");
  }
  const normalizedInput = normalizeQualifiedFunctionNames(next);
  if (normalizedInput) {
    ensureCopy().input = normalizedInput;
    fixes.add("qualified_function_names_normalized");
  }
  const foreignReasoning = stripForeignEncryptedReasoningItems(next.input);
  if (foreignReasoning.stripped) {
    ensureCopy().input = foreignReasoning.input;
    fixes.add("foreign_encrypted_content_stripped");
  }
  if (next.store === false && !bodyUsesResponsesLite(next)) {
    const sanitized = sanitizeStoreFalseInputItems(next.input);
    if (
      sanitized.referencesStripped ||
      sanitized.metadataStripped ||
      sanitized.emptyReasoningDropped
    ) {
      ensureCopy().input = sanitized.input;
      if (sanitized.referencesStripped) fixes.add("input_item_references_stripped");
      if (sanitized.metadataStripped) fixes.add("input_item_metadata_stripped");
      if (sanitized.emptyReasoningDropped) fixes.add("empty_reasoning_items_dropped");
    }
  }

  return { body: next, fixes: [...fixes].sort() };
}

function toResponsesInput(
  messages: Array<Record<string, unknown>>,
  preserveInstructionRoles = false,
): ResponsesItem[] {
  const out: ResponsesItem[] = [];
  for (const m of messages) {
    const role = m.role;
    if (role === "system" || role === "developer") {
      if (preserveInstructionRoles) {
        out.push({
          type: "message",
          role,
          content: inputPartsFromContent(m.content),
        });
      }
      continue;
    }
    if (role === "tool") {
      out.push({
        type: "function_call_output",
        call_id: String(m.tool_call_id ?? ""),
        output: responsesToolOutput(m.content),
      });
      continue;
    }
    if (role === "assistant") {
      const translated = inputPartsFromContent(m.content, "output_text");
      const media = translated.filter((part) => part.type !== "output_text");
      const text = plainText(m.content);
      const content = [...(text.length > 0 ? [{ type: "output_text", text }] : []), ...media];
      if (content.length > 0) {
        out.push({
          type: "message",
          role: "assistant",
          content,
        });
      }
      const toolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      for (const tc of toolCalls as Array<Record<string, unknown>>) {
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        out.push({
          type: "function_call",
          call_id: String(tc.id ?? ""),
          name: String(fn.name ?? ""),
          arguments:
            typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
        });
      }
      continue;
    }
    // user (default)
    out.push({ type: "message", role: "user", content: inputPartsFromContent(m.content) });
  }
  return out;
}

function chatToolChoiceToResponses(toolChoice: unknown): unknown {
  if (typeof toolChoice !== "object" || toolChoice === null || Array.isArray(toolChoice)) {
    return toolChoice;
  }
  const choice = toolChoice as { type?: unknown; name?: unknown; function?: unknown };
  if (choice.type !== "function") return toolChoice;
  if (typeof choice.name === "string") return toolChoice;
  if (typeof choice.function !== "object" || choice.function === null) return toolChoice;
  const fn = choice.function as { name?: unknown };
  return typeof fn.name === "string" ? { type: "function", name: fn.name } : toolChoice;
}

function responsesToolsFromChat(tools: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(tools)) return [];
  return (tools as Array<Record<string, unknown>>).flatMap((tool) => {
    const fn = (tool.function ?? {}) as Record<string, unknown>;
    if (!fn.name) return [];
    return [
      {
        type: "function",
        name: fn.name,
        description: fn.description ?? "",
        parameters: fn.parameters ?? { type: "object" },
        strict: typeof fn.strict === "boolean" ? fn.strict : false,
      },
    ];
  });
}

function responsesTextFromChatResponseFormat(responseFormat: unknown): unknown {
  if (!isRecord(responseFormat)) return undefined;
  if (responseFormat.type === "json_object") return { format: { type: "json_object" } };
  if (responseFormat.type !== "json_schema" || !isRecord(responseFormat.json_schema)) {
    return undefined;
  }
  const schema = responseFormat.json_schema;
  const format: Record<string, unknown> = { type: "json_schema" };
  if (typeof schema.name === "string") format.name = schema.name;
  if (typeof schema.description === "string") format.description = schema.description;
  if (schema.schema !== undefined) format.schema = schema.schema;
  if (typeof schema.strict === "boolean") format.strict = schema.strict;
  return { format };
}

function supportedReasoningEfforts(modelInfo: CodexModelInfo): string[] {
  return modelInfo.supported_reasoning_levels.flatMap((preset) =>
    typeof preset.effort === "string" ? [preset.effort] : [],
  );
}

function fallbackReasoningEffort(modelInfo: CodexModelInfo, supported: string[]): string | null {
  return (
    supported[Math.floor((supported.length - 1) / 2)] ?? modelInfo.default_reasoning_level ?? null
  );
}

function reasoningEffortForRequest(effort: string): string {
  return effort === "ultra" ? "max" : effort;
}

function buildCodexReasoning(
  request: Record<string, unknown>,
  modelInfo: CodexModelInfo | undefined,
): Record<string, unknown> | undefined {
  const preserved = isRecord(request.reasoning)
    ? request.reasoning
    : isRecord(request.reasoning_config)
      ? request.reasoning_config
      : {};
  const requested =
    typeof request.reasoning_effort === "string" && request.reasoning_effort.length > 0
      ? request.reasoning_effort
      : typeof preserved.effort === "string" && preserved.effort.length > 0
        ? preserved.effort
        : undefined;
  const requestedWire = requested !== undefined ? reasoningEffortForRequest(requested) : undefined;
  if (modelInfo === undefined) {
    return requestedWire !== undefined ? { effort: requestedWire } : undefined;
  }
  const supported = supportedReasoningEfforts(modelInfo);
  const effective =
    requestedWire !== undefined &&
    (supported.includes(requestedWire) ||
      (requested !== undefined && supported.includes(requested)))
      ? requestedWire
      : fallbackReasoningEffort(modelInfo, supported);
  const reasoning = {
    ...preserved,
    ...(typeof effective === "string" && effective.length > 0
      ? { effort: reasoningEffortForRequest(effective) }
      : {}),
    ...(modelInfo.supports_reasoning_summaries && modelInfo.default_reasoning_summary !== "none"
      ? { summary: modelInfo.default_reasoning_summary }
      : {}),
    ...(modelInfo.use_responses_lite ? { context: "all_turns" } : {}),
  };
  return Object.keys(reasoning).length > 0 ? reasoning : undefined;
}

function modelSupportsServiceTier(modelInfo: CodexModelInfo, tier: string): boolean {
  return modelInfo.service_tiers.some((candidate) => candidate.id === tier);
}

export function openaiToResponsesRequest(
  req: ChatCompletionRequest,
  opts?: { sessionId?: string; modelInfo?: CodexModelInfo },
): Record<string, unknown> {
  const r = req as Record<string, unknown>;
  const messages = Array.isArray(r.messages) ? (r.messages as Array<Record<string, unknown>>) : [];
  const modelInfo = opts?.modelInfo;
  const useResponsesLite = modelInfo?.use_responses_lite === true;
  const tools = Array.isArray(r.responses_tools)
    ? (r.responses_tools as Array<Record<string, unknown>>)
    : responsesToolsFromChat(r.tools);
  const instructions = buildInstructions(messages);
  const input = Array.isArray(r.responses_input_items)
    ? [...(r.responses_input_items as Array<Record<string, unknown>>)]
    : toResponsesInput(messages);
  if (useResponsesLite) {
    const first = input[0];
    if (!isRecord(first) || first.type !== "additional_tools") {
      input.unshift({
        type: "additional_tools",
        role: "developer",
        tools,
      });
    }
    const developer = input[1];
    if (instructions.length > 0 && (!isRecord(developer) || developer.role !== "developer")) {
      input.splice(1, 0, {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: instructions }],
      });
    }
  }
  const reasoning = buildCodexReasoning(r, modelInfo);
  const requestedVerbosity =
    typeof r.verbosity === "string" && r.verbosity.length > 0 ? r.verbosity : undefined;
  const verbosity =
    modelInfo === undefined
      ? "low"
      : modelInfo.support_verbosity
        ? (requestedVerbosity ?? modelInfo.default_verbosity ?? undefined)
        : undefined;
  const body: Record<string, unknown> = {
    model: r.model,
    // Codex backend constraints (ported from openclaw's known-good body): store MUST
    // be false, stream MUST be true, and a store:false request MUST ask for the
    // encrypted reasoning back (omitting `include` is rejected by the ChatGPT-account
    // backend, surfaced misleadingly as "model not supported"). `text.verbosity` is
    // part of the Codex request contract too. NOTE: we deliberately send NO
    // `max_output_tokens` or `temperature` — openclaw omits them and the
    // ChatGPT-account backend rejects them.
    store: false,
    stream: true,
    input,
    ...(verbosity !== undefined ? { text: { verbosity } } : {}),
    include:
      modelInfo === undefined
        ? ["reasoning.encrypted_content"]
        : reasoning !== undefined
          ? ["reasoning.encrypted_content"]
          : [],
    tool_choice: "auto",
    parallel_tool_calls: useResponsesLite
      ? false
      : modelInfo === undefined
        ? true
        : modelInfo.supports_parallel_tool_calls && r.parallel_tool_calls !== false,
  };
  if (!useResponsesLite && instructions.length > 0) body.instructions = instructions;
  // Stable prompt cache key. Client-supplied keys preserve OpenAI/Codex cache
  // affinity; otherwise fall back to the per-account subscription session id.
  if (typeof r.prompt_cache_key === "string" && r.prompt_cache_key.length > 0)
    body.prompt_cache_key = r.prompt_cache_key;
  else if (opts?.sessionId) body.prompt_cache_key = opts.sessionId;
  if (typeof r.prompt_cache_retention === "string")
    body.prompt_cache_retention = r.prompt_cache_retention;
  if (r.prompt_cache_options !== undefined) body.prompt_cache_options = r.prompt_cache_options;
  if (reasoning !== undefined) body.reasoning = reasoning;
  if (
    modelInfo !== undefined &&
    typeof r.service_tier === "string" &&
    r.service_tier !== "default" &&
    modelSupportsServiceTier(modelInfo, r.service_tier)
  ) {
    body.service_tier = r.service_tier;
  }
  if (r.tool_choice !== undefined) body.tool_choice = chatToolChoiceToResponses(r.tool_choice);
  if (!useResponsesLite && tools.length > 0) body.tools = tools;
  return body;
}

export function openaiToGenericResponsesRequest(
  req: ChatCompletionRequest,
): Record<string, unknown> {
  const r = req as Record<string, unknown>;
  const messages = Array.isArray(r.messages) ? (r.messages as Array<Record<string, unknown>>) : [];
  const body: Record<string, unknown> = {
    model: r.model,
    // Generic Responses supports native system/developer input roles. Keep those
    // roles intact instead of flattening their priority into one instruction string;
    // the xAI Composer proxy demonstrably follows the native role item but may let a
    // conflicting user message override the same text when sent only at top level.
    instructions: DEFAULT_INSTRUCTIONS,
    input: toResponsesInput(messages, true),
  };
  if (r.stream === true) body.stream = true;
  const maxOutput = r.max_output_tokens ?? r.max_completion_tokens ?? r.max_tokens;
  if (typeof maxOutput === "number") body.max_output_tokens = maxOutput;
  if (typeof r.temperature === "number") body.temperature = r.temperature;
  if (typeof r.top_p === "number") body.top_p = r.top_p;
  if (typeof r.reasoning_effort === "string" && r.reasoning_effort.length > 0) {
    body.reasoning = { effort: r.reasoning_effort };
  }
  // A Responses-origin request keeps its native `text` object in the flattened
  // fallback body. Prefer that lossless shape over a synthesized Chat format.
  const text =
    r.text !== undefined ? r.text : responsesTextFromChatResponseFormat(r.response_format);
  if (text !== undefined) body.text = text;
  if (typeof r.parallel_tool_calls === "boolean") {
    body.parallel_tool_calls = r.parallel_tool_calls;
  }
  // Responses-only continuation/control fields are flattened back onto the Chat IR
  // before provider execution when native passthrough is disabled. Re-emit them so
  // the fallback path does not silently break stateful turns.
  if (typeof r.previous_response_id === "string") {
    body.previous_response_id = r.previous_response_id;
  }
  if (Array.isArray(r.include)) body.include = r.include;
  if (isRecord(r.metadata)) body.metadata = r.metadata;
  if (r.truncation === "auto" || r.truncation === "disabled") body.truncation = r.truncation;
  if (typeof r.store === "boolean") body.store = r.store;
  if (r.context_management !== undefined) body.context_management = r.context_management;
  if (typeof r.background === "boolean") body.background = r.background;
  if (r.prompt_cache_options !== undefined) body.prompt_cache_options = r.prompt_cache_options;
  if (isRecord(r.logit_bias)) body.logit_bias = r.logit_bias;
  if (r.tool_choice !== undefined) body.tool_choice = chatToolChoiceToResponses(r.tool_choice);
  const tools = responsesToolsFromChat(r.tools);
  if (tools.length > 0) body.tools = tools;
  return body;
}

function responsesJsonToChatResponse(
  response: Record<string, unknown>,
  model: string,
): ChatCompletionResponse {
  const output = Array.isArray(response.output) ? response.output : [];
  const text = output
    .flatMap((item) => {
      if (item === null || typeof item !== "object") return [];
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) return [];
      return content.flatMap((part) =>
        part !== null &&
        typeof part === "object" &&
        typeof (part as { text?: unknown }).text === "string"
          ? [(part as { text: string }).text]
          : [],
      );
    })
    .join("");
  // Responses `function_call` output items → OpenAI chat `tool_calls` so a
  // cross-protocol (chat→generic-responses) caller still sees the tool invocation
  // instead of silently losing it. Mirrors the streaming aggregator's mapping.
  const toolCalls = output.flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
    const it = item as Record<string, unknown>;
    if (it.type !== "function_call") return [];
    const name = typeof it.name === "string" ? it.name : undefined;
    if (name === undefined) return [];
    const callId =
      typeof it.call_id === "string" ? it.call_id : typeof it.id === "string" ? it.id : name;
    const args =
      typeof it.arguments === "string" ? it.arguments : JSON.stringify(it.arguments ?? {});
    return [{ id: callId, type: "function", function: { name, arguments: args } }];
  });
  const usage = response.usage && typeof response.usage === "object" ? response.usage : {};
  const inputTokens =
    typeof (usage as { input_tokens?: unknown }).input_tokens === "number"
      ? ((usage as { input_tokens: number }).input_tokens ?? 0)
      : 0;
  const outputTokens =
    typeof (usage as { output_tokens?: unknown }).output_tokens === "number"
      ? ((usage as { output_tokens: number }).output_tokens ?? 0)
      : 0;
  // OpenAI convention: content is null (not "") when the turn is purely tool calls.
  const message: Record<string, unknown> = {
    role: "assistant",
    content: text.length > 0 ? text : toolCalls.length > 0 ? null : "",
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
  return {
    id: typeof response.id === "string" ? response.id : `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop" }],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
    },
  };
}

// ── response status -> OpenAI finish_reason ──────────────────────────────────

function finishReason(status: unknown, hadToolCall: boolean): string {
  if (hadToolCall) return "tool_calls";
  if (status === "incomplete") return "length";
  return "stop";
}

// ── client ───────────────────────────────────────────────────────────────────

function withTimeout(timeoutMs: number, external?: AbortSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const signal = AbortSignal.any(external ? [ctrl.signal, external] : [ctrl.signal]);
  return {
    signal,
    isTimeout: () => ctrl.signal.aborted,
    isExternalAbort: () => external?.aborted ?? false,
    cleanup: () => clearTimeout(timer),
  };
}

function sanitizeUserAgentToken(value: string | undefined): string {
  const sanitized = (value ?? "").trim().replace(/[^A-Za-z0-9!#$%&'*+\-.^_`|~/:]/g, "_");
  return sanitized.length > 0 ? sanitized : "unknown";
}

function sanitizeUserAgentComment(value: string): string {
  const sanitized = [...value.trim()]
    .map((char) => {
      const code = char.charCodeAt(0);
      return code <= 0x1f || code === 0x7f || char === "(" || char === ")" || char === "\\"
        ? "_"
        : char;
    })
    .join("");
  return sanitized.length > 0 ? sanitized : "unknown";
}

function codexOsType(): string {
  switch (platform()) {
    case "darwin":
      return "Mac OS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return platform();
  }
}

function terminalUserAgentToken(): string {
  const program = process.env.TERM_PROGRAM?.trim();
  if (program) {
    const version = process.env.TERM_PROGRAM_VERSION?.trim();
    return sanitizeUserAgentToken(version ? `${program}/${version}` : program);
  }
  return sanitizeUserAgentToken(process.env.TERM);
}

function buildDefaultCodexUserAgent(originator: string, version: string): string {
  return `${sanitizeUserAgentToken(originator)}/${sanitizeUserAgentToken(version)} (${sanitizeUserAgentComment(codexOsType())} ${sanitizeUserAgentComment(release())}; ${sanitizeUserAgentComment(arch())}) ${terminalUserAgentToken()}`;
}

function codexUserAgent(configured: string | undefined): string {
  if (
    configured !== undefined &&
    /^[^/\s]+\/[^\s(]+ \(.+ .+; .+\) \S+(?: .*)?$/.test(configured) &&
    !/\snode\/v?\S+/i.test(configured)
  ) {
    return configured;
  }
  const match = /^([^/\s]+)\/([^\s(]+)/.exec(configured ?? "");
  return buildDefaultCodexUserAgent(match?.[1] ?? ORIGINATOR, match?.[2] ?? DEFAULT_CODEX_VERSION);
}

function codexVersion(configuredUserAgent: string | undefined): string {
  return /^([^/\s]+)\/([^\s(]+)/.exec(configuredUserAgent ?? "")?.[2] ?? DEFAULT_CODEX_VERSION;
}

function withCodexServiceTier(
  input: NativePassthroughInput,
  fastMode: boolean,
  modelInfo: CodexModelInfo | undefined,
): NativePassthroughInput {
  const body = isNativePassthroughCarrier(input) ? input.body : input;
  let nextTier = body.service_tier;
  if (modelInfo === undefined) {
    if (!fastMode) return input;
    nextTier = CODEX_FAST_SERVICE_TIER;
  } else if (fastMode && modelSupportsServiceTier(modelInfo, CODEX_FAST_SERVICE_TIER)) {
    nextTier = CODEX_FAST_SERVICE_TIER;
  } else if (
    typeof nextTier === "string" &&
    (nextTier === "default" || !modelSupportsServiceTier(modelInfo, nextTier))
  ) {
    nextTier = undefined;
  }
  if (nextTier === body.service_tier) return input;
  const next = { ...body };
  if (typeof nextTier === "string") next.service_tier = nextTier;
  else delete next.service_tier;
  if (!isNativePassthroughCarrier(input)) return next;
  const carrier = cloneCarrierWithBody(input, next);
  appendMutationList(carrier.mutations, "body_shims_applied", [
    nextTier === CODEX_FAST_SERVICE_TIER ? "codex_fast_mode" : "unsupported_service_tier_removed",
  ]);
  return carrier;
}

// The Codex CLI's `installation_id` identifies the INSTALL, not the account, so every
// ChatGPT account driven from one machine ships the same value — a cross-account
// fingerprint. When the account binds its own stable id, rebind the client's id in every
// place the CLI carries it: the `x-codex-installation-id` header, the same key inside
// `client_metadata`, and the `installation_id` field of the `x-codex-turn-metadata` JSON
// (which rides as BOTH a header and a `client_metadata` entry). A request that carries no
// installation id at all is left untouched (raw body preserved) — nothing to rebind.
function rewriteCodexTurnMetadata(raw: unknown, installationId: string): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined; // not JSON we understand — forward verbatim
  }
  if (!isRecord(parsed) || typeof parsed.installation_id !== "string") return undefined;
  if (parsed.installation_id === installationId) return undefined;
  // HTTP header values are ByteStrings. JSON.stringify emits Unicode literally,
  // so escape non-Latin-1 code units before forwarding the metadata header.
  const serialized = JSON.stringify({ ...parsed, installation_id: installationId });
  let byteString = "";
  for (const character of serialized) {
    if (character.charCodeAt(0) <= 0xff) {
      byteString += character;
      continue;
    }
    for (let index = 0; index < character.length; index += 1) {
      byteString += `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`;
    }
  }
  return byteString;
}

// Record WHICH installation id actually went upstream, on the carrier's own ledger.
// `body_shims_applied` only says a rebind happened; the VALUE is what answers "which
// id did this request use?" once the request is long gone. `source` separates the three
// cases an operator otherwise cannot tell apart: we rebound it, the client's own id
// rode as-is, or nothing carried an id at all.
function recordCodexInstallationId(
  carrier: NativePassthroughCarrier,
  sent: string | undefined,
  client: string | undefined,
): void {
  const source = sent === undefined ? "absent" : sent === client ? "client" : "rebound";
  carrier.mutations.codex_installation_id_source = source;
  if (sent !== undefined) carrier.mutations.codex_installation_id = sent;
  if (source === "rebound" && client !== undefined) {
    carrier.mutations.codex_installation_id_client = client;
  }
}

// The id the CLIENT supplied, from either place it rides. Read before any rewrite so
// the original value is still observable.
function clientInstallationId(carrier: NativePassthroughCarrier): string | undefined {
  for (const [name, value] of Object.entries(carrier.headers)) {
    if (name.toLowerCase() !== CODEX_INSTALLATION_ID_HEADER) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string" && first.length > 0) return first;
  }
  const metadata = carrier.body.client_metadata;
  if (isRecord(metadata)) {
    for (const [name, value] of Object.entries(metadata)) {
      if (name.toLowerCase() !== CODEX_INSTALLATION_ID_HEADER) continue;
      if (typeof value === "string" && value.length > 0) return value;
    }
  }
  return undefined;
}

function withCodexInstallationId(
  input: NativePassthroughInput,
  installationId: string | undefined,
): NativePassthroughInput {
  if (!isNativePassthroughCarrier(input)) return input;
  const clientId = clientInstallationId(input);
  // No per-account id bound, or nothing to rebind: the request rides unchanged, but
  // whatever it carries (or does not) is still recorded on the ledger.
  if (installationId === undefined || installationId.length === 0) {
    recordCodexInstallationId(input, clientId, clientId);
    return input;
  }
  if (clientId === undefined) {
    recordCodexInstallationId(input, undefined, undefined);
    return input;
  }

  let headersChanged = false;
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(input.headers)) {
    const lower = name.toLowerCase();
    if (lower === CODEX_INSTALLATION_ID_HEADER && typeof value === "string" && value.length > 0) {
      if (value !== installationId) headersChanged = true;
      headers[name] = installationId;
      continue;
    }
    if (lower === CODEX_TURN_METADATA_HEADER) {
      const rewritten = rewriteCodexTurnMetadata(
        Array.isArray(value) ? value[0] : value,
        installationId,
      );
      if (rewritten !== undefined) {
        headers[name] = rewritten;
        headersChanged = true;
        continue;
      }
    }
    headers[name] = value;
  }

  const metadata = input.body.client_metadata;
  let nextMetadata: Record<string, unknown> | undefined;
  if (isRecord(metadata)) {
    for (const [name, value] of Object.entries(metadata)) {
      const lower = name.toLowerCase();
      if (
        lower === CODEX_INSTALLATION_ID_HEADER &&
        typeof value === "string" &&
        value.length > 0 &&
        value !== installationId
      ) {
        nextMetadata = { ...(nextMetadata ?? metadata), [name]: installationId };
        continue;
      }
      if (lower === CODEX_TURN_METADATA_HEADER) {
        const rewritten = rewriteCodexTurnMetadata(value, installationId);
        if (rewritten !== undefined)
          nextMetadata = { ...(nextMetadata ?? metadata), [name]: rewritten };
      }
    }
  }

  if (!headersChanged && nextMetadata === undefined) {
    // Already equal to the bound id — nothing rewritten, but this IS the id going out.
    recordCodexInstallationId(input, clientId, clientId);
    return input;
  }
  const carrier =
    nextMetadata === undefined
      ? { ...input, headers }
      : {
          ...cloneCarrierWithBody(input, { ...input.body, client_metadata: nextMetadata }),
          headers,
        };
  appendMutationList(carrier.mutations, "body_shims_applied", ["codex_installation_id_rebound"]);
  recordCodexInstallationId(carrier, installationId, clientId);
  return carrier;
}

function stripNativePassthroughHeader(
  input: NativePassthroughInput,
  headerName: string,
): NativePassthroughInput {
  if (!isNativePassthroughCarrier(input)) return input;
  const nextHeaders = Object.fromEntries(
    Object.entries(input.headers).filter(
      ([name]) => name.toLowerCase() !== headerName.toLowerCase(),
    ),
  );
  if (Object.keys(nextHeaders).length === Object.keys(input.headers).length) return input;
  appendMutationList(input.mutations, "headers_dropped", [headerName.toLowerCase()]);
  return { ...input, headers: nextHeaders };
}

function nativeInputModel(input: NativePassthroughInput): string {
  const body = isNativePassthroughCarrier(input) ? input.body : input;
  return typeof body.model === "string" ? body.model : "";
}

function nativeInputUsesResponsesLite(
  input: NativePassthroughInput,
  modelInfo: CodexModelInfo | undefined,
): boolean {
  if (modelInfo?.use_responses_lite === true) return true;
  if (isNativePassthroughCarrier(input)) {
    if (hasHeader(input.headers, RESPONSES_LITE_HEADER, "true")) return true;
    return bodyUsesResponsesLite(input.body);
  }
  return bodyUsesResponsesLite(input);
}

function stripResponsesLiteImageDetails(input: unknown[]): unknown[] {
  return input.map((item) => {
    if (!isRecord(item)) return item;
    const field =
      (item.type === undefined || item.type === "message") &&
      ["user", "assistant", "system", "developer"].includes(String(item.role))
        ? "content"
        : item.type === "function_call_output" || item.type === "custom_tool_call_output"
          ? "output"
          : null;
    const parts = field === null ? null : item[field];
    if (
      field === null ||
      !Array.isArray(parts) ||
      !parts.some(
        (part) => isRecord(part) && part.type === "input_image" && part.detail !== undefined,
      )
    )
      return item;
    return {
      ...item,
      [field]: parts.map((part: unknown) => {
        if (!isRecord(part) || part.type !== "input_image" || part.detail === undefined)
          return part;
        const { detail: _detail, ...image } = part;
        return image;
      }),
    };
  });
}

function canonicalizeCodexNativeInput(
  input: NativePassthroughInput,
  modelInfo: CodexModelInfo | undefined,
  forceStore: boolean,
): NativePassthroughInput {
  const body = isNativePassthroughCarrier(input) ? input.body : input;
  const useResponsesLite = nativeInputUsesResponsesLite(input, modelInfo);
  const next: Record<string, unknown> = {
    ...body,
    model: typeof body.model === "string" ? resolveOpenAICodexModelAlias(body.model) : body.model,
    ...(forceStore ? { store: false } : {}),
  };
  if (!forceStore) delete next.store;
  const sourceInput = body.input;
  let originalInput = Array.isArray(sourceInput) ? sourceInput : [];
  if (Array.isArray(sourceInput)) {
    originalInput = stripForeignEncryptedReasoningItems(originalInput).input as unknown[];
    next.input = originalInput;
  }

  if (useResponsesLite) {
    // Lite rebuilds input as items, including on incremental turns. Preserve
    // the full user string (which can already contain a gateway reminder).
    if (typeof sourceInput === "string") {
      originalInput = [
        { type: "message", role: "user", content: [{ type: "input_text", text: sourceInput }] },
      ];
    }
    if (isRecord(next.reasoning)) {
      if (next.reasoning.context !== "all_turns")
        next.reasoning = { ...next.reasoning, context: "all_turns" };
    } else if (forceStore && next.reasoning === undefined)
      next.reasoning = { context: "all_turns" };
    // Lite rejects non-empty reasoning `content` (max length 0). OpenAI items
    // keep their `gAAAAA` blob and drop content; leftover DeepSeek plaintext
    // is folded into `summary` so mixed history is not deleted.
    originalInput = originalInput.map((item) => {
      if (!isRecord(item) || item.type !== "reasoning" || !hasNonEmptyArray(item.content)) {
        return item;
      }
      if (isOpenAIEncryptedContent(item.encrypted_content)) {
        return { ...item, content: [] };
      }
      return foldReasoningTextIntoLiteSummary(item);
    });
    const isIncrementalContinuation =
      typeof body.previous_response_id === "string" && body.previous_response_id.length > 0;
    if (isIncrementalContinuation) {
      // Codex WebSocket v2 already compressed this request against the previous
      // response. Re-inserting the Lite prefix here corrupts the delta
      // (`additional_tools` must only appear in the full request baseline).
      next.input = stripResponsesLiteImageDetails(originalInput);
      next.parallel_tool_calls = false;
      return finish();
    }
    const first = originalInput[0];
    const alreadyHasAdditionalTools = isRecord(first) && first.type === "additional_tools";
    const tools = Array.isArray(body.tools)
      ? body.tools
      : alreadyHasAdditionalTools && Array.isArray(first.tools)
        ? first.tools
        : [];
    const liteInput = alreadyHasAdditionalTools
      ? [...originalInput]
      : [{ type: "additional_tools", role: "developer", tools }, ...originalInput];
    const instructions =
      typeof body.instructions === "string" && body.instructions.length > 0
        ? body.instructions
        : "";
    if (instructions.length > 0) {
      liteInput.splice(alreadyHasAdditionalTools ? 1 : 1, 0, {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: instructions }],
      });
    }
    next.input = stripResponsesLiteImageDetails(liteInput);
    next.parallel_tool_calls = false;
    delete next.instructions;
    delete next.tools;
  } else {
    const first = originalInput[0];
    if (isRecord(first) && first.type === "additional_tools") {
      const remaining = originalInput.slice(1);
      if (!Array.isArray(next.tools) && Array.isArray(first.tools)) next.tools = first.tools;
      const developer = remaining[0];
      if (
        (typeof next.instructions !== "string" || next.instructions.length === 0) &&
        isRecord(developer) &&
        developer.role === "developer"
      ) {
        const text = plainText(developer.content);
        if (text.length > 0) {
          next.instructions = text;
          remaining.shift();
        }
      }
      next.input = remaining;
    }
    if (next.instructions === "") delete next.instructions;
    if (modelInfo?.supports_parallel_tool_calls === false) next.parallel_tool_calls = false;
  }

  return finish();

  function finish(): NativePassthroughInput {
    // All rewrites are copy-on-write. Lite also reassembles the array when
    // its items are unchanged. Keep the original bytes in that case.
    const items = next.input;
    if (
      Array.isArray(sourceInput) &&
      Array.isArray(items) &&
      items !== sourceInput &&
      sourceInput.length === items.length &&
      items.every((item, index) => item === sourceInput[index])
    ) {
      next.input = sourceInput;
    }
    if (
      Object.keys(next).every((key) => next[key] === body[key]) &&
      Object.keys(body).every((key) => body[key] === next[key])
    )
      return input;
    if (!isNativePassthroughCarrier(input)) return next;
    const carrier = cloneCarrierWithBody(input, next);
    appendMutationList(carrier.mutations, "body_shims_applied", [
      "codex_native_request_canonicalized",
    ]);
    return carrier;
  }
}

export const CodexImageControllerModelSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .default("gpt-6-luna");
const CODEX_IMAGE_INSTRUCTIONS = "Use the user's image prompt exactly as provided.";
const CODEX_IMAGE_STRING_TOOL_FIELDS = [
  "size",
  "quality",
  "background",
  "output_format",
  "moderation",
  "style",
] as const;
const CODEX_IMAGE_NUMBER_TOOL_FIELDS = ["n", "output_compression", "partial_images"] as const;

function imageString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function imagePart(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const imageUrl = imageString(value.image_url) ?? imageString(value.url);
  if (imageUrl) return { type: "input_image", image_url: imageUrl };
  const fileId = imageString(value.file_id);
  return fileId ? { type: "input_image", file_id: fileId } : null;
}

function imageDataUrl(bytes: Uint8Array, contentType: string): string {
  return `data:${contentType || "application/octet-stream"};base64,${Buffer.from(bytes).toString("base64")}`;
}

function codexImageInput(
  req: Record<string, unknown> | ImageEditInput,
  editing: boolean,
): {
  body: Record<string, unknown>;
  images: Record<string, unknown>[];
  mask: Record<string, unknown> | null;
} {
  if (!editing) return { body: req as Record<string, unknown>, images: [], mask: null };
  const edit = req as ImageEditInput;
  if (edit.kind === "json") {
    const images: Record<string, unknown>[] = [];
    const single = imagePart(edit.body.image);
    if (single) images.push(single);
    if (Array.isArray(edit.body.images)) {
      for (const value of edit.body.images) {
        const part = imagePart(value);
        if (part) images.push(part);
      }
    }
    return { body: edit.body, images, mask: imagePart(edit.body.mask) };
  }

  const body: Record<string, unknown> = {};
  const images: Record<string, unknown>[] = [];
  let mask: Record<string, unknown> | null = null;
  for (const field of edit.fields) {
    if (!("filename" in field)) {
      body[field.name] = field.value;
      if (field.name === "image" || field.name === "image[]") {
        images.push({ type: "input_image", image_url: field.value });
      } else if (field.name === "mask") {
        mask = { type: "input_image", image_url: field.value };
      }
      continue;
    }
    const part = {
      type: "input_image",
      image_url: imageDataUrl(field.value, field.contentType),
    };
    if (field.name === "image" || field.name === "image[]") images.push(part);
    else if (field.name === "mask") mask = part;
  }
  return { body, images, mask };
}

function buildCodexImageRequest(
  action: "generate" | "edit",
  input: ReturnType<typeof codexImageInput>,
  controllerModel: string,
): { body: Record<string, unknown>; responseFormat: string; native: boolean } {
  const prompt = imageString(input.body.prompt) ?? "";
  const tool: Record<string, unknown> = {
    type: "image_generation",
    action,
    model: imageString(input.body.model) ?? "gpt-image-2",
  };
  for (const field of CODEX_IMAGE_STRING_TOOL_FIELDS) {
    const value = imageString(input.body[field]);
    if (value) tool[field] = value;
  }
  for (const field of CODEX_IMAGE_NUMBER_TOOL_FIELDS) {
    const raw = input.body[field];
    const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
    if (field === "n" && value === 1) continue;
    if (Number.isFinite(value)) tool[field] = value;
  }
  // Select the transport before sending. The standalone Images API takes the
  // image model directly and accepts inline/file references without input_image.
  // Preserve Responses-only mask support without ever replaying an image write.
  if (!input.mask && tool.model === "gpt-image-2") {
    const { type: _type, action: _action, ...options } = tool;
    const body: Record<string, unknown> = { ...options, prompt };
    if (action === "edit") body.images = input.images.map(({ type: _type, ...image }) => image);
    return {
      native: true,
      body,
      responseFormat: imageString(input.body.response_format) ?? "b64_json",
    };
  }
  if (input.mask) {
    const { type: _type, ...mask } = input.mask;
    tool.input_image_mask = mask;
  }
  return {
    native: false,
    responseFormat: imageString(input.body.response_format) ?? "b64_json",
    body: {
      model: controllerModel,
      instructions: CODEX_IMAGE_INSTRUCTIONS,
      input: [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: prompt }, ...input.images],
        },
      ],
      tools: [tool],
      tool_choice: { type: "image_generation" },
      reasoning: { effort: "medium", summary: "auto" },
      parallel_tool_calls: true,
      include: ["reasoning.encrypted_content"],
      store: false,
      stream: true,
    },
  };
}

function codexImageData(result: Record<string, unknown>, responseFormat: string) {
  const b64 = imageString(result.result);
  if (!b64) return null;
  const item: Record<string, unknown> =
    responseFormat === "url"
      ? {
          url: `data:image/${imageString(result.output_format) === "jpg" ? "jpeg" : (imageString(result.output_format) ?? "png")};base64,${b64}`,
        }
      : { b64_json: b64 };
  const revisedPrompt = imageString(result.revised_prompt);
  if (revisedPrompt) item.revised_prompt = revisedPrompt;
  return item;
}

async function readCodexImageResponse(
  response: Response,
  responseFormat: string,
  idleMs: number,
  workAdmission: ResponseWorkAdmission,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  let data: Record<string, unknown>[] = [];
  let created = Math.floor(Date.now() / 1_000);
  let usage: Record<string, unknown> | undefined;
  let completed = false;
  const append = (value: unknown, target: Record<string, unknown>[]): void => {
    if (!isRecord(value)) return;
    const result = imageString(value.result);
    if (!result) return;
    const item = codexImageData(value, responseFormat);
    if (!item) return;
    target.push(item);
  };

  for await (const event of readResponsesEvents(response, idleMs, workAdmission, signal)) {
    if (
      event.type === "error" ||
      event.type === "response.failed" ||
      event.type === "response.incomplete"
    ) {
      throw responseEventError(event);
    }
    if (event.type === "response.output_item.done") {
      const item: Record<string, unknown>[] = [];
      append(event.item, item);
      data.push(...item);
    }
    if (event.type !== "response.completed") continue;
    const final = isRecord(event.response) ? event.response : {};
    if (typeof final.created_at === "number" && final.created_at > 0) created = final.created_at;
    if (Array.isArray(final.output)) {
      const completedData: Record<string, unknown>[] = [];
      for (const value of final.output) append(value, completedData);
      // The completed response is authoritative when present. Do not deduplicate
      // by base64 payload: two valid generated images may intentionally be identical.
      if (completedData.length > 0) data = completedData;
    }
    const toolUsage = isRecord(final.tool_usage) ? final.tool_usage : {};
    if (isRecord(toolUsage.image_gen)) usage = toolUsage.image_gen;
    completed = true;
    break;
  }
  if (!completed)
    throw new UpstreamError("upstream_error", "image stream closed before completion");
  if (data.length === 0) throw new UpstreamError("upstream_error", "image tool returned no image");
  return { created, data, ...(usage ? { usage } : {}) };
}

export function createCodexResponsesClient(deps: CodexResponsesClientDeps): ProviderClient {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const cfg = deps.config;
  const imageControllerModel = CodexImageControllerModelSchema.parse(cfg.imageControllerModel);
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const autoCompactRequestBytes = Math.max(
    1,
    Math.floor(deps.autoCompactRequestBytes ?? DEFAULT_CODEX_AUTO_COMPACT_REQUEST_BYTES),
  );
  // baseUrl may or may not already end in /responses (mirror openclaw normalize).
  const url = cfg.baseUrl.endsWith("/responses")
    ? cfg.baseUrl
    : `${cfg.baseUrl.replace(/\/$/, "")}/responses`;
  const compactUrl = `${url}/compact`;
  const turnStates = new Map<string, string>();
  const websocketMetadataFired = new WeakSet<CodexResponsesWebSocketConnection>();
  const websocketHttpFallbackSessions = new Set<string>();
  const responseWebsocketSessions = new Map<
    string,
    { sessionId: string; liteToolsDigest?: string }
  >();
  const recoveryHistory = new Map<string, CodexRecoveryHistory>();
  const websocketSessions = new Map<
    string,
    {
      connection: Promise<CodexResponsesWebSocketConnection>;
      tail: Promise<void>;
    }
  >();

  if (cfg.getAuthHeader === undefined) {
    throw new Error("codex responses client requires `getAuthHeader`");
  }
  const getAuthHeader = cfg.getAuthHeader;

  function nativeHeader(input: NativePassthroughInput, name: string): string | undefined {
    if (!isNativePassthroughCarrier(input)) return undefined;
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(input.headers)) {
      if (key.toLowerCase() !== target) continue;
      const normalized = Array.isArray(value) ? value.join(", ") : value;
      return normalized.length > 0 ? normalized : undefined;
    }
    return undefined;
  }

  function rememberTurnState(turnKey: string | undefined, state: string | undefined): void {
    if (!turnKey || !state || turnStates.has(turnKey)) return;
    if (turnStates.size >= MAX_CODEX_TURN_STATES) {
      const oldest = turnStates.keys().next().value;
      if (oldest !== undefined) turnStates.delete(oldest);
    }
    turnStates.set(turnKey, state);
  }

  async function resolveModelInfo(model: string): Promise<CodexModelInfo | undefined> {
    if (!cfg.resolveModelInfo || model.length === 0) return undefined;
    try {
      return await cfg.resolveModelInfo(model);
    } catch {
      return undefined;
    }
  }

  async function headers(
    useResponsesLite: boolean,
    accept: "application/json" | "text/event-stream",
  ): Promise<Record<string, string>> {
    const auth = await getAuthHeader();
    const token = auth.replace(/^Bearer /, "");
    const persistedIdentity = cfg.getAccountIdentity?.() ?? {};
    const accountId = persistedIdentity.accountId ?? codexAccountIdFromToken(token);
    const isFedramp = persistedIdentity.isFedramp ?? cfg.isFedramp;
    const h: Record<string, string> = {
      "Content-Type": "application/json",
      accept,
      Authorization: `Bearer ${token}`,
      originator: ORIGINATOR,
      "User-Agent": codexUserAgent(cfg.userAgent),
      version: codexVersion(cfg.userAgent),
      ...(accountId.length > 0 ? { "chatgpt-account-id": accountId } : {}),
      ...(isFedramp === true ? { "X-OpenAI-Fedramp": "true" } : {}),
      ...(useResponsesLite ? { [RESPONSES_LITE_HEADER]: "true" } : {}),
    };
    if (cfg.sessionId) {
      h["session-id"] = cfg.sessionId;
    }
    if (cfg.threadId) {
      h["thread-id"] = cfg.threadId;
      h["x-client-request-id"] = cfg.threadId;
    }
    return h;
  }

  function scrub(raw: unknown): unknown {
    if (raw === null) return raw;
    const secrets = cfg.currentSecrets ? cfg.currentSecrets() : [];
    const replace = (value: string): { value: string; changed: boolean } => {
      let v = value;
      let changed = false;
      for (const s of secrets) {
        if (s.length < 4) continue;
        if (v.includes(s)) {
          v = v.split(s).join("[redacted]");
          changed = true;
        }
      }
      return { value: v, changed };
    };
    if (typeof raw === "string") return replace(raw).value;
    if (typeof raw !== "object") return raw;
    const { value, changed } = replace(JSON.stringify(raw));
    return changed ? JSON.parse(value) : raw;
  }

  function outboundAudit(
    headers: Record<string, string>,
    transport: OutboundRequestAudit["transport"],
    endpoint: OutboundRequestAudit["endpoint"],
    reset = false,
  ): OutboundRequestAudit {
    const h = new Headers(headers);
    const safe = (value: string | null): string | null => {
      if (value === null) return null;
      return String(scrub(value))
        .replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_.-]{30,}/gi, "[redacted]")
        .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
        .slice(0, 512);
    };
    const session = h.get("session-id");
    return {
      transport,
      endpoint,
      observed_at_ms: Date.now(),
      user_agent: safe(h.get("user-agent")),
      version: safe(h.get("version")),
      originator: safe(h.get("originator")),
      account_ref: safe(cfg.installationId ?? null),
      auth_scheme: h.has("authorization")
        ? /^Bearer /i.test(h.get("authorization") ?? "")
          ? "bearer"
          : "other"
        : "absent",
      account_header_present: h.has("chatgpt-account-id"),
      session_source:
        session === null ? "absent" : session === cfg.sessionId ? "account" : "client",
      thread_id_present: h.has("thread-id"),
      turn_state_present: h.has(CODEX_TURN_STATE_HEADER),
      installation_id_present: h.has(CODEX_INSTALLATION_ID_HEADER),
      turn_state_reset: reset,
    };
  }

  function publishOutboundAudit(
    callback: ProviderCallOptions["onOutboundRequest"],
    audit: OutboundRequestAudit,
  ): void {
    try {
      callback?.(audit);
    } catch {
      /* Observability must not affect upstream execution. */
    }
  }

  const websocketAudits = new WeakMap<CodexResponsesWebSocketConnection, OutboundRequestAudit>();

  type RequestTimeout = ReturnType<typeof withTimeout>;
  interface CodexHttpResponse {
    response: Response;
    bodyTimeout?: RequestTimeout;
    turnKey?: string;
  }

  async function prepareRequest(
    input: NativePassthroughInput,
    modelInfo: CodexModelInfo | undefined,
    accept: "application/json" | "text/event-stream",
    forceStore: boolean,
    resetTurnState = false,
  ): Promise<{
    prepared: PreparedNativePassthroughRequest;
    turnKey: string | undefined;
  }> {
    const environmentInput = await applyEnvironmentTimezone(input, deps.resolveEnvironmentTimezone);
    const canonicalInput = canonicalizeCodexNativeInput(environmentInput, modelInfo, forceStore);
    const tieredInput = withCodexServiceTier(canonicalInput, cfg.fastMode === true, modelInfo);
    const boundInput = withCodexInstallationId(tieredInput, cfg.installationId);
    const wireInput = stripNativePassthroughHeader(
      resetTurnState
        ? stripNativePassthroughHeader(boundInput, CODEX_TURN_STATE_HEADER)
        : boundInput,
      "openai-beta",
    );
    const useResponsesLite = nativeInputUsesResponsesLite(wireInput, modelInfo);
    const turnKey = nativeHeader(input, CODEX_TURN_METADATA_HEADER);
    const explicitTurnState = resetTurnState
      ? undefined
      : nativeHeader(input, CODEX_TURN_STATE_HEADER);
    rememberTurnState(turnKey, explicitTurnState);
    const providerHeaders = await headers(useResponsesLite, accept);
    const turnState =
      explicitTurnState ?? (!resetTurnState && turnKey ? turnStates.get(turnKey) : undefined);
    if (turnState) providerHeaders[CODEX_TURN_STATE_HEADER] = turnState;
    const prepared = prepareNativePassthroughRequest(wireInput, providerHeaders, {
      forwardCodexMetadata: true,
      mergeHeaders: ["x-codex-beta-features"],
      // The gateway's Codex runtime owns client identity on every send/retry.
      // Caller identity remains available to ingress policy; session state stays intact.
      preserveClientHeaders: [
        "accept",
        "accept-language",
        "session-id",
        "thread-id",
        "x-client-request-id",
        "x-codex-beta-features",
        "x-codex-installation-id",
        CODEX_TURN_METADATA_HEADER,
        "x-codex-turn-state",
      ],
    });
    if (
      isNativePassthroughCarrier(input) &&
      prepared.carrier !== null &&
      prepared.carrier !== input
    ) {
      Object.assign(input.mutations, prepared.carrier.mutations);
    }
    return { prepared, turnKey };
  }

  async function request(
    input: NativePassthroughInput,
    modelInfo: CodexModelInfo | undefined,
    init: {
      endpoint: string;
      imageEndpoint?: "images/generations" | "images/edits";
      accept: "application/json" | "text/event-stream";
      signal?: AbortSignal;
      overloadRetry?: ProviderCallOptions["overloadRetry"];
      capture?: (wireBody: string) => void;
      onOutboundRequest?: ProviderCallOptions["onOutboundRequest"];
      timeoutThroughBody?: boolean;
      retry?: boolean;
      outcomeUnknownOnTransport?: boolean;
      resetCodexTurnState?: boolean;
    },
  ): Promise<CodexHttpResponse> {
    const { prepared, turnKey } = init.imageEndpoint
      ? {
          prepared: {
            headers: await headers(false, "application/json"),
            bodyText: JSON.stringify(input),
          },
          turnKey: undefined,
        }
      : await prepareRequest(
          input,
          modelInfo,
          init.accept,
          init.endpoint !== compactUrl,
          init.resetCodexTurnState,
        );
    // The exact Responses-native bytes POSTed upstream (translate path: OpenAI→Responses
    // re-serialization; native passthrough: verbatim, model patched) — surfaced for capture.
    init.capture?.(prepared.bodyText);
    // A timeout becomes a non-transient UpstreamError and a client abort rethrows as-is.
    // Do not retry a thrown fetch: no response headers does not prove the POST was not
    // accepted upstream, so replaying it can duplicate inference, tools, or billing.
    try {
      // An overloaded 529/503 answer is an explicit rejection, so it is safe to re-issue
      // the same body after a pause. A discarded attempt's deferred body-timeout timer is
      // released explicitly.
      const send = async (): Promise<CodexHttpResponse> => {
        const t = withTimeout(timeoutMs, init.signal);
        try {
          publishOutboundAudit(
            init.onOutboundRequest,
            outboundAudit(
              prepared.headers,
              "http",
              init.imageEndpoint ?? (init.endpoint === compactUrl ? "compact" : "responses"),
              init.resetCodexTurnState,
            ),
          );
          const response = await doFetch(init.endpoint, {
            method: "POST",
            headers: prepared.headers,
            body: prepared.bodyText,
            signal: t.signal,
          });
          if (init.timeoutThroughBody === true) return { response, bodyTimeout: t, turnKey };
          return { response, turnKey };
        } catch (err) {
          if (t.isTimeout() && !t.isExternalAbort()) {
            throw new UpstreamError("timeout", "upstream request timed out");
          }
          throw err;
        } finally {
          if (init.timeoutThroughBody !== true) t.cleanup();
        }
      };
      if (init.retry === false) return await send();
      return await withOverloadRetry(send, {
        signal: init.signal,
        budget: init.overloadRetry,
        pick: (value) => value.response,
        release: (value) => value.bodyTimeout?.cleanup(),
      });
    } catch (error) {
      // An external abort is client-owned even when fetch happens to surface a
      // transport-shaped TypeError.
      if (init.signal?.aborted) throw error;
      if (isPreConnectError(error)) throw upstreamTransportError(error, scrub);
      if (
        init.outcomeUnknownOnTransport === true &&
        error instanceof UpstreamError &&
        error.errorClass === "timeout"
      ) {
        throw httpResponseOutcomeUnknown(error);
      }
      if (!isFetchTransportError(error)) throw error;
      const transport = upstreamTransportError(error, scrub);
      if (init.outcomeUnknownOnTransport !== true) throw transport;
      throw httpResponseOutcomeUnknown(transport);
    }
  }

  async function consumeUnaryBody<T>(
    result: CodexHttpResponse,
    consume: (text: string) => T | Promise<T>,
    maxBytes = 0,
  ): Promise<T> {
    try {
      return await consumeResponseTextWithinBudget(
        result.response,
        maxBytes,
        consume,
        deps.responseWorkAdmission ?? runtimeResponseWorkAdmission(),
      );
    } catch (err) {
      if (result.bodyTimeout?.isTimeout() && !result.bodyTimeout.isExternalAbort()) {
        throw new UpstreamError("timeout", "upstream request timed out");
      }
      if (err instanceof ResponseBodyTooLargeError) {
        throw responseBodyTooLargeUpstreamError(err);
      }
      if (err instanceof ResponseWorkCapacityError) {
        throw responseWorkCapacityUpstreamError(err);
      }
      throw err;
    } finally {
      if (result.bodyTimeout !== undefined) {
        result.bodyTimeout.cleanup();
      }
    }
  }

  async function readUnaryJson(result: CodexHttpResponse): Promise<Record<string, unknown>> {
    return await consumeUnaryBody(result, (text) => JSON.parse(text) as Record<string, unknown>);
  }

  function fireMetadataHook(
    hook: ((headers: Headers) => void) | undefined,
    headers: Headers,
  ): void {
    if (!hook) return;
    try {
      hook(headers);
    } catch {
      /* fail-open: response metadata never breaks the served request */
    }
  }

  // Scrape the upstream rate-limit window headers (providers page Tier 3) the moment
  // the response resolves — headers are available before any SSE chunk is read, so
  // this never buffers or perturbs the streamed body (Principle 8). Fail-open: a
  // throwing hook is swallowed (a quota-scrape must never break a served request).
  function fireResponseMeta(res: Response, onResponseMeta?: (headers: Headers) => void): void {
    fireResponseMetaHeaders(res.headers, onResponseMeta);
  }

  function fireResponseMetaHeaders(
    responseHeaders: Headers,
    onResponseMeta?: (headers: Headers) => void,
  ): void {
    fireMetadataHook(cfg.onResponseMeta, responseHeaders);
    fireMetadataHook(onResponseMeta, responseHeaders);
    const modelsEtag = responseHeaders.get("X-Models-Etag");
    if (cfg.onModelsEtag && modelsEtag) {
      try {
        cfg.onModelsEtag(modelsEtag);
      } catch {
        /* fail-open: catalog invalidation never breaks the served request */
      }
    }
  }

  function captureTurnState(result: CodexHttpResponse, reset = false): void {
    const state = result.response.headers.get(CODEX_TURN_STATE_HEADER) ?? undefined;
    if (reset && result.turnKey) turnStates.delete(result.turnKey);
    rememberTurnState(result.turnKey, state);
  }

  async function requestWithRetry(
    body: NativePassthroughInput,
    modelInfo: CodexModelInfo | undefined,
    init: {
      endpoint?: string;
      accept?: "application/json" | "text/event-stream";
      signal?: AbortSignal;
      overloadRetry?: ProviderCallOptions["overloadRetry"];
      capture?: (wireBody: string) => void;
      onOutboundRequest?: ProviderCallOptions["onOutboundRequest"];
      onResponseMeta?: (headers: Headers) => void;
      timeoutThroughBody?: boolean;
      resetCodexTurnState?: boolean;
    },
  ): Promise<CodexHttpResponse> {
    const requestInit = {
      endpoint: init.endpoint ?? url,
      accept: init.accept ?? "text/event-stream",
      signal: init.signal,
      overloadRetry: init.overloadRetry ?? { attempt: 0 },
      capture: init.capture,
      onOutboundRequest: init.onOutboundRequest,
      timeoutThroughBody: init.timeoutThroughBody,
      outcomeUnknownOnTransport: true,
      resetCodexTurnState: init.resetCodexTurnState,
    };
    const first = await request(body, modelInfo, requestInit);
    if (first.response.status === 401 && cfg.onUnauthorized !== undefined) {
      await first.response.body?.cancel().catch(() => {});
      first.bodyTimeout?.cleanup();
      cfg.onUnauthorized();
      const retried = await request(body, modelInfo, requestInit);
      captureTurnState(retried, init.resetCodexTurnState);
      fireResponseMeta(retried.response, init.onResponseMeta);
      return retried;
    }
    captureTurnState(first, init.resetCodexTurnState);
    fireResponseMeta(first.response, init.onResponseMeta);
    return first;
  }

  function codexErrorHeaders(headers: Headers): Record<string, string> {
    const selected: Record<string, string> = {};
    for (const [name, value] of headers) {
      const lower = name.toLowerCase();
      if (
        lower.startsWith("x-codex-") ||
        lower === "retry-after" ||
        lower === "x-request-id" ||
        lower === "x-oai-request-id" ||
        lower === "cf-ray"
      ) {
        selected[lower] = value;
      }
    }
    return selected;
  }

  async function errorFromResponse(result: CodexHttpResponse): Promise<UpstreamError> {
    let providerRaw: unknown = null;
    try {
      providerRaw = await consumeUnaryBody(
        result,
        (text) => {
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            raw = text;
          }
          return scrub(raw);
        },
        UPSTREAM_ERROR_BODY_MAX_BYTES,
      );
    } catch (err) {
      if (err instanceof UpstreamError && err.errorClass === "timeout") throw err;
      if (err instanceof UpstreamError) providerRaw = err.providerRaw;
    }
    const scrubbedBody = providerRaw;
    const selectedHeaders =
      result.response.status === 429 ? codexErrorHeaders(result.response.headers) : {};
    const structuredRaw =
      Object.keys(selectedHeaders).length > 0
        ? { body: scrubbedBody, headers: scrub(selectedHeaders) }
        : scrubbedBody;
    return new UpstreamError(
      "upstream_error",
      `upstream returned ${result.response.status}`,
      structuredRaw,
      result.response.status,
      scrub(safeUpstreamHeaders(result.response.headers)) as Record<string, string>,
    );
  }

  function inputWithBody(
    input: NativePassthroughInput,
    body: Record<string, unknown>,
  ): NativePassthroughInput {
    return isNativePassthroughCarrier(input) ? cloneCarrierWithBody(input, body) : body;
  }

  function compactRequestBody(body: Record<string, unknown>): Record<string, unknown> {
    const compact: Record<string, unknown> = {};
    for (const key of [
      "model",
      "input",
      "instructions",
      "parallel_tool_calls",
      "reasoning",
      "prompt_cache_key",
    ]) {
      if (body[key] !== undefined) compact[key] = body[key];
    }
    return compact;
  }

  function compactedResponseBody(
    body: Record<string, unknown>,
    output: unknown[],
  ): Record<string, unknown> {
    const input = Array.isArray(body.input) ? body.input : [];
    const prefix = input[0];
    const outputStartsWithTools = isRecord(output[0]) && output[0].type === "additional_tools";
    return {
      ...body,
      input:
        isRecord(prefix) && prefix.type === "additional_tools" && !outputStartsWithTools
          ? [prefix, ...output]
          : output,
    };
  }

  async function prepareOversizedNativeStreamRequest(
    input: NativePassthroughInput,
    modelInfo: CodexModelInfo | undefined,
    opts: ProviderCallOptions | undefined,
  ): Promise<{
    input: NativePassthroughInput;
    prepared: PreparedNativePassthroughRequest;
    turnKey: string | undefined;
  }> {
    let currentInput = input;
    let current = await prepareRequest(currentInput, modelInfo, "text/event-stream", true);
    let currentBytes = Buffer.byteLength(current.prepared.bodyText);
    if (currentBytes <= autoCompactRequestBytes) return { input: currentInput, ...current };

    const optimized = await optimizeCodexInlineImages(current.prepared.body, {
      ...(deps.responseWorkAdmission ? { admission: deps.responseWorkAdmission } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    });
    if (optimized.optimizedImages > 0 && isRecord(optimized.value)) {
      if (isNativePassthroughCarrier(input)) {
        appendMutationList(input.mutations, "body_shims_applied", [
          "codex_oversized_images_optimized",
        ]);
      }
      currentInput = inputWithBody(input, optimized.value);
      current = await prepareRequest(currentInput, modelInfo, "text/event-stream", true);
      currentBytes = Buffer.byteLength(current.prepared.bodyText);
      if (currentBytes <= autoCompactRequestBytes) return { input: currentInput, ...current };
    }

    try {
      const compactInput = inputWithBody(currentInput, compactRequestBody(current.prepared.body));
      const result = await requestWithRetry(compactInput, modelInfo, {
        endpoint: compactUrl,
        accept: "application/json",
        signal: opts?.signal,
        capture: opts?.captureUpstream,
        onOutboundRequest: opts?.onOutboundRequest,
        onResponseMeta: opts?.onResponseMeta,
        timeoutThroughBody: true,
      });
      if (!result.response.ok) throw await errorFromResponse(result);
      const compacted = await readUnaryJson(result);
      if (!Array.isArray(compacted.output) || compacted.output.length === 0) {
        return { input: currentInput, ...current };
      }
      const compactedInput = inputWithBody(
        currentInput,
        compactedResponseBody(current.prepared.body, compacted.output),
      );
      const next = await prepareRequest(compactedInput, modelInfo, "text/event-stream", true);
      if (Buffer.byteLength(next.prepared.bodyText) >= currentBytes) {
        return { input: currentInput, ...current };
      }
      if (isNativePassthroughCarrier(input)) {
        appendMutationList(input.mutations, "body_shims_applied", [
          "codex_oversized_request_auto_compacted",
        ]);
      }
      return { input: compactedInput, ...next };
    } catch (error) {
      if (opts?.signal?.aborted) throw opts.signal.reason ?? error;
      return { input: currentInput, ...current };
    }
  }

  async function runCodexImageRequest(
    action: "generate" | "edit",
    input: Record<string, unknown> | ImageEditInput,
    opts?: ProviderCallOptions,
  ): Promise<Record<string, unknown>> {
    const requestBody = buildCodexImageRequest(
      action,
      codexImageInput(input, action === "edit"),
      imageControllerModel,
    );
    if (requestBody.native) {
      const imageEndpoint = action === "edit" ? "images/edits" : "images/generations";
      const result = await request(requestBody.body, undefined, {
        endpoint: url.replace(/responses$/, imageEndpoint),
        imageEndpoint,
        accept: "application/json",
        signal: opts?.signal,
        capture: opts?.captureUpstream,
        onOutboundRequest: opts?.onOutboundRequest,
        retry: false,
        timeoutThroughBody: true,
        outcomeUnknownOnTransport: true,
      });
      fireResponseMeta(result.response, opts?.onResponseMeta);
      if (!result.response.ok) throw await errorFromResponse(result);
      const response = await readUnaryJson(result);
      if (!isRecord(response) || !Array.isArray(response.data) || !response.data.length)
        throw new UpstreamError("upstream_error", "empty Codex image response");
      // Project only public Images fields. Do not expose account or edit state.
      const data = response.data.map((item) => {
        if (!isRecord(item)) throw new UpstreamError("upstream_error", "invalid Codex image item");
        const image = codexImageData(
          {
            result: item.b64_json,
            output_format: response.output_format,
            revised_prompt: item.revised_prompt,
          },
          requestBody.responseFormat,
        );
        if (!image) throw new UpstreamError("upstream_error", "missing Codex image bytes");
        return image;
      });
      return {
        created: response.created ?? Math.floor(Date.now() / 1000),
        data,
        ...(isRecord(response.usage) ? { usage: response.usage } : {}),
      };
    }
    const catalogModelInfo = await resolveModelInfo(imageControllerModel);
    // Hosted image tools require top-level tools + tool_choice. The catalog's
    // text-only Lite dialect moves tools into additional_tools, which the image
    // endpoint rejects. Keep other account model metadata, but use standard Responses.
    const modelInfo = catalogModelInfo
      ? { ...catalogModelInfo, use_responses_lite: false }
      : undefined;
    // A subscription image create/edit is billable and may have succeeded before a
    // disconnect. Deliberately bypass connection, overload, and 401 replay here.
    const result = await request(requestBody.body, modelInfo, {
      endpoint: url,
      accept: "text/event-stream",
      signal: opts?.signal,
      capture: opts?.captureUpstream,
      onOutboundRequest: opts?.onOutboundRequest,
      retry: false,
    });
    captureTurnState(result);
    fireResponseMeta(result.response, opts?.onResponseMeta);
    if (!result.response.ok) throw await errorFromResponse(result);
    return await readCodexImageResponse(
      result.response,
      requestBody.responseFormat,
      timeoutMs,
      deps.responseWorkAdmission ?? runtimeResponseWorkAdmission(),
      opts?.signal,
    );
  }

  function websocketUrl(): string {
    const endpoint = new URL(url);
    if (endpoint.protocol === "https:") endpoint.protocol = "wss:";
    else if (endpoint.protocol === "http:") endpoint.protocol = "ws:";
    else throw new Error(`unsupported Codex Responses websocket protocol: ${endpoint.protocol}`);
    return endpoint.toString();
  }

  function websocketErrorRaw(error: CodexResponsesWebSocketConnectError): unknown {
    let body: unknown = error.body;
    if (error.body.length > 0) {
      try {
        body = JSON.parse(error.body);
      } catch {
        body = error.body;
      }
    } else {
      body = null;
    }
    const selectedHeaders =
      error.status === 429 ? codexErrorHeaders(error.headers) : ({} as Record<string, string>);
    const scrubbedBody = scrub(body);
    return Object.keys(selectedHeaders).length > 0
      ? { body: scrubbedBody, headers: scrub(selectedHeaders) }
      : scrubbedBody;
  }

  function websocketUpstreamError(error: unknown): UpstreamError {
    if (error instanceof UpstreamError) return error;
    if (error instanceof CodexResponsesWebSocketConnectError) {
      return new UpstreamError(
        "upstream_error",
        error.status === null ? error.message : `upstream websocket returned ${error.status}`,
        websocketErrorRaw(error),
        error.status,
        scrub(safeUpstreamHeaders(error.headers)) as Record<string, string>,
      );
    }
    return new UpstreamError(
      "upstream_error",
      error instanceof Error ? error.message : "Codex Responses websocket connection failed",
    );
  }

  async function connectWebSocket(
    prepared: PreparedNativePassthroughRequest,
    signal: AbortSignal | undefined,
    onOutboundRequest: ProviderCallOptions["onOutboundRequest"],
  ): Promise<CodexResponsesWebSocketConnection> {
    const connector = cfg.responsesWebSocketConnector;
    if (!connector) throw new Error("Codex Responses websocket connector is unavailable");
    const connectOnce = async (): Promise<CodexResponsesWebSocketConnection> => {
      const connectHeaders: Record<string, string> = {
        ...prepared.headers,
        "openai-beta": RESPONSES_WEBSOCKET_BETA,
      };
      const authorization = await getAuthHeader();
      const token = authorization.replace(/^Bearer /, "");
      const persistedIdentity = cfg.getAccountIdentity?.() ?? {};
      const accountId = persistedIdentity.accountId ?? codexAccountIdFromToken(token);
      connectHeaders.Authorization = `Bearer ${token}`;
      if (accountId.length > 0) connectHeaders["chatgpt-account-id"] = accountId;
      else delete connectHeaders["chatgpt-account-id"];
      delete connectHeaders.accept;
      delete connectHeaders["Content-Type"];
      delete connectHeaders["content-type"];
      const audit = outboundAudit(connectHeaders, "websocket_handshake", "responses");
      publishOutboundAudit(onOutboundRequest, audit);
      const connection = await connector({ url: websocketUrl(), headers: connectHeaders, signal });
      websocketAudits.set(connection, audit);
      return connection;
    };
    const connectWithRetry = async (): Promise<CodexResponsesWebSocketConnection> =>
      await withConnectionRetry(connectOnce, {
        retries: cfg.connectRetries,
        backoffMs: cfg.connectRetryBackoffMs,
        signal,
        shouldRetry: (error) =>
          error instanceof CodexResponsesWebSocketConnectError
            ? error.status === null
            : isTransientConnectionError(error),
      });
    try {
      return await connectWithRetry();
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (
        error instanceof CodexResponsesWebSocketConnectError &&
        error.status === 401 &&
        cfg.onUnauthorized !== undefined
      ) {
        cfg.onUnauthorized();
        try {
          return await connectWithRetry();
        } catch (retryError) {
          if (signal?.aborted) throw signal.reason ?? retryError;
          throw websocketUpstreamError(retryError);
        }
      }
      throw websocketUpstreamError(error);
    }
  }

  function websocketRetryCount(): number {
    const configured = cfg.connectRetries;
    return configured === undefined || !Number.isFinite(configured)
      ? 2
      : Math.max(0, Math.floor(configured));
  }

  async function waitForWebsocketRetry(attempt: number, signal: AbortSignal | undefined) {
    const backoff = cfg.connectRetryBackoffMs ?? [200, 500];
    const delay = backoff[Math.min(attempt, backoff.length - 1)] ?? 0;
    if (delay <= 0) return;
    await new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, delay);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    if (signal?.aborted) throw signal.reason ?? new Error("client aborted");
  }

  function isWebsocketConnectionLimitError(error: UpstreamError): boolean {
    if (!isRecord(error.providerRaw)) return false;
    const nested = isRecord(error.providerRaw.error) ? error.providerRaw.error : {};
    return nested.code === "websocket_connection_limit_reached";
  }

  function isInvalidPreviousResponseIdError(error: UpstreamError): boolean {
    if (
      error.upstreamStatus !== 400 ||
      error.message !== "Invalid `previous_response_id`." ||
      !isRecord(error.providerRaw)
    ) {
      return false;
    }
    const nested = isRecord(error.providerRaw.error) ? error.providerRaw.error : {};
    return nested.type === "invalid_request_error";
  }

  function websocketCloseDetails(
    connection: CodexResponsesWebSocketConnection,
    lifecyclePhase: string,
  ): Record<string, unknown> {
    const close = connection.closeInfo?.();
    return {
      lifecycle_phase: lifecyclePhase,
      ...(close === null || close === undefined
        ? {}
        : { close_code: close.code, close_reason: close.reason }),
    };
  }

  function continuationSessionUnavailable(
    message: string,
    websocket?: Record<string, unknown>,
  ): UpstreamError {
    return new UpstreamError(
      "upstream_error",
      message,
      {
        error: {
          type: "invalid_request_error",
          code: CODEX_RESPONSES_SESSION_UNAVAILABLE_CODE,
          message,
        },
        ...(websocket === undefined ? {} : { websocket }),
      },
      400,
    );
  }

  function responseCreateOutcomeUnknown(
    connection: CodexResponsesWebSocketConnection,
    lifecyclePhase: string,
  ): UpstreamError {
    const message = "upstream websocket closed after response.create was sent";
    return new UpstreamError(
      "upstream_error",
      message,
      {
        error: {
          type: "invalid_request_error",
          code: CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE,
          message,
        },
        websocket: websocketCloseDetails(connection, lifecyclePhase),
      },
      400,
    );
  }

  function websocketSessionId(input: NativePassthroughInput): string | undefined {
    return nativeHeader(input, CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER);
  }

  async function acquireWebSocketSession(
    sessionId: string,
    prepared: PreparedNativePassthroughRequest,
    signal: AbortSignal | undefined,
    onOutboundRequest: ProviderCallOptions["onOutboundRequest"],
  ): Promise<
    | {
        connection: CodexResponsesWebSocketConnection;
        release: () => void;
      }
    | undefined
  > {
    while (!websocketHttpFallbackSessions.has(sessionId)) {
      if (signal?.aborted) throw signal.reason ?? new Error("client aborted");
      let state = websocketSessions.get(sessionId);
      const reused = state !== undefined;
      if (!state) {
        const connection = connectWebSocket(prepared, signal, onOutboundRequest);
        state = { connection, tail: Promise.resolve() };
        websocketSessions.set(sessionId, state);
        connection.catch(() => {
          if (websocketSessions.get(sessionId) === state) websocketSessions.delete(sessionId);
        });
      }
      let release = () => {};
      const previous = state.tail;
      state.tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      if (signal?.aborted) {
        release();
        throw signal.reason ?? new Error("client aborted");
      }
      if (websocketSessions.get(sessionId) !== state) {
        release();
        continue;
      }
      try {
        const connection = await state.connection;
        const audit = websocketAudits.get(connection);
        if (reused && audit)
          publishOutboundAudit(onOutboundRequest, {
            ...audit,
            transport: "websocket_reuse",
            observed_at_ms: Date.now(),
          });
        return { connection, release };
      } catch (error) {
        release();
        throw error;
      }
    }
    return undefined;
  }

  async function closeWebSocketSession(sessionId: string): Promise<void> {
    recoveryHistory.get(sessionId)?.lease.release();
    recoveryHistory.delete(sessionId);
    websocketHttpFallbackSessions.delete(sessionId);
    for (const [responseId, owner] of responseWebsocketSessions) {
      if (owner.sessionId === sessionId) responseWebsocketSessions.delete(responseId);
    }
    const state = websocketSessions.get(sessionId);
    if (!state) return;
    websocketSessions.delete(sessionId);
    try {
      await (await state.connection).close();
    } catch {
      // Session teardown is best-effort; the socket may already be closed.
    }
  }

  type ParsedWebSocketEvent =
    | {
        kind: "frame";
        frame: string;
        preamble: boolean;
        terminal: boolean;
        reusable: boolean;
        responseId: string | null;
        data: Record<string, unknown>;
      }
    | {
        kind: "rate_limits";
        headers: Headers;
      }
    | {
        kind: "error";
        error: UpstreamError;
        headers: Headers;
      };

  function websocketJsonHeaders(value: unknown): Headers {
    const headers = new Headers();
    if (!isRecord(value)) return headers;
    for (const [name, rawValue] of Object.entries(value)) {
      const headerValue =
        typeof rawValue === "string"
          ? rawValue
          : typeof rawValue === "number" && Number.isFinite(rawValue)
            ? String(rawValue)
            : typeof rawValue === "boolean"
              ? String(rawValue)
              : null;
      if (headerValue === null) continue;
      try {
        headers.set(name, headerValue);
      } catch {
        // Malformed server-provided header names/values are ignored like Codex CLI.
      }
    }
    return headers;
  }

  function websocketRateLimitHeaders(event: Record<string, unknown>): Headers {
    const headers = new Headers();
    const rawLimitId =
      typeof event.metered_limit_name === "string"
        ? event.metered_limit_name
        : typeof event.limit_name === "string"
          ? event.limit_name
          : "";
    const normalizedLimitId = rawLimitId.trim().toLowerCase().replaceAll("_", "-");
    const limitId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalizedLimitId)
      ? normalizedLimitId
      : "codex";
    const rateLimits = isRecord(event.rate_limits) ? event.rate_limits : {};

    const appendWindow = (kind: "primary" | "secondary", value: unknown): void => {
      if (!isRecord(value)) return;
      const usedPercent = value.used_percent;
      if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) return;
      const prefix = `x-${limitId}-${kind}`;
      headers.set(`${prefix}-used-percent`, String(usedPercent));
      if (typeof value.window_minutes === "number" && Number.isFinite(value.window_minutes)) {
        headers.set(`${prefix}-window-minutes`, String(value.window_minutes));
      }
      if (typeof value.reset_at === "number" && Number.isFinite(value.reset_at)) {
        headers.set(`${prefix}-reset-at`, String(value.reset_at));
      }
    };

    appendWindow("primary", rateLimits.primary);
    appendWindow("secondary", rateLimits.secondary);

    const credits = isRecord(event.credits) ? event.credits : null;
    if (
      credits &&
      typeof credits.has_credits === "boolean" &&
      typeof credits.unlimited === "boolean"
    ) {
      headers.set("x-codex-credits-has-credits", String(credits.has_credits));
      headers.set("x-codex-credits-unlimited", String(credits.unlimited));
      if (typeof credits.balance === "string") {
        headers.set("x-codex-credits-balance", credits.balance);
      }
    }
    if (typeof event.plan_type === "string" && event.plan_type.trim().length > 0) {
      headers.set("x-codex-plan-type", event.plan_type.trim());
    }
    return headers;
  }

  function websocketWrappedError(
    event: Record<string, unknown>,
  ): { error: UpstreamError; headers: Headers } | null {
    if (event.type !== "error") return null;
    const nestedError = isRecord(event.error) ? event.error : {};
    const message =
      typeof nestedError.message === "string" && nestedError.message.length > 0
        ? nestedError.message
        : typeof event.message === "string" && event.message.length > 0
          ? event.message
          : "Codex Responses websocket error";
    if (nestedError.code === "websocket_connection_limit_reached") {
      return {
        error: new UpstreamError("upstream_error", message, scrub(event)),
        headers: websocketJsonHeaders(event.headers),
      };
    }
    const rawStatus =
      typeof event.status === "number"
        ? event.status
        : typeof event.status_code === "number"
          ? event.status_code
          : null;
    if (
      rawStatus === null ||
      !Number.isInteger(rawStatus) ||
      rawStatus < 100 ||
      rawStatus > 599 ||
      (rawStatus >= 200 && rawStatus < 300)
    ) {
      return null;
    }
    const headers = websocketJsonHeaders(event.headers);
    const selectedHeaders = rawStatus === 429 ? codexErrorHeaders(headers) : {};
    const body = scrub(event);
    const providerRaw =
      Object.keys(selectedHeaders).length > 0 ? { body, headers: scrub(selectedHeaders) } : body;
    return {
      error: new UpstreamError("upstream_error", message, providerRaw, rawStatus, selectedHeaders),
      headers,
    };
  }

  function websocketSseFrame(text: string): ParsedWebSocketEvent {
    let event: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!isRecord(parsed) || typeof parsed.type !== "string") {
        throw new Error("websocket response is not a typed JSON event");
      }
      event = parsed;
    } catch (error) {
      throw new UpstreamError(
        "upstream_error",
        error instanceof Error ? error.message : "invalid Codex Responses websocket event",
      );
    }
    const type = String(event.type);
    if (type === "codex.rate_limits") {
      return {
        kind: "rate_limits",
        headers: websocketRateLimitHeaders(event),
      };
    }
    const wrappedError = websocketWrappedError(event);
    if (wrappedError) {
      return {
        kind: "error",
        ...wrappedError,
      };
    }
    return {
      kind: "frame",
      frame: `event: ${type}\ndata: ${text}\n\n`,
      data: event,
      preamble: type === "response.created" || type === "response.in_progress",
      terminal:
        type === "response.completed" ||
        type === "response.failed" ||
        type === "response.incomplete" ||
        type === "response.cancelled" ||
        type === "error",
      reusable: type === "response.completed" || type === "response.incomplete",
      responseId:
        isRecord(event.response) && typeof event.response.id === "string"
          ? event.response.id
          : null,
    };
  }

  function rememberResponseWebSocketSession(
    responseId: string,
    sessionId: string,
    liteToolsDigest: string | undefined,
  ): void {
    // ponytail: recent branches only; raise this existing turn-state-sized bound if
    // clients prove they legitimately continue responses older than 128 turns.
    if (
      !responseWebsocketSessions.has(responseId) &&
      responseWebsocketSessions.size >= MAX_CODEX_TURN_STATES
    ) {
      const oldest = responseWebsocketSessions.keys().next().value;
      if (oldest !== undefined) responseWebsocketSessions.delete(oldest);
    }
    responseWebsocketSessions.set(responseId, { sessionId, liteToolsDigest });
  }

  return {
    nativeProtocolProfile: "codex_responses",

    async imageGeneration(req, opts) {
      return await runCodexImageRequest("generate", req, opts);
    },

    async imageEdit(req, opts) {
      return await runCodexImageRequest("edit", req, opts);
    },

    async chatCompletion(req, opts) {
      const model = String((req as Record<string, unknown>).model ?? "");
      const modelInfo = await resolveModelInfo(model);
      const result = await requestWithRetry(
        openaiToResponsesRequest(req, { sessionId: cfg.sessionId, modelInfo }),
        modelInfo,
        {
          signal: opts?.signal,
          overloadRetry: opts?.overloadRetry,
          capture: opts?.captureUpstream,
          onOutboundRequest: opts?.onOutboundRequest,
          onResponseMeta: opts?.onResponseMeta,
        },
      );
      if (!result.response.ok) throw await errorFromResponse(result);
      // Codex is stream-only → aggregate the SSE into a single Chat response.
      try {
        return await aggregateResponsesStream(result.response, model, timeoutMs, {
          workAdmission: deps.responseWorkAdmission,
          signal: opts?.signal,
        });
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },

    async *chatCompletionStream(req, opts) {
      opts?.onDiagnosticScrubber?.(scrub);
      const model = String((req as Record<string, unknown>).model ?? "");
      const modelInfo = await resolveModelInfo(model);
      const result = await requestWithRetry(
        openaiToResponsesRequest(req, { sessionId: cfg.sessionId, modelInfo }),
        modelInfo,
        {
          signal: opts?.signal,
          overloadRetry: opts?.overloadRetry,
          capture: opts?.captureUpstream,
          onOutboundRequest: opts?.onOutboundRequest,
          onResponseMeta: opts?.onResponseMeta,
        },
      );
      if (!result.response.ok) throw await errorFromResponse(result);
      try {
        yield* translateResponsesSSE(result.response, model, timeoutMs, {
          workAdmission: deps.responseWorkAdmission,
          signal: opts?.signal,
        });
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },

    // Codex requires SSE even when the downstream requests one native JSON response.
    async nativePassthrough(body, opts) {
      const modelInfo = await resolveModelInfo(nativeInputModel(body));
      let outbound: NativePassthroughInput;
      if (isNativePassthroughCarrier(body)) {
        const carrier =
          body.body.stream === true
            ? body
            : { ...body, body: { ...body.body, stream: true }, raw_body: undefined };
        if (carrier !== body)
          appendMutationList(body.mutations, "body_shims_applied", ["codex_force_stream"]);
        outbound = stripNativePassthroughHeader(carrier, "accept");
      } else {
        outbound = { ...body, stream: true };
      }
      const result = await requestWithRetry(outbound, modelInfo, {
        accept: "text/event-stream",
        signal: opts?.signal,
        overloadRetry: opts?.overloadRetry,
        resetCodexTurnState: opts?.resetCodexTurnState,
        capture: opts?.captureUpstream,
        onOutboundRequest: opts?.onOutboundRequest,
        onResponseMeta: opts?.onResponseMeta,
        timeoutThroughBody: true,
      });
      if (!result.response.ok) throw await errorFromResponse(result);
      try {
        return await aggregateNativeResponsesStream(
          result.response,
          timeoutMs,
          deps.responseWorkAdmission,
          opts?.signal,
          true,
        );
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      } finally {
        result.bodyTimeout?.cleanup();
      }
    },

    // Streaming native passthrough (issue #217, Phase 3). The native body from a STREAMING
    // /v1/responses client ALREADY carries `stream:true`, so it is forwarded VERBATIM — NO
    // `stream:true` injection, NO `openaiToResponsesRequest` translation. The 401-retry /
    // non-2xx error path runs BEFORE the first chunk (same as chatCompletionStream), then
    // the upstream Responses SSE is BYTE-RELAYED unchanged via readResponsesSSERaw — no SSE
    // re-mapping state machine to mangle reasoning.encrypted_content / tools (principle 8).
    async *nativePassthroughStream(body, opts) {
      opts?.onDiagnosticScrubber?.(scrub);
      const reportRecovery = (eligible: boolean, reason?: string) => {
        try {
          opts?.onStreamRecoveryEligibility?.({ eligible, ...(reason ? { reason } : {}) });
        } catch {
          /* telemetry is fail-open */
        }
      };
      if (!opts?.codexBufferedStreamRecovery) reportRecovery(false, "disabled");
      const modelInfo = await resolveModelInfo(nativeInputModel(body));
      const sessionId = websocketSessionId(body);
      const nativeBody = isNativePassthroughCarrier(body) ? body.body : body;
      const previousResponseId = nativeBody.previous_response_id;
      const hasPreviousResponseId =
        typeof previousResponseId === "string" && previousResponseId.trim().length > 0;
      const usingHttpFallback =
        sessionId !== undefined && websocketHttpFallbackSessions.has(sessionId);
      const previous = hasPreviousResponseId
        ? responseWebsocketSessions.get(previousResponseId.trim())
        : undefined;
      let outboundBody = body;
      let preparedRequest:
        | {
            prepared: PreparedNativePassthroughRequest;
            turnKey: string | undefined;
          }
        | undefined;
      if (cfg.responsesWebSocketConnector && sessionId && !hasPreviousResponseId) {
        const guarded = await prepareOversizedNativeStreamRequest(body, modelInfo, opts);
        outboundBody = guarded.input;
        preparedRequest = { prepared: guarded.prepared, turnKey: guarded.turnKey };
      }
      if (
        hasPreviousResponseId &&
        (!cfg.responsesWebSocketConnector ||
          !sessionId ||
          usingHttpFallback ||
          !websocketSessions.has(sessionId) ||
          previous?.sessionId !== sessionId)
      ) {
        if (opts?.codexBufferedStreamRecovery)
          reportRecovery(false, "websocket_session_unavailable");
        throw new CodexResponsesBeforeSendError(
          "previous_response_id cannot be continued because its original websocket session is unavailable; send the full conversation input instead",
          { reason: "websocket_session_unavailable" },
        );
      }
      if (cfg.responsesWebSocketConnector && sessionId && !usingHttpFallback) {
        const { prepared, turnKey } =
          preparedRequest ??
          (await prepareRequest(outboundBody, modelInfo, "text/event-stream", true));
        // Lite stores tools in the baseline additional_tools item. Codex can repeat
        // the same declarations on every delta. Keep only a digest per response so
        // branches inherit the right tools without retaining large schemas.
        const first = Array.isArray(prepared.body.input) ? prepared.body.input[0] : undefined;
        let liteToolsDigest = previous?.liteToolsDigest;
        if (
          !hasPreviousResponseId &&
          isRecord(first) &&
          first.type === "additional_tools" &&
          Array.isArray(first.tools)
        ) {
          liteToolsDigest = hash("sha256", JSON.stringify(first.tools));
        } else if (liteToolsDigest && Array.isArray(prepared.body.tools)) {
          if (hash("sha256", JSON.stringify(prepared.body.tools)) !== liteToolsDigest) {
            throw new CodexResponsesBeforeSendError(
              "Responses Lite tools changed; send the full conversation input instead",
              { reason: "lite_tools_changed" },
            );
          }
          const { tools: _tools, ...delta } = prepared.body;
          prepared.body = delta;
        }
        const maxRetries = websocketRetryCount();
        let retries = 0;
        let retriedInvalidPreviousResponseId = false;
        let replayedResponse = false;
        let replayFailure: UpstreamError | null = null;
        const buffered = opts?.codexBufferedStreamRecovery
          ? createCodexBufferedTurn(
              prepared.body,
              recoveryHistory.get(sessionId),
              deps.responseWorkAdmission ?? runtimeResponseWorkAdmission(),
              (reason) => reportRecovery(false, reason),
            )
          : null;
        if (buffered) reportRecovery(true);
        try {
          while (!websocketHttpFallbackSessions.has(sessionId)) {
            let lease:
              | {
                  connection: CodexResponsesWebSocketConnection;
                  release: () => void;
                }
              | undefined;
            try {
              lease = await acquireWebSocketSession(
                sessionId,
                prepared,
                opts?.signal,
                opts?.onOutboundRequest,
              );
              if (!lease) break;
            } catch (error) {
              if (opts?.signal?.aborted) throw opts.signal.reason ?? error;
              if (replayFailure) throw replayFailure;
              if (
                error instanceof UpstreamError &&
                (error.upstreamStatus === 426 || error.upstreamStatus === null) &&
                !opts?.signal?.aborted
              ) {
                if (hasPreviousResponseId) {
                  throw new CodexResponsesBeforeSendError(
                    "previous_response_id cannot be continued because its original websocket connection failed; send the full conversation input instead",
                    { reason: "websocket_connection_failed" },
                  );
                }
                websocketHttpFallbackSessions.add(sessionId);
                break;
              }
              throw error;
            }

            let retryConnection = false;
            let retryTurn = false;
            let fallbackToHttp = false;
            let sendingRequest = false;
            let outputStarted = false;
            let bufferedOutputObserved = false;
            let receivedAnyFrame = false;
            const preambleFrames: string[] = [];
            const retryBufferedClose = async (error?: unknown): Promise<boolean> => {
              const code = lease.connection.closeInfo?.()?.code;
              if (!buffered) return false;
              const skipReason = !buffered.replaySafe
                ? "unsupported_event"
                : replayedResponse
                  ? "retry_exhausted"
                  : opts?.signal?.aborted
                    ? "aborted"
                    : code !== undefined && ![1000, 1001, 1006].includes(code)
                      ? "close_code_not_retryable"
                      : error !== undefined && (error instanceof UpstreamError || code !== 1006)
                        ? "non_transport_error"
                        : undefined;
              if (skipReason) {
                reportRecovery(false, skipReason);
                return false;
              }
              replayFailure = responseCreateOutcomeUnknown(
                lease.connection,
                "after_send_after_output",
              );
              // This client belongs to one OAuth account; never retry through the pool.
              const fullBody: Record<string, unknown> = { ...prepared.body, input: buffered.input };
              delete fullBody.previous_response_id;
              prepared.body = fullBody;
              await closeWebSocketSession(sessionId);
              buffered.reset();
              replayedResponse = true;
              retryConnection = true;
              try {
                opts?.onStreamRecovery?.({ attempt: 1, reason: "websocket_transport_closed" });
              } catch {
                /* telemetry is fail-open */
              }
              return true;
            };
            const fallbackOversizedRequestToHttp = async (): Promise<boolean> => {
              if (
                replayedResponse ||
                hasPreviousResponseId ||
                receivedAnyFrame ||
                outputStarted ||
                preambleFrames.length > 0 ||
                lease?.connection.closeInfo?.()?.code !== 1009
              ) {
                return false;
              }
              await closeWebSocketSession(sessionId);
              websocketHttpFallbackSessions.add(sessionId);
              fallbackToHttp = true;
              return true;
            };
            try {
              if (!websocketMetadataFired.has(lease.connection)) {
                websocketMetadataFired.add(lease.connection);
                fireResponseMetaHeaders(lease.connection.responseHeaders, opts?.onResponseMeta);
              }
              const turnState =
                lease.connection.responseHeaders.get(CODEX_TURN_STATE_HEADER) ?? undefined;
              rememberTurnState(turnKey, turnState);
              const requestText = JSON.stringify({ type: "response.create", ...prepared.body });
              opts?.captureUpstream?.(requestText);
              sendingRequest = true;
              await lease.connection.send(requestText);
              sendingRequest = false;
              while (true) {
                let received: CodexResponsesWebSocketReceivedMessage | null;
                try {
                  received = await receiveResponsesWebSocketMessage(
                    lease.connection,
                    timeoutMs,
                    opts?.signal,
                  );
                } catch (error) {
                  if (opts?.signal?.aborted) throw opts.signal.reason ?? error;
                  if (await fallbackOversizedRequestToHttp()) break;
                  if (await retryBufferedClose(error)) break;
                  throw responseCreateOutcomeUnknown(
                    lease.connection,
                    outputStarted
                      ? "after_send_after_output"
                      : preambleFrames.length > 0
                        ? "after_send_after_preamble"
                        : "after_send_before_event",
                  );
                }
                if (received === null) {
                  if (await fallbackOversizedRequestToHttp()) break;
                  if (await retryBufferedClose()) break;
                  if (hasPreviousResponseId && !outputStarted && preambleFrames.length === 0) {
                    throw responseCreateOutcomeUnknown(lease.connection, "after_send_before_event");
                  }
                  throw responseCreateOutcomeUnknown(
                    lease.connection,
                    outputStarted
                      ? "after_send_after_output"
                      : preambleFrames.length > 0
                        ? "after_send_after_preamble"
                        : "after_send_before_event",
                  );
                }
                receivedAnyFrame = true;
                try {
                  let event: ParsedWebSocketEvent;
                  try {
                    event = websocketSseFrame(received.text);
                  } catch {
                    if (buffered)
                      throw responseCreateOutcomeUnknown(lease.connection, "unparseable_event");
                    continue;
                  }
                  if (event.kind === "rate_limits") {
                    fireResponseMetaHeaders(event.headers, opts?.onResponseMeta);
                    continue;
                  }
                  if (event.kind === "error") {
                    fireResponseMetaHeaders(event.headers, opts?.onResponseMeta);
                    if (bufferedOutputObserved && isCodexCapacityRejection(event.error)) {
                      throw responseCreateOutcomeUnknown(
                        lease.connection,
                        "after_send_after_output",
                      );
                    }
                    if (replayFailure) throw replayFailure;
                    if (
                      !outputStarted &&
                      hasPreviousResponseId &&
                      !retriedInvalidPreviousResponseId &&
                      isInvalidPreviousResponseIdError(event.error)
                    ) {
                      if (preambleFrames.length > 0 || (buffered?.frames.length ?? 0) > 0) {
                        throw responseCreateOutcomeUnknown(
                          lease.connection,
                          "after_send_after_preamble",
                        );
                      }
                      retriedInvalidPreviousResponseId = true;
                      retryTurn = true;
                      break;
                    }
                    if (isWebsocketConnectionLimitError(event.error)) {
                      if (preambleFrames.length > 0 || (buffered?.frames.length ?? 0) > 0) {
                        throw responseCreateOutcomeUnknown(
                          lease.connection,
                          "after_send_after_preamble",
                        );
                      }
                      await closeWebSocketSession(sessionId);
                      if (hasPreviousResponseId) {
                        throw continuationSessionUnavailable(
                          "previous_response_id cannot be continued because its original websocket cannot accept another turn; send the full conversation input instead",
                        );
                      }
                      if (!outputStarted && retries < maxRetries) {
                        retryConnection = true;
                      } else if (!outputStarted) {
                        websocketHttpFallbackSessions.add(sessionId);
                        fallbackToHttp = true;
                      } else {
                        throw event.error;
                      }
                      break;
                    }
                    await closeWebSocketSession(sessionId);
                    throw event.error;
                  }
                  if (event.responseId !== null) {
                    rememberResponseWebSocketSession(event.responseId, sessionId, liteToolsDigest);
                  }
                  if (buffered) {
                    bufferedOutputObserved ||=
                      preOutputClassifierFor("openai_responses")?.classify(received.text) ===
                      "output";
                    try {
                      buffered.append(event.frame, event.data);
                    } catch (error) {
                      if (error instanceof ResponseWorkCapacityError) {
                        reportRecovery(false, "response_work_capacity_exhausted");
                        throw responseWorkCapacityUpstreamError(error);
                      }
                      throw error;
                    }
                    if (!event.terminal) continue;
                    const snapshot = buffered.snapshot(event.data);
                    recoveryHistory.get(sessionId)?.lease.release();
                    recoveryHistory.delete(sessionId);
                    if (snapshot) {
                      if (recoveryHistory.size >= MAX_CODEX_TURN_STATES) {
                        const oldest = recoveryHistory.keys().next().value;
                        if (oldest !== undefined) {
                          recoveryHistory.get(oldest)?.lease.release();
                          recoveryHistory.delete(oldest);
                        }
                      }
                      recoveryHistory.set(sessionId, snapshot);
                    }
                    if (
                      !event.reusable &&
                      !(!bufferedOutputObserved && isInBandOverloadEvent(event.data))
                    )
                      await closeWebSocketSession(sessionId);
                    yield* buffered.frames;
                    return;
                  }
                  if (!outputStarted && event.preamble && preambleFrames.length < 2) {
                    preambleFrames.push(event.frame);
                    continue;
                  }
                  // An overload before any output leaves the connection usable: keep it so
                  // a same-account retry of a previous_response_id continuation can reuse it.
                  const overloadBeforeOutput = !outputStarted && isInBandOverloadEvent(event.data);
                  if (!outputStarted) {
                    outputStarted = true;
                    yield* preambleFrames;
                  }
                  if (event.terminal && !event.reusable && !overloadBeforeOutput) {
                    await closeWebSocketSession(sessionId);
                  }
                  yield event.frame;
                  if (event.terminal) {
                    return;
                  }
                } finally {
                  received.release();
                }
              }
            } catch (error) {
              if (opts?.signal?.aborted) {
                await closeWebSocketSession(sessionId);
                throw opts.signal.reason ?? error;
              }
              if (replayFailure) {
                await closeWebSocketSession(sessionId);
                throw replayFailure;
              }
              if (error instanceof CodexResponsesWebSocketNotOpenError) {
                const websocket = websocketCloseDetails(lease.connection, "before_send");
                await closeWebSocketSession(sessionId);
                if (hasPreviousResponseId) {
                  throw new CodexResponsesBeforeSendError(
                    "previous_response_id cannot be continued because its websocket closed before send; send the full conversation input instead",
                    { ...websocket, reason: "websocket_closed_before_send" },
                  );
                } else if (retries < maxRetries) {
                  retryConnection = true;
                } else {
                  websocketHttpFallbackSessions.add(sessionId);
                  fallbackToHttp = true;
                }
              } else if (sendingRequest) {
                const outcomeUnknown = responseCreateOutcomeUnknown(
                  lease.connection,
                  "send_callback_error",
                );
                await closeWebSocketSession(sessionId);
                throw outcomeUnknown;
              } else {
                await closeWebSocketSession(sessionId);
                throw error;
              }
            } finally {
              lease.release();
            }
            if (retryTurn) {
              await waitForWebsocketRetry(0, opts?.signal);
              continue;
            }
            if (fallbackToHttp) break;
            if (retryConnection) {
              await waitForWebsocketRetry(retries, opts?.signal);
              retries += 1;
              continue;
            }
            break;
          }
          if (replayFailure) throw replayFailure;
        } finally {
          buffered?.release();
        }
      }
      if (opts?.codexBufferedStreamRecovery) reportRecovery(false, "http_transport");
      const result = await requestWithRetry(outboundBody, modelInfo, {
        signal: opts?.signal,
        overloadRetry: opts?.overloadRetry,
        resetCodexTurnState: opts?.resetCodexTurnState,
        capture: opts?.captureUpstream,
        onOutboundRequest: opts?.onOutboundRequest,
        onResponseMeta: opts?.onResponseMeta,
      });
      if (!result.response.ok) throw await errorFromResponse(result);
      try {
        yield* readResponsesSSERaw(
          result.response,
          timeoutMs,
          deps.responseWorkAdmission ?? runtimeResponseWorkAdmission(),
        );
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },

    closeResponsesWebSocketSession: closeWebSocketSession,

    async responsesCompact(body, opts) {
      const modelInfo = await resolveModelInfo(nativeInputModel(body));
      const result = await requestWithRetry(body, modelInfo, {
        endpoint: compactUrl,
        accept: "application/json",
        signal: opts?.signal,
        overloadRetry: opts?.overloadRetry,
        capture: opts?.captureUpstream,
        onOutboundRequest: opts?.onOutboundRequest,
        onResponseMeta: opts?.onResponseMeta,
        timeoutThroughBody: true,
      });
      if (!result.response.ok) throw await errorFromResponse(result);
      try {
        return await readUnaryJson(result);
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },
  };
}

async function receiveResponsesWebSocketMessage(
  connection: CodexResponsesWebSocketConnection,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<CodexResponsesWebSocketReceivedMessage | null> {
  const timeout = withTimeout(timeoutMs, signal);
  const receive =
    connection.receiveWithWork?.() ??
    connection.receive().then((text) =>
      text === null
        ? null
        : {
            text,
            release() {},
          },
    );
  try {
    return await Promise.race([
      receive,
      new Promise<never>((_, reject) => {
        const rejectAbort = () => {
          if (timeout.isTimeout() && !timeout.isExternalAbort()) {
            reject(new UpstreamError("timeout", "upstream websocket stream timed out"));
          } else {
            reject(signal?.reason ?? new Error("client aborted"));
          }
        };
        if (timeout.signal.aborted) rejectAbort();
        else timeout.signal.addEventListener("abort", rejectAbort, { once: true });
      }),
    ]);
  } catch (error) {
    void receive.then(
      (message) => message?.release(),
      () => {},
    );
    throw error;
  } finally {
    timeout.cleanup();
  }
}

export function createGenericOpenAIResponsesClient(
  deps: GenericOpenAIResponsesClientDeps,
): ProviderClient {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const cfg = deps.config;
  const requestContract = deps.requestContract;
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const rootUrl = async (): Promise<string> => {
    const base = cfg.resolveBaseUrl ? await cfg.resolveBaseUrl() : cfg.baseUrl;
    const trimmed = base.replace(/\/$/, "");
    return trimmed.endsWith("/responses") ? trimmed.slice(0, -"/responses".length) : trimmed;
  };

  const endpoint = async (path: string): Promise<string> => `${await rootUrl()}/${path}`;

  async function providerHeaders(
    accept = "application/json",
    body?: Record<string, unknown>,
  ): Promise<Record<string, string>> {
    const authorization =
      cfg.getAuthHeader !== undefined
        ? await cfg.getAuthHeader()
        : cfg.apiKey
          ? `Bearer ${cfg.apiKey}`
          : "";
    const dynamicHeaders =
      body !== undefined && requestContract?.requestHeaders !== undefined
        ? await requestContract.requestHeaders({
            body,
            model: typeof body.model === "string" ? body.model : "",
            authorization,
          })
        : {};
    return {
      "Content-Type": "application/json",
      accept,
      ...(authorization.length > 0 ? { Authorization: authorization } : {}),
      ...(cfg.extraHeaders ? cfg.extraHeaders() : {}),
      ...dynamicHeaders,
    };
  }

  /**
   * The custom tool names this request will have translated, read from the body
   * BEFORE the contract rewrites it — the response side needs the original names
   * to translate the upstream's function calls back.
   */
  function translatedCustomToolNames(
    body: NativePassthroughInput,
    previous?: ResponsesToolTranslation,
  ): Set<string> {
    if (requestContract?.translateUnsupportedCustomTools !== true) return new Set<string>();
    const source = isNativePassthroughCarrier(body) ? body.body : body;
    if (!isRecord(source)) return new Set<string>();
    const hasDeclarations =
      Array.isArray(source.tools) ||
      (Array.isArray(source.input) &&
        source.input.some((item) => isRecord(item) && item.type === "additional_tools"));
    return hasDeclarations
      ? unsupportedCustomToolNames(collectDeclaredTools(source))
      : new Set(previous?.toolNames ?? []);
  }

  function requireFullHistory(body: NativePassthroughInput): void {
    if (requestContract?.previousResponseIdRequiresFullHistory !== true) return;
    const source = isNativePassthroughCarrier(body) ? body.body : body;
    if (typeof source.previous_response_id === "string" && source.previous_response_id.length > 0)
      throw new CodexResponsesBeforeSendError(
        "This provider does not store response state; resend the full conversation input",
        { reason: "provider_requires_full_history" },
      );
  }

  function toolTranslationTurn(body: NativePassthroughInput, opts?: ProviderCallOptions) {
    requireFullHistory(body);
    if (requestContract?.translateUnsupportedCustomTools !== true) return undefined;
    const source = isNativePassthroughCarrier(body) ? body.body : body;
    const hasParent =
      typeof source.previous_response_id === "string" && source.previous_response_id.length > 0;
    const previous =
      hasParent && opts?.previousToolTranslation !== undefined
        ? ResponsesToolTranslationSchema.parse(opts.previousToolTranslation)
        : undefined;
    if (hasParent && previous === undefined) {
      const message =
        "Tool translation state for previous_response_id is unavailable; send the full conversation input instead";
      throw new UpstreamError(
        "upstream_error",
        message,
        {
          error: {
            type: "invalid_request_error",
            code: "responses_tool_translation_state_unavailable",
            message,
          },
        },
        400,
      );
    }
    const translated = translatedCustomToolNames(body, previous);
    const pending = new Set(previous?.pendingCallIds ?? []);
    // Retain only unanswered calls. Each branch receives its own immutable
    // snapshot, so sibling continuations cannot consume one another's results.
    if (Array.isArray(source.input))
      for (const item of source.input) {
        if (!isRecord(item) || typeof item.call_id !== "string") continue;
        if (
          item.type === "custom_tool_call" &&
          typeof item.name === "string" &&
          translated.has(item.name)
        )
          pending.add(item.call_id);
        if (item.type === "custom_tool_call_output" || item.type === "function_call_output")
          pending.delete(item.call_id);
      }
    const addCall = (item: unknown) => {
      if (
        isRecord(item) &&
        item.type === "function_call" &&
        typeof item.name === "string" &&
        translated.has(item.name) &&
        typeof item.call_id === "string"
      )
        pending.add(item.call_id);
    };
    const capture = (response: Record<string, unknown>) => {
      if (Array.isArray(response.output)) for (const item of response.output) addCall(item);
      if (response.status === "completed" || response.status === "incomplete") {
        opts?.onToolTranslation?.(
          ResponsesToolTranslationSchema.parse({
            toolNames: [...translated],
            pendingCallIds: [...pending],
          }),
        );
      }
    };
    const observe = (event: Record<string, unknown>) => {
      if (event.type === "response.output_item.done") addCall(event.item);
      if (
        (event.type === "response.completed" || event.type === "response.incomplete") &&
        isRecord(event.response)
      )
        capture(event.response);
    };
    return { previous, translated, capture, observe };
  }

  async function applyResponsesRequestContract(
    body: NativePassthroughInput,
    previous?: ResponsesToolTranslation,
  ): Promise<NativePassthroughInput> {
    requireFullHistory(body);
    body = await applyEnvironmentTimezone(body, deps.resolveEnvironmentTimezone);
    const contract = requestContract;
    if (
      contract?.forceSse !== true &&
      contract?.forceStoreFalse !== true &&
      contract?.ensureReasoningEncryptedContent !== true &&
      contract?.ensureInstructions !== true &&
      contract?.rejectPreviousResponseId !== true &&
      contract?.rejectObjectInput !== true &&
      contract?.dropBuiltInSearchCallItems !== true &&
      contract?.translateUnsupportedCustomTools !== true &&
      contract?.fillMissingFunctionCallOutputCallId !== true &&
      contract?.dropUnpairedFunctionCallOutputs !== true &&
      contract?.disableThinkingOnOpaqueReasoningHistory !== true &&
      contract?.resolveModelRequestDefaults === undefined
    ) {
      return body;
    }
    const source = isNativePassthroughCarrier(body) ? body.body : body;
    const next: Record<string, unknown> = {
      ...source,
      ...(contract.forceSse === true ? { stream: true } : {}),
      ...(contract.forceStoreFalse === true ? { store: false } : {}),
    };
    const model = typeof next.model === "string" ? next.model : "";
    const modelDefaults = contract.resolveModelRequestDefaults?.(model);
    let streamToolCallsAdded = false;
    if (modelDefaults?.streamToolCalls === true && next.stream_tool_calls !== true) {
      next.stream_tool_calls = true;
      streamToolCallsAdded = true;
    }
    let maxOutputTokensAdded = false;
    if (
      next.max_output_tokens === undefined &&
      typeof modelDefaults?.maxCompletionTokens === "number" &&
      Number.isSafeInteger(modelDefaults.maxCompletionTokens) &&
      modelDefaults.maxCompletionTokens >= 0
    ) {
      next.max_output_tokens = modelDefaults.maxCompletionTokens;
      maxOutputTokensAdded = true;
    }
    let reasoningIncludeAdded = false;
    if (contract.ensureReasoningEncryptedContent === true) {
      const includes = Array.isArray(next.include)
        ? next.include.filter((value): value is string => typeof value === "string")
        : [];
      if (!includes.includes("reasoning.encrypted_content")) {
        next.include = [...includes, "reasoning.encrypted_content"];
        reasoningIncludeAdded = true;
      }
    }
    if (
      contract.rejectPreviousResponseId === true &&
      typeof next.previous_response_id === "string" &&
      next.previous_response_id.length > 0
    ) {
      const message =
        "previous_response_id is not supported by this subscription provider; send the full conversation input instead";
      throw new UpstreamError(
        "upstream_error",
        message,
        { type: "invalid_request_error", code: "previous_response_id_unsupported", message },
        400,
      );
    }
    if (
      contract.rejectObjectInput === true &&
      next.input !== null &&
      typeof next.input === "object" &&
      !Array.isArray(next.input)
    ) {
      const message = "input must be an array of Responses items for this subscription provider";
      throw new UpstreamError(
        "upstream_error",
        message,
        { type: "invalid_request_error", code: "responses_input_sequence_required", message },
        400,
      );
    }
    let searchCallItemsDropped = false;
    if (contract.dropBuiltInSearchCallItems === true && Array.isArray(next.input)) {
      const kept = next.input.filter(
        (item) =>
          !isRecord(item) || (item.type !== "web_search_call" && item.type !== "file_search_call"),
      );
      if (kept.length !== next.input.length) {
        next.input = kept;
        searchCallItemsDropped = true;
      }
    }
    let customToolsTranslated = false;
    let customToolsHoisted = false;
    let functionCallOutputCallIdFilled = false;
    let unpairedFunctionCallOutputsDropped = false;
    let opaqueReasoningThinkingDisabled = false;
    if (contract.translateUnsupportedCustomTools === true) {
      const declared = collectDeclaredTools(next);
      const translated = translatedCustomToolNames(next, previous);
      if (translated.size > 0 || (previous?.pendingCallIds.length ?? 0) > 0) {
        // Hoist EVERY declared tool to the top level, not just the translated one:
        // the tools a code-mode client sends live inside an `additional_tools` item
        // that DeepSeek ignores, so leaving the siblings there would declare `exec`
        // alone while the transcript also replays calls to its namespace peers.
        // The original item is left in place — the upstream ignores it, and dropping
        // it would discard client data we have no reason to touch.
        if (declared.length > 0) next.tools = translateCustomToolDeclarations(declared, translated);
        next.input = translateCustomToolCallHistory(
          next.input,
          translated,
          previous?.pendingCallIds,
        );
        customToolsTranslated = true;
        customToolsHoisted =
          declared.length > (Array.isArray(source.tools) ? source.tools.length : 0);
      }
    }
    if (contract.fillMissingFunctionCallOutputCallId === true) {
      const filled = fillMissingFunctionCallOutputCallIds(next.input);
      if (filled.filled) {
        next.input = filled.input;
        functionCallOutputCallIdFilled = true;
      }
    }
    // A continuation's matching call lives in the previous response, not this input.
    if (
      contract.dropUnpairedFunctionCallOutputs === true &&
      !(typeof next.previous_response_id === "string" && next.previous_response_id.length > 0)
    ) {
      const pruned = dropUnpairedFunctionCallOutputs(next.input);
      if (pruned.dropped) {
        next.input = pruned.input;
        unpairedFunctionCallOutputsDropped = true;
      }
    }
    if (
      contract.disableThinkingOnOpaqueReasoningHistory === true &&
      shouldDisableThinkingForOpaqueReasoning(next)
    ) {
      const current = isRecord(next.reasoning) ? next.reasoning : {};
      if (current.effort !== "none") {
        next.reasoning = { ...current, effort: "none" };
        opaqueReasoningThinkingDisabled = true;
      }
    }
    const instructionShims: string[] = [];
    if (
      contract.ensureInstructions === true &&
      (typeof next.instructions !== "string" || next.instructions.trim().length === 0)
    ) {
      next.instructions = DEFAULT_INSTRUCTIONS;
      instructionShims.push("generic_responses_default_instructions");
    }
    if (!isNativePassthroughCarrier(body)) return next;
    const carrier = cloneCarrierWithBody(body, next);
    // The executor holds this attempt's ledger; keep provider shims and header
    // changes observable even when the upstream rejects the rewritten body.
    carrier.mutations = body.mutations;
    appendMutationList(carrier.mutations, "body_shims_applied", [
      ...(contract.forceSse === true ? ["generic_responses_force_stream"] : []),
      ...(contract.forceStoreFalse === true ? ["generic_responses_force_store_false"] : []),
      ...(reasoningIncludeAdded ? ["generic_responses_include_encrypted_reasoning"] : []),
      ...(streamToolCallsAdded ? ["generic_responses_stream_tool_calls_default"] : []),
      ...(maxOutputTokensAdded ? ["generic_responses_max_output_tokens_default"] : []),
      ...(searchCallItemsDropped ? ["generic_responses_search_call_items_dropped"] : []),
      ...(customToolsTranslated ? ["generic_responses_custom_tools_translated"] : []),
      ...(customToolsHoisted ? ["generic_responses_additional_tools_hoisted"] : []),
      ...(functionCallOutputCallIdFilled
        ? ["generic_responses_function_call_output_call_id_filled"]
        : []),
      ...(unpairedFunctionCallOutputsDropped
        ? ["generic_responses_unpaired_function_call_outputs_dropped"]
        : []),
      ...(opaqueReasoningThinkingDisabled
        ? ["generic_responses_opaque_reasoning_thinking_disabled"]
        : []),
      ...instructionShims,
    ]);
    return carrier;
  }

  function scrub(raw: unknown): unknown {
    if (raw === null) return raw;
    const secrets = cfg.currentSecrets ? cfg.currentSecrets() : [];
    // Mirror the openai/anthropic/gemini clients: a static apiKey must also be
    // redacted from upstream error bodies (else it can leak into error_detail/
    // telemetry if the upstream echoes the Authorization value).
    if (cfg.apiKey !== undefined) secrets.push(cfg.apiKey);
    const replace = (value: string): { value: string; changed: boolean } => {
      let v = value;
      let changed = false;
      for (const s of secrets) {
        if (s.length < 4) continue;
        if (v.includes(s)) {
          v = v.split(s).join("[redacted]");
          changed = true;
        }
      }
      return { value: v, changed };
    };
    if (typeof raw === "string") return replace(raw).value;
    if (typeof raw !== "object") return raw;
    const { value, changed } = replace(JSON.stringify(raw));
    return changed ? JSON.parse(value) : raw;
  }

  async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    external?: AbortSignal,
    budget?: ProviderCallOptions["overloadRetry"],
  ): Promise<Response> {
    // A 529/503 is transient upstream capacity pressure, not a request fault — pause
    // and re-issue the SAME body (pre-first-byte → idempotent) before the executor
    // burns another candidate on it.
    try {
      return await withOverloadRetry(
        () =>
          withConnectionRetry(
            async () => {
              const t = withTimeout(timeoutMs, external);
              try {
                return await doFetch(url, { ...init, signal: t.signal });
              } catch (err) {
                if (t.isTimeout() && !t.isExternalAbort()) {
                  throw new UpstreamError("timeout", "upstream request timed out");
                }
                throw err;
              } finally {
                t.cleanup();
              }
            },
            {
              retries: cfg.connectRetries,
              backoffMs: cfg.connectRetryBackoffMs,
              signal: external,
              shouldRetry: isPreConnectError,
            },
          ),
        { signal: external, budget },
      );
    } catch (error) {
      if (external?.aborted) throw error;
      const createsResponse =
        init.method === "POST" && /\/responses(?:\/compact)?$/.test(new URL(url).pathname);
      if (createsResponse && error instanceof UpstreamError && error.errorClass === "timeout") {
        throw httpResponseOutcomeUnknown(error);
      }
      if (!isFetchTransportError(error)) throw error;
      const transport = upstreamTransportError(error, scrub);
      if (createsResponse && !isPreConnectError(error)) throw httpResponseOutcomeUnknown(transport);
      throw transport;
    }
  }

  async function errorFromResponse(res: Response): Promise<UpstreamError> {
    const providerRaw = await readUpstreamErrorBody(res, scrub);
    return new UpstreamError(
      "upstream_error",
      `upstream returned ${res.status}`,
      providerRaw,
      res.status,
      scrub(safeUpstreamHeaders(res.headers)) as Record<string, string>,
    );
  }

  async function readUnaryJson(
    res: Response,
    accepted = false,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const timeout = withTimeout(timeoutMs, signal);
    try {
      return await consumeResponseTextWithinBudget(
        res,
        0,
        (text) => JSON.parse(text) as Record<string, unknown>,
        runtimeResponseWorkAdmission(),
        timeout.signal,
      );
    } catch (error) {
      const cause =
        timeout.isTimeout() && !timeout.isExternalAbort()
          ? new UpstreamError("timeout", "upstream response body timed out")
          : error instanceof ResponseBodyTooLargeError
            ? responseBodyTooLargeUpstreamError(error)
            : error;
      if (accepted) throwAcceptedResponseError(cause, signal);
      throw cause;
    } finally {
      timeout.cleanup();
    }
  }

  const websocketSessions = new Map<
    string,
    { connection: Promise<CodexResponsesWebSocketConnection>; busy: boolean }
  >();

  async function closeWebSocketSession(sessionId: string): Promise<void> {
    const state = websocketSessions.get(sessionId);
    if (!state) return;
    websocketSessions.delete(sessionId);
    try {
      await (await state.connection).close();
    } catch {
      // Teardown also handles a failed or cancelled handshake.
    }
  }

  async function* relayWebSocket(
    body: NativePassthroughInput,
    sessionId: string,
    opts: ProviderCallOptions | undefined,
  ): AsyncGenerator<string> {
    const connector = deps.responsesWebSocketConnector;
    if (!connector) throw new Error("missing Responses websocket connector");
    const source = isNativePassthroughCarrier(body) ? body.body : body;
    const prepared = prepareNativePassthroughRequest(
      body,
      await providerHeaders("text/event-stream", source),
      { forwardCodexMetadata: requestContract?.forwardCodexMetadata },
    );
    const url = new URL(await endpoint("responses"));
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let state = websocketSessions.get(sessionId);
    if (typeof source.previous_response_id === "string" && source.previous_response_id && !state) {
      throw new CodexResponsesBeforeSendError(
        "previous_response_id requires its original Helm websocket; send the full conversation input instead",
      );
    }
    if (state?.busy)
      throw new CodexResponsesBeforeSendError("Helm websocket turn already in progress");
    if (opts?.signal?.aborted) throw opts.signal.reason;
    if (!state) {
      state = {
        connection: connector({
          url: url.href,
          headers: { ...prepared.headers, [HELM_RESPONSES_RECOVERY_HEADER]: "errors" },
          signal: opts?.signal,
        }),
        busy: false,
      };
      websocketSessions.set(sessionId, state);
    }
    state.busy = true;
    let sent = false;
    let terminal = false;
    try {
      const connection = await state.connection;
      if (opts?.signal?.aborted) throw opts.signal.reason;
      if (websocketSessions.get(sessionId) !== state)
        throw new CodexResponsesBeforeSendError("Helm websocket was closed before send");
      const text = JSON.stringify({ ...prepared.body, type: "response.create" });
      opts?.captureUpstream?.(text);
      sent = true;
      await connection.send(text);
      while (true) {
        const received = await receiveResponsesWebSocketMessage(
          connection,
          timeoutMs,
          opts?.signal,
        );
        if (received === null) throw new Error("Helm websocket closed after send");
        try {
          const event: unknown = JSON.parse(received.text);
          if (!isRecord(event) || typeof event.type !== "string")
            throw new Error("invalid Helm websocket event");
          if (event.type === "error") {
            const error = isRecord(event.error) ? event.error : event;
            const message =
              typeof error.message === "string" ? error.message : "Helm websocket upstream error";
            if (error.code === CODEX_RESPONSES_NOT_SENT_CODE)
              throw new CodexResponsesBeforeSendError(
                message,
                isRecord(event.recovery) ? event.recovery : {},
              );
            terminal = true;
          }
          terminal ||= [
            "response.completed",
            "response.incomplete",
            "response.failed",
            "response.cancelled",
          ].includes(event.type);
          yield `event: ${event.type}\ndata: ${received.text}\n\n`;
          if (terminal) return;
        } finally {
          received.release();
        }
      }
    } catch (error) {
      if (opts?.signal?.aborted || isCodexResponsesBeforeSendError(error)) throw error;
      if (!sent && error instanceof CodexResponsesWebSocketConnectError && error.status !== null) {
        throw await errorFromResponse(
          new Response(error.body, { status: error.status, headers: error.headers }),
        );
      }
      if (!sent || error instanceof CodexResponsesWebSocketNotOpenError) {
        throw new CodexResponsesBeforeSendError("Helm websocket request could not be sent");
      }
      // Never replay: the remote may already have executed this response.create.
      throw new UpstreamError(
        error instanceof UpstreamError && error.errorClass === "timeout"
          ? "timeout"
          : "upstream_error",
        "Helm websocket failed after response.create was sent",
        {
          error: {
            code: CODEX_RESPONSES_OUTCOME_UNKNOWN_CODE,
            message: "Helm websocket execution outcome is unknown",
          },
        },
        400,
      );
    } finally {
      state.busy = false;
      if (!terminal) await closeWebSocketSession(sessionId);
    }
  }

  async function requestJson(
    path: string,
    init: {
      method: "GET" | "POST" | "DELETE";
      body?: NativePassthroughInput;
      accept?: string;
      signal?: AbortSignal;
      overloadRetry?: ProviderCallOptions["overloadRetry"];
      captureUpstream?: (wireBody: string) => void;
      applyRequestContract?: boolean;
      previousToolTranslation?: ResponsesToolTranslation;
    },
  ): Promise<Response> {
    init.overloadRetry ??= { attempt: 0 };
    const requestBody =
      init.body !== undefined && init.applyRequestContract === true
        ? await applyResponsesRequestContract(init.body, init.previousToolTranslation)
        : init.body === undefined
          ? undefined
          : await applyEnvironmentTimezone(init.body, deps.resolveEnvironmentTimezone);
    const finalBody =
      requestBody === undefined
        ? undefined
        : isNativePassthroughCarrier(requestBody)
          ? requestBody.body
          : requestBody;
    const headers = await providerHeaders(init.accept, finalBody);
    let bodyText: string | undefined;
    let requestHeaders = headers;
    if (requestBody !== undefined) {
      const prepared = prepareNativePassthroughRequest(requestBody, headers, {
        forwardCodexMetadata: requestContract?.forwardCodexMetadata,
        // A stream-only profile must override a native carrier's stale JSON Accept.
        ...(requestContract?.forceSse === true && init.applyRequestContract === true
          ? {
              preserveClientHeaders: [
                "accept-language",
                "originator",
                "session_id",
                "user-agent",
                "x-client-request-id",
                "x-session-id",
              ],
              providerProfileApplied: "generic_responses_stream_only",
            }
          : {}),
      });
      requestHeaders = prepared.headers;
      bodyText = prepared.bodyText;
      // Exact Responses-native bytes POSTed upstream (post OpenAI→Responses translation
      // on the translate path) — surfaced for forwarded-upstream capture.
      init.captureUpstream?.(bodyText);
    }
    const res = await fetchWithTimeout(
      await endpoint(path),
      { method: init.method, headers: requestHeaders, ...(bodyText ? { body: bodyText } : {}) },
      init.signal,
      init.overloadRetry,
    );
    if (res.status === 401 && cfg.onUnauthorized !== undefined) {
      await res.body?.cancel().catch(() => {});
      cfg.onUnauthorized();
      // Rebuild headers AFTER onUnauthorized so an OAuth provider's retry carries the
      // refreshed token — reusing the original headers would resend the expired one
      // and the refresh would never recover the request.
      const refreshedHeaders = await providerHeaders(init.accept, finalBody);
      let retryHeaders = refreshedHeaders;
      let retryBodyText = bodyText;
      if (requestBody !== undefined) {
        const prepared = prepareNativePassthroughRequest(requestBody, refreshedHeaders, {
          forwardCodexMetadata: requestContract?.forwardCodexMetadata,
          ...(requestContract?.forceSse === true && init.applyRequestContract === true
            ? {
                preserveClientHeaders: [
                  "accept-language",
                  "originator",
                  "session_id",
                  "user-agent",
                  "x-client-request-id",
                  "x-session-id",
                ],
                providerProfileApplied: "generic_responses_stream_only",
              }
            : {}),
        });
        retryHeaders = prepared.headers;
        retryBodyText = prepared.bodyText;
        init.captureUpstream?.(retryBodyText);
      }
      return await fetchWithTimeout(
        await endpoint(path),
        {
          method: init.method,
          headers: retryHeaders,
          ...(retryBodyText ? { body: retryBodyText } : {}),
        },
        init.signal,
        init.overloadRetry,
      );
    }
    return res;
  }

  return {
    nativeProtocolProfile: "generic_openai_responses",
    supportsResponsesNativeItems: requestContract?.acceptsResponsesNativeItems !== false,

    async chatCompletion(req, opts) {
      const model = String((req as Record<string, unknown>).model ?? "");
      const res = await requestJson("responses", {
        method: "POST",
        body: openaiToGenericResponsesRequest(req),
        ...(requestContract?.forceSse === true ? { accept: "text/event-stream" } : {}),
        signal: opts?.signal,
        captureUpstream: opts?.captureUpstream,
        applyRequestContract: true,
        overloadRetry: opts?.overloadRetry,
      });
      if (!res.ok) throw await errorFromResponse(res);
      if (requestContract?.forceSse === true) {
        try {
          return await aggregateResponsesStream(res, model, timeoutMs, {
            allowIncomplete: true,
            signal: opts?.signal,
          });
        } catch (error) {
          throwAcceptedResponseError(error, opts?.signal);
        }
      }
      return responsesJsonToChatResponse(await readUnaryJson(res, true, opts?.signal), model);
    },

    async *chatCompletionStream(req, opts) {
      opts?.onDiagnosticScrubber?.(scrub);
      const model = String((req as Record<string, unknown>).model ?? "");
      const res = await requestJson("responses", {
        method: "POST",
        body: { ...openaiToGenericResponsesRequest(req), stream: true },
        accept: "text/event-stream",
        signal: opts?.signal,
        captureUpstream: opts?.captureUpstream,
        applyRequestContract: true,
        overloadRetry: opts?.overloadRetry,
      });
      if (!res.ok) throw await errorFromResponse(res);
      try {
        yield* translateResponsesSSE(res, model, timeoutMs, {
          strictTerminal: requestContract?.forceSse === true,
          signal: opts?.signal,
        });
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },

    async nativePassthrough(body, opts) {
      const turn = toolTranslationTurn(body, opts);
      const translated = turn?.translated ?? translatedCustomToolNames(body);
      const res = await requestJson("responses", {
        method: "POST",
        body,
        ...(requestContract?.forceSse === true ? { accept: "text/event-stream" } : {}),
        signal: opts?.signal,
        captureUpstream: opts?.captureUpstream,
        applyRequestContract: true,
        previousToolTranslation: turn?.previous,
        overloadRetry: opts?.overloadRetry,
      });
      if (!res.ok) throw await errorFromResponse(res);
      if (requestContract?.forceSse === true) {
        try {
          const response = await aggregateNativeResponsesStream(res, timeoutMs);
          turn?.capture(response);
          return untranslateCustomToolResponse(response, translated);
        } catch (error) {
          throwAcceptedResponseError(error, opts?.signal);
        }
      }
      const response = await readUnaryJson(res, true, opts?.signal);
      turn?.capture(response);
      return untranslateCustomToolResponse(response, translated);
    },

    closeResponsesWebSocketSession: closeWebSocketSession,

    async *nativePassthroughStream(body, opts) {
      opts?.onDiagnosticScrubber?.(scrub);
      const session = isNativePassthroughCarrier(body)
        ? Object.entries(body.headers).find(
            ([name]) => name.toLowerCase() === CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER,
          )?.[1]
        : undefined;
      if (deps.responsesWebSocketConnector && typeof session === "string" && session.length > 0) {
        try {
          yield* relayWebSocket(body, session, opts);
          return;
        } catch (error) {
          const source = isNativePassthroughCarrier(body) ? body.body : body;
          const hasContinuation =
            typeof source.previous_response_id === "string" &&
            source.previous_response_id.length > 0;
          const status = error instanceof UpstreamError ? error.upstreamStatus : null;
          const providerRaw = error instanceof UpstreamError ? error.providerRaw : null;
          const providerError = isRecord(providerRaw) ? providerRaw.error : null;
          const failureCode = isRecord(providerError) ? providerError.code : undefined;
          const websocketDidNotSend =
            (error instanceof CodexResponsesBeforeSendError &&
              error.message === "Helm websocket request could not be sent") ||
            (status !== null &&
              ![401, 403, 429].includes(status) &&
              !isCodexResponsesPostSendFailureCode(failureCode));
          if (hasContinuation || !websocketDidNotSend) throw error;
          // The websocket failed before response.create reached the remote. A full
          // first-turn body is therefore safe to send once through HTTP/SSE.
        }
      }
      const turn = toolTranslationTurn(body, opts);
      const translated = turn?.translated ?? translatedCustomToolNames(body);
      const res = await requestJson("responses", {
        method: "POST",
        body,
        accept: "text/event-stream",
        signal: opts?.signal,
        captureUpstream: opts?.captureUpstream,
        applyRequestContract: true,
        previousToolTranslation: turn?.previous,
        overloadRetry: opts?.overloadRetry,
      });
      if (!res.ok) throw await errorFromResponse(res);
      try {
        const frames = readResponsesSSERaw(res, timeoutMs);
        if (translated.size === 0 && turn === undefined) {
          yield* frames;
          return;
        }
        yield* untranslateCustomToolSSE(frames, translated, turn?.observe);
      } catch (error) {
        throwAcceptedResponseError(error, opts?.signal);
      }
    },

    async responsesRetrieve(responseId, opts) {
      const query = opts?.query?.toString();
      const res = await requestJson(
        `responses/${encodeURIComponent(responseId)}${query ? `?${query}` : ""}`,
        {
          method: "GET",
          signal: opts?.signal,
        },
      );
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, false, opts?.signal);
    },

    async responsesDelete(responseId, opts) {
      const res = await requestJson(`responses/${encodeURIComponent(responseId)}`, {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, false, opts?.signal);
    },

    async responsesCancel(responseId, opts) {
      const res = await requestJson(`responses/${encodeURIComponent(responseId)}/cancel`, {
        method: "POST",
        signal: opts?.signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, false, opts?.signal);
    },

    async responsesInputItems(responseId, opts) {
      const query = opts?.query?.toString();
      const res = await requestJson(
        `responses/${encodeURIComponent(responseId)}/input_items${query ? `?${query}` : ""}`,
        {
          method: "GET",
          signal: opts?.signal,
        },
      );
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, false, opts?.signal);
    },

    async responsesCompact(req, opts) {
      const res = await requestJson("responses/compact", {
        method: "POST",
        body: req,
        signal: opts?.signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, true, opts?.signal);
    },

    async responsesInputTokens(req, opts) {
      const res = await requestJson("responses/input_tokens", {
        method: "POST",
        body: req,
        signal: opts?.signal,
      });
      if (!res.ok) throw await errorFromResponse(res);
      return await readUnaryJson(res, false, opts?.signal);
    },
  };
}

// ── low-level SSE event reader (shared by stream + aggregate) ─────────────────

function parseResponsesSSEFrame(raw: string): Record<string, unknown> | null {
  let eventName = "";
  const dataLines: string[] = [];
  for (const line of raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
  }

  const payload = dataLines.join("\n");
  const trimmed = payload.trim();
  if (trimmed === "" || trimmed === "[DONE]") return null;
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const evt = parsed as Record<string, unknown>;
    if (typeof evt.type !== "string" && eventName !== "") return { ...evt, type: eventName };
    return evt;
  } catch {
    // skip malformed event
    return null;
  }
}

export async function* readResponsesEvents(
  res: Response,
  // Inter-chunk liveness deadline (ms); 0 disables. Threaded from the client's
  // request timeout so a wedged mid-stream upstream is reclaimed, not hung
  // (connect/TTFB timeout was already cleared at headers).
  idleMs = 0,
  workAdmission: ResponseWorkAdmission = runtimeResponseWorkAdmission(),
  signal?: AbortSignal,
  allowUnaryJson = false,
): AsyncGenerator<Record<string, unknown>> {
  const body = res.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let bufferedBytes = 0;
  // Codex relays can label SSE as JSON or omit its content type. On the unary
  // path the first non-whitespace character distinguishes an actual JSON object.
  let format: "detect" | "json" | "sse" = allowUnaryJson ? "detect" : "sse";
  const frameGuard = createSSEIncompleteFrameGuard(workAdmission);
  const bufferedTerminalEvent = (): Record<string, unknown> | null => {
    if (format === "json" || buffer.trim() === "") return null;
    const event = parseResponsesSSEFrame(buffer);
    return event !== null &&
      (event.type === "response.completed" ||
        event.type === "response.failed" ||
        event.type === "response.incomplete" ||
        event.type === "error")
      ? event
      : null;
  };
  try {
    while (true) {
      let read: { done: boolean; value?: Uint8Array };
      try {
        read = await readChunkWithIdle(reader, idleMs, signal);
      } catch (err) {
        const terminal = bufferedTerminalEvent();
        if (terminal !== null) {
          yield terminal;
          return;
        }
        if (err instanceof StreamStalledError) throw new UpstreamError("timeout", err.message);
        throw err;
      }
      const { done, value } = read;
      if (done) {
        const tail = decoder.decode();
        frameGuard.resize(bufferedBytes + Buffer.byteLength(tail));
        buffer += tail;
        if (format === "json") {
          const response: unknown = JSON.parse(buffer);
          if (!isRecord(response)) throw new Error("expected a native Responses object");
          yield { type: "response.completed", response };
          break;
        }
        if (buffer.trim() !== "") {
          const evt = parseResponsesSSEFrame(buffer);
          if (evt !== null) yield evt;
        }
        break;
      }
      const decoded = decoder.decode(value, { stream: true });
      bufferedBytes += Buffer.byteLength(decoded);
      frameGuard.resize(bufferedBytes);
      buffer += decoded;
      if (format === "detect") {
        const first = buffer.trimStart()[0];
        if (first === undefined) {
          buffer = "";
          bufferedBytes = 0;
          frameGuard.resize(0);
          continue;
        }
        format = first === "{" ? "json" : "sse";
      }
      if (format === "json") continue;
      const { frames, tail } = splitCompleteSSEFrames(buffer);
      buffer = tail;
      bufferedBytes = Buffer.byteLength(buffer);
      frameGuard.resize(bufferedBytes);
      for (const raw of frames) {
        const evt = parseResponsesSSEFrame(raw);
        if (evt !== null) yield evt;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    frameGuard.release();
  }
}

// Byte-faithful Responses SSE reader for native passthrough (issue #217, Phase 3).
// Yields the upstream body's decoded text VERBATIM using the SAME reader pattern as
// readResponsesEvents (getReader + TextDecoder + readChunkWithIdle idle guard +
// StreamStalledError → UpstreamError("timeout")), but with NO frame splitting and NO
// translation. The raw bytes (the `data:` JSON payload, INCLUDING reasoning.encrypted_content
// and the native tool-call events) reach the client untouched; only the standard SSE
// envelope is reframed downstream by Hono's writeSSE (semantically identical). This
// ELIMINATES the responses→IR(openai-chat)→responses round trip — the reasoning/tool
// mangling source — instead of replacing it.
export async function* readResponsesSSERaw(
  res: Response,
  // Inter-chunk liveness deadline (ms); 0 disables. Threaded from the client's request
  // timeout so a stream that wedges mid-flight is reclaimed (the connect/TTFB timeout was
  // already cleared once headers arrived). Identical semantics to readResponsesEvents.
  idleMs = 0,
  workAdmission: ResponseWorkAdmission = runtimeResponseWorkAdmission(),
): AsyncGenerator<string> {
  const body = res.body;
  if (!body) {
    throw new UpstreamError("upstream_error", "stream closed before response.completed");
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let detectionBuffer = "";
  const frameGuard = createSSEIncompleteFrameGuard(workAdmission);

  function terminalEndInChunk(text: string, flush = false): number | null {
    frameGuard.resize(Buffer.byteLength(detectionBuffer) + Buffer.byteLength(text));
    const previousTailLength = detectionBuffer.length;
    let remaining = detectionBuffer + text;
    let consumed = 0;
    while (true) {
      const searchStart = consumed === 0 ? Math.max(0, previousTailLength - 3) : 0;
      const boundary = nextSSEFrameBoundary(remaining, searchStart);
      if (!boundary) break;
      const frameEnd = boundary.index + boundary.length;
      const event = parseResponsesSSEFrame(remaining.slice(0, boundary.index));
      consumed += frameEnd;
      remaining = remaining.slice(frameEnd);
      if (
        event?.type === "response.completed" ||
        event?.type === "response.failed" ||
        event?.type === "response.incomplete"
      ) {
        detectionBuffer = "";
        return Math.max(0, consumed - previousTailLength);
      }
    }
    if (flush && remaining.trim() !== "") {
      const event = parseResponsesSSEFrame(remaining);
      detectionBuffer = "";
      if (
        event?.type === "response.completed" ||
        event?.type === "response.failed" ||
        event?.type === "response.incomplete"
      ) {
        return Math.max(0, previousTailLength + text.length - previousTailLength);
      }
    }
    detectionBuffer = flush ? "" : remaining;
    frameGuard.resize(Buffer.byteLength(detectionBuffer));
    return null;
  }

  try {
    while (true) {
      let read: { done: boolean; value?: Uint8Array };
      try {
        read = await readChunkWithIdle(reader, idleMs);
      } catch (err) {
        if (err instanceof StreamStalledError) throw new UpstreamError("timeout", err.message);
        throw err;
      }
      const { done, value } = read;
      if (done) {
        const tail = decoder.decode();
        const terminalEnd = terminalEndInChunk(tail);
        if (terminalEnd !== null) {
          if (terminalEnd > 0) yield tail.slice(0, terminalEnd);
          return;
        }
        if (tail.length > 0) yield tail;
        if (terminalEndInChunk("", true) !== null) return;
        break;
      }
      if (value) {
        const text = decoder.decode(value, { stream: true });
        const terminalEnd = terminalEndInChunk(text);
        if (terminalEnd !== null) {
          if (terminalEnd > 0) yield text.slice(0, terminalEnd);
          await reader.cancel().catch(() => {});
          return;
        }
        yield text;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    frameGuard.release();
  }
  throw new UpstreamError("upstream_error", "stream closed before response.completed");
}

// ── streaming translation: Responses SSE -> OpenAI-Chat SSE strings ──────────

function openaiChunk(model: string, delta: Record<string, unknown>, finish: string | null): string {
  const chunk = {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

function responseCacheDetails(usage: Record<string, unknown>) {
  const details = (usage.input_tokens_details ?? {}) as Record<string, unknown>;
  const cached = typeof details.cached_tokens === "number" ? details.cached_tokens : 0;
  const written =
    details.cache_write_tokens ??
    details.cache_creation_input_tokens ??
    details.cache_creation_tokens;
  const writes = typeof written === "number" ? written : 0;
  if (!cached && !writes) return {};
  const ttl = details.cache_write_tokens_details;
  return {
    prompt_tokens_details: {
      cached_tokens: cached,
      ...(writes > 0 ? { cache_creation_tokens: writes } : {}),
      ...(isRecord(ttl) ? { cache_write_tokens_details: ttl } : {}),
    },
  };
}

// include_usage terminal chunk (OpenAI convention: empty choices + usage). The
// Responses API reports usage as input_tokens/output_tokens on response.completed.
function openaiUsageChunk(model: string, usage: Record<string, unknown>): string {
  const input = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
  const output = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
  const promptDetails = responseCacheDetails(usage);
  const outDetails = (usage.output_tokens_details ?? {}) as Record<string, unknown>;
  const reasoning =
    typeof outDetails.reasoning_tokens === "number" ? outDetails.reasoning_tokens : undefined;
  const chunk = {
    id: `chatcmpl-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [] as never[],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
      ...promptDetails,
      ...(reasoning !== undefined
        ? { completion_tokens_details: { reasoning_tokens: reasoning } }
        : {}),
    },
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

// Render a message-less upstream error event for human eyes. Bounded so a huge event
// cannot flood logs or the admin error box; the untruncated event still rides on
// `UpstreamError.providerRaw` for anyone who needs the whole thing.
const UPSTREAM_EVENT_SUMMARY_MAX_CHARS = 400;

function summarizeUpstreamEvent(evt: Record<string, unknown>, code: string): string {
  const parts: string[] = [];
  if (code.length > 0) parts.push(`code=${code}`);
  let serialized: string;
  try {
    serialized = JSON.stringify(evt) ?? "";
  } catch {
    serialized = "";
  }
  if (serialized.length > UPSTREAM_EVENT_SUMMARY_MAX_CHARS) {
    serialized = `${serialized.slice(0, UPSTREAM_EVENT_SUMMARY_MAX_CHARS)}…`;
  }
  if (serialized.length > 0) parts.push(serialized);
  return parts.length > 0 ? parts.join(" ") : "no upstream detail";
}

function responseEventError(evt: Record<string, unknown>): UpstreamError {
  if (evt.type === "response.incomplete") {
    const response = isRecord(evt.response) ? evt.response : {};
    const details = isRecord(response.incomplete_details) ? response.incomplete_details : {};
    const reason =
      typeof details.reason === "string" && details.reason.length > 0 ? details.reason : "unknown";
    return new UpstreamError(
      "upstream_error",
      `Incomplete response returned, reason: ${reason}`,
      evt,
    );
  }
  const response = isRecord(evt.response) ? evt.response : {};
  const nestedError = isRecord(response.error) ? response.error : {};
  const code =
    typeof evt.code === "string"
      ? evt.code
      : typeof nestedError.code === "string"
        ? nestedError.code
        : "";
  // An upstream failure with NO message at all (seen live: deactivated ChatGPT accounts
  // answer `response.failed` carrying only a status) used to collapse to the bare
  // sentence below, leaving the operator with nothing to act on. Keep the sentence as
  // the stable prefix, but append the event itself — truncated — so the real upstream
  // shape (codes, status, nested fields) reaches logs, telemetry, and the admin UI.
  const message =
    typeof evt.message === "string"
      ? evt.message
      : typeof nestedError.message === "string"
        ? nestedError.message
        : `codex responses stream error: ${summarizeUpstreamEvent(evt, code)}`;
  const isQuota =
    code === "rate_limit_exceeded" ||
    code === "insufficient_quota" ||
    code === "usage_not_included";
  return new UpstreamError("upstream_error", message, evt, isQuota ? 429 : null);
}

interface ResponsesToolCallState {
  index: number;
  id: string;
  name: string;
  arguments: string;
  started: boolean;
  streamedArguments: boolean;
}

function responseToolCallId(item: Record<string, unknown>, fallback = ""): string {
  if (typeof item.call_id === "string" && item.call_id.length > 0) return item.call_id;
  if (typeof item.id === "string" && item.id.length > 0) return item.id;
  return fallback;
}

function responseToolArguments(item: Record<string, unknown>): string {
  if (typeof item.arguments === "string") return item.arguments;
  if (typeof item.input === "string") return item.input;
  return "";
}

export async function* translateResponsesSSE(
  res: Response,
  model: string,
  idleMs = 0,
  options: {
    strictTerminal?: boolean;
    workAdmission?: ResponseWorkAdmission;
    signal?: AbortSignal;
  } = {},
): AsyncGenerator<string> {
  const work = createRetainedResponseWork(options.workAdmission);
  try {
    const strictTerminal = options.strictTerminal ?? true;
    let started = false;
    let hadToolCall = false;
    let status: unknown = "completed";
    let currentToolId = "";
    const tools = new Map<string, ResponsesToolCallState>();
    const pendingToolArguments = new Map<string, string>();

    const ensureTool = (item: Record<string, unknown>, fallbackId = ""): ResponsesToolCallState => {
      const id = responseToolCallId(item, fallbackId || `call_${tools.size}`);
      const existing = tools.get(id);
      if (existing) {
        if (typeof item.name === "string" && item.name.length > 0) {
          work.retain(2 * (item.name.length - existing.name.length));
          existing.name = item.name;
        }
        return existing;
      }
      work.retain(128 + 2 * (id.length + (typeof item.name === "string" ? item.name.length : 0)));
      const state: ResponsesToolCallState = {
        index: tools.size,
        id,
        name: typeof item.name === "string" ? item.name : "",
        arguments: pendingToolArguments.get(id) ?? "",
        started: false,
        streamedArguments: false,
      };
      if (pendingToolArguments.delete(id)) work.retain(-128 - 2 * id.length);
      tools.set(id, state);
      return state;
    };

    for await (const evt of readResponsesEvents(
      res,
      idleMs,
      options.workAdmission,
      options.signal,
    )) {
      const type = evt.type;
      if (type === "error" || type === "response.failed") {
        throw responseEventError(evt);
      }
      if (!started) {
        started = true;
        yield openaiChunk(model, { role: "assistant", content: "" }, null);
      }
      if (type === "response.output_item.added") {
        const item = (evt.item ?? {}) as Record<string, unknown>;
        if (item.type === "function_call" || item.type === "custom_tool_call") {
          hadToolCall = true;
          const tool = ensureTool(item);
          currentToolId = tool.id;
          tool.started = true;
          yield openaiChunk(
            model,
            {
              tool_calls: [
                {
                  index: tool.index,
                  id: tool.id,
                  type: "function",
                  function: { name: tool.name, arguments: "" },
                },
              ],
            },
            null,
          );
        }
      } else if (type === "response.output_item.done") {
        const item = (evt.item ?? {}) as Record<string, unknown>;
        if (item.type === "function_call" || item.type === "custom_tool_call") {
          hadToolCall = true;
          const tool = ensureTool(item, currentToolId);
          currentToolId = tool.id;
          const completeArguments =
            responseToolArguments(item) || pendingToolArguments.get(tool.id) || tool.arguments;
          if (!tool.started) {
            tool.started = true;
            work.retain(2 * (completeArguments.length - tool.arguments.length));
            tool.arguments = completeArguments;
            yield openaiChunk(
              model,
              {
                tool_calls: [
                  {
                    index: tool.index,
                    id: tool.id,
                    type: "function",
                    function: { name: tool.name, arguments: completeArguments },
                  },
                ],
              },
              null,
            );
          } else if (!tool.streamedArguments && completeArguments.length > 0) {
            work.retain(2 * (completeArguments.length - tool.arguments.length));
            tool.arguments = completeArguments;
            yield openaiChunk(
              model,
              {
                tool_calls: [{ index: tool.index, function: { arguments: completeArguments } }],
              },
              null,
            );
          }
        }
      } else if (type === "response.output_text.delta") {
        if (typeof evt.delta === "string") yield openaiChunk(model, { content: evt.delta }, null);
      } else if (typeof type === "string" && RESPONSES_REASONING_DELTA_TYPES.has(type)) {
        if (typeof evt.delta === "string") {
          yield openaiChunk(model, { reasoning_content: evt.delta }, null);
        }
      } else if (
        type === "response.function_call_arguments.delta" ||
        type === "response.custom_tool_call_input.delta"
      ) {
        if (typeof evt.delta === "string") {
          const eventToolId =
            typeof evt.call_id === "string"
              ? evt.call_id
              : typeof evt.item_id === "string"
                ? evt.item_id
                : currentToolId;
          const tool = tools.get(eventToolId);
          if (tool?.started) {
            // Already forwarded arguments are never needed for a terminal fallback.
            work.retain(-2 * tool.arguments.length);
            tool.arguments = "";
            tool.streamedArguments = true;
            yield openaiChunk(
              model,
              { tool_calls: [{ index: tool.index, function: { arguments: evt.delta } }] },
              null,
            );
          } else if (eventToolId.length > 0) {
            work.retain(
              2 * evt.delta.length +
                (pendingToolArguments.has(eventToolId) ? 0 : 128 + 2 * eventToolId.length),
            );
            pendingToolArguments.set(
              eventToolId,
              `${pendingToolArguments.get(eventToolId) ?? ""}${evt.delta}`,
            );
          }
        }
      } else if (type === "response.completed" || type === "response.incomplete") {
        const response = (evt.response ?? {}) as Record<string, unknown>;
        status = response.status ?? (type === "response.incomplete" ? "incomplete" : "completed");
        yield openaiChunk(model, {}, finishReason(status, hadToolCall));
        // include_usage terminal frame before [DONE] (order 14).
        const usage = (response.usage ?? {}) as Record<string, unknown>;
        yield openaiUsageChunk(model, usage);
        yield "data: [DONE]\n\n";
        return;
      }
    }
    if (strictTerminal) {
      throw new UpstreamError("upstream_error", "stream closed before response.completed");
    }
    if (started) {
      yield openaiChunk(model, {}, finishReason(status, hadToolCall));
      yield "data: [DONE]\n\n";
    }
  } finally {
    work.release();
  }
}

// ── aggregation: Responses SSE -> a single OpenAI-Chat response (non-stream) ──

/** Aggregate a stream-only native Responses call without translating its payload.
 * Only response.completed is a successful terminal event. Returning the embedded
 * response object keeps native passthrough byte semantics for unary callers while
 * still failing closed on truncated or unsuccessful streams. */
export async function aggregateNativeResponsesStream(
  res: Response,
  idleMs = 0,
  workAdmission?: ResponseWorkAdmission,
  signal?: AbortSignal,
  allowUnaryJson = false,
): Promise<Record<string, unknown>> {
  const classifier = preOutputClassifierFor("openai_responses");
  let outputObserved = false;
  for await (const evt of readResponsesEvents(res, idleMs, workAdmission, signal, allowUnaryJson)) {
    const type = evt.type;
    if (type === "error" || type === "response.failed" || type === "response.incomplete") {
      const error = responseEventError(evt);
      if (outputObserved) throw httpResponseOutcomeUnknown(error, "after_response_after_output");
      throw error;
    }
    if (type === "response.completed") {
      if (!isRecord(evt.response)) {
        throw new UpstreamError(
          "upstream_error",
          "response.completed did not include a native response",
          evt,
        );
      }
      return evt.response;
    }
    outputObserved ||= classifier?.classify(JSON.stringify(evt)) === "output";
  }
  throw new UpstreamError("upstream_error", "stream closed before response.completed");
}

export async function aggregateResponsesStream(
  res: Response,
  model: string,
  idleMs = 0,
  options: {
    allowIncomplete?: boolean;
    workAdmission?: ResponseWorkAdmission;
    signal?: AbortSignal;
  } = {},
): Promise<ChatCompletionResponse> {
  const work = createRetainedResponseWork(options.workAdmission);
  try {
    const allowIncomplete = options.allowIncomplete ?? false;
    let text = "";
    let id = `chatcmpl-${Date.now()}`;
    let status: unknown = "completed";
    let inTok = 0;
    let outTok = 0;
    let promptDetails: ReturnType<typeof responseCacheDetails> = {};
    let reasoning = "";
    let completed = false;
    let outputObserved = false;
    const outputClassifier = preOutputClassifierFor("openai_responses");
    // call_id -> accumulated arguments, preserving first-seen order.
    const toolOrder: string[] = [];
    const toolById = new Map<string, { id: string; name: string; arguments: string }>();
    const pendingToolArguments = new Map<string, string>();
    let currentCallId = "";

    const ensureTool = (
      item: Record<string, unknown>,
      fallbackId = "",
    ): { id: string; name: string; arguments: string } => {
      const callId = responseToolCallId(item, fallbackId || `call_${toolOrder.length}`);
      const existing = toolById.get(callId);
      if (existing) {
        if (typeof item.name === "string" && item.name.length > 0) {
          work.retain(2 * (item.name.length - existing.name.length));
          existing.name = item.name;
        }
        return existing;
      }
      work.retain(
        128 + 2 * (callId.length + (typeof item.name === "string" ? item.name.length : 0)),
      );
      const tool = {
        id: callId,
        name: typeof item.name === "string" ? item.name : "",
        arguments: pendingToolArguments.get(callId) ?? "",
      };
      if (pendingToolArguments.delete(callId)) work.retain(-128 - 2 * callId.length);
      toolById.set(callId, tool);
      toolOrder.push(callId);
      return tool;
    };

    for await (const evt of readResponsesEvents(
      res,
      idleMs,
      options.workAdmission,
      options.signal,
    )) {
      const type = evt.type;
      outputObserved ||= outputClassifier?.classify(JSON.stringify(evt)) === "output";
      if (
        type === "error" ||
        type === "response.failed" ||
        (type === "response.incomplete" && !allowIncomplete)
      ) {
        const error = responseEventError(evt);
        if (outputObserved && isCodexCapacityRejection(error)) {
          throw httpResponseOutcomeUnknown(error, "after_response_after_output");
        }
        throw error;
      }
      if (type === "response.created") {
        const response = (evt.response ?? {}) as Record<string, unknown>;
        if (typeof response.id === "string") id = response.id;
      } else if (type === "response.output_item.added") {
        const item = (evt.item ?? {}) as Record<string, unknown>;
        if (item.type === "function_call" || item.type === "custom_tool_call") {
          const tool = ensureTool(item);
          currentCallId = tool.id;
          const args = responseToolArguments(item);
          if (args.length > 0) {
            work.retain(2 * (args.length - tool.arguments.length));
            tool.arguments = args;
          }
        }
      } else if (type === "response.output_item.done") {
        const item = (evt.item ?? {}) as Record<string, unknown>;
        if (item.type === "function_call" || item.type === "custom_tool_call") {
          const tool = ensureTool(item, currentCallId);
          currentCallId = tool.id;
          const args =
            responseToolArguments(item) || pendingToolArguments.get(tool.id) || tool.arguments;
          work.retain(2 * (args.length - tool.arguments.length));
          tool.arguments = args;
        }
      } else if (type === "response.output_text.delta") {
        if (typeof evt.delta === "string") {
          work.retain(2 * evt.delta.length);
          text += evt.delta;
        }
      } else if (typeof type === "string" && RESPONSES_REASONING_DELTA_TYPES.has(type)) {
        if (typeof evt.delta === "string") {
          work.retain(2 * evt.delta.length);
          reasoning += evt.delta;
        }
      } else if (
        type === "response.function_call_arguments.delta" ||
        type === "response.custom_tool_call_input.delta"
      ) {
        if (typeof evt.delta !== "string") continue;
        const eventToolId =
          typeof evt.call_id === "string"
            ? evt.call_id
            : typeof evt.item_id === "string"
              ? evt.item_id
              : currentCallId;
        const tool = toolById.get(eventToolId);
        if (tool) {
          work.retain(2 * evt.delta.length);
          tool.arguments += evt.delta;
        } else if (eventToolId.length > 0) {
          work.retain(
            2 * evt.delta.length +
              (pendingToolArguments.has(eventToolId) ? 0 : 128 + 2 * eventToolId.length),
          );
          pendingToolArguments.set(
            eventToolId,
            `${pendingToolArguments.get(eventToolId) ?? ""}${evt.delta}`,
          );
        }
      } else if (type === "response.function_call_arguments.done") {
        const eventToolId =
          typeof evt.call_id === "string"
            ? evt.call_id
            : typeof evt.item_id === "string"
              ? evt.item_id
              : currentCallId;
        const tc = toolById.get(eventToolId);
        if (tc && typeof evt.arguments === "string") {
          work.retain(2 * (evt.arguments.length - tc.arguments.length));
          tc.arguments = evt.arguments;
        }
      } else if (type === "response.completed" || type === "response.incomplete") {
        const response = (evt.response ?? {}) as Record<string, unknown>;
        status = response.status ?? (type === "response.incomplete" ? "incomplete" : "completed");
        const usage = (response.usage ?? {}) as Record<string, unknown>;
        if (typeof usage.input_tokens === "number") inTok = usage.input_tokens;
        if (typeof usage.output_tokens === "number") outTok = usage.output_tokens;
        promptDetails = responseCacheDetails(usage);
        // Terminal event: stop reading NOW so the idle guard cannot turn a completed
        // aggregation into a timeout if the upstream delays closing the body.
        completed = true;
        break;
      }
    }

    if (!completed) {
      throw new UpstreamError("upstream_error", "stream closed before response.completed");
    }

    const toolCalls = toolOrder.map((cid) => {
      const tc = toolById.get(cid) as { id: string; name: string; arguments: string };
      return {
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments || "{}" },
      };
    });
    const message: Record<string, unknown> = { role: "assistant", content: text || null };
    if (reasoning !== "") message.reasoning_content = reasoning;
    if (toolCalls.length) message.tool_calls = toolCalls;
    return {
      id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message, finish_reason: finishReason(status, toolCalls.length > 0) }],
      usage: {
        prompt_tokens: inTok,
        completion_tokens: outTok,
        total_tokens: inTok + outTok,
        ...promptDetails,
      },
    } as ChatCompletionResponse;
  } finally {
    work.release();
  }
}
