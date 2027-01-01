import { createHash, randomUUID } from "node:crypto";
import {
  createBlockedModelMatcher,
  DreaminaError,
  type ResponsesRegistryRecord,
  SpeechAccountingError,
  UpstreamError,
} from "@helm/core";
import {
  AudioTranscriptionResultSchema,
  BailianTranscriptionRequestSchema,
  type MediaSpendRecord,
  type ProviderAttempt,
} from "@helm/shared";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import { requestSignal } from "../middleware/limits.js";
import { type AsyncMediaBilling, applyAsyncMediaCost } from "./async-media-cost.js";
import { clientErrorMessage } from "./client-error.js";
import { errorDetailOf } from "./execute.js";
import {
  decodeMediaTaskBinding,
  encodeMediaTaskBinding,
  MEDIA_TASK_RETENTION_MS,
  type MediaTaskBinding,
  MediaTaskBindingSchema,
} from "./media-task-binding.js";
import type { MessagesIdentity } from "./messages.js";
import { recordUpstreamFailure } from "./upstream-failure.js";
import type { VideoCreateTarget, VideosRouteDeps } from "./videos.js";

const ResultSchema = z.strictObject({
  status: z.enum(["queued", "in_progress", "done", "failed", "cancelled", "expired"]),
  video: z.strictObject({ url: z.url() }).optional(),
  transcription: z.record(z.string(), z.unknown()).optional(),
  usage: z.record(z.string(), z.unknown()).optional(),
  error: z.strictObject({ code: z.string().min(1), message: z.string().optional() }).optional(),
  artifact_expires_at: z.number().int().nonnegative().optional(),
});
export interface NativeMediaTaskProfile {
  profile: MediaTaskBinding["profile"];
  clientAssignedRequestId?: boolean;
  dreaminaProjectId?: string;
  endpointIdentity: string;
  queryTtlMs: number;
  validate(
    body: Record<string, unknown>,
    model: string,
  ): Record<string, unknown> | Promise<Record<string, unknown>>;
  parseCreated(body: Record<string, unknown>): string | null;
  normalize(
    body: Record<string, unknown>,
    upstreamId: string,
    model: string,
  ): Record<string, unknown> | null;
  materialize?(
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>;
}
function error(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  code: string,
  operationId?: string,
  detail?: ProviderAttempt["error_detail"],
): Response {
  return c.json(
    {
      error: {
        type: "upstream_error",
        code,
        message: clientErrorMessage(
          detail,
          code === "budget_exceeded" ? "usage budget exceeded" : code.replaceAll("_", " "),
        ),
        trace_id: c.get("trace_id"),
        ...(operationId ? { operation_id: operationId } : {}),
      },
    },
    status,
  );
}
const OperationSchema = z.strictObject({
  state: z.enum(["dispatching", "accepted", "rejected", "not_sent", "outcome_unknown"]),
  upstreamId: z.string().max(1024).nullable(),
  binding: MediaTaskBindingSchema.optional(),
});
function operationStatus(
  state: string,
  upstreamId: string | null,
  binding?: MediaTaskBinding,
): string {
  return `helm-media-create:v1:${JSON.stringify({ state, upstreamId, binding })}`;
}
function parseOperation(record: ResponsesRegistryRecord) {
  const prefix = "helm-media-create:v1:";
  if (!record.status.startsWith(prefix) || record.status.length > 16384) return null;
  try {
    return OperationSchema.parse(JSON.parse(record.status.slice(prefix.length)));
  } catch {
    return null;
  }
}
export function readNativeMediaOperation(record: ResponsesRegistryRecord) {
  const value = parseOperation(record);
  if (!value) return null;
  return {
    state: value.state === "dispatching" ? "outcome_unknown" : value.state,
    upstream_task_known: value.upstreamId !== null,
  };
}
/** Recover only a durably known upstream ID; this operation never issues a paid POST. */
export async function recoverNativeMediaOperation(
  record: ResponsesRegistryRecord,
  deps: VideosRouteDeps,
): Promise<string | null> {
  const value = parseOperation(record);
  if (!value?.binding || !value.upstreamId || ["not_sent", "rejected"].includes(value.state))
    return null;
  const binding = { ...value.binding, upstreamId: value.upstreamId };
  if (record.responseId !== `${binding.kind}-create:${binding.operationId}`) return null;
  const recovered = {
    ...record,
    responseId: `${binding.kind}:${binding.publicId}`,
    status: encodeMediaTaskBinding(binding),
  };
  if (!decodeMediaTaskBinding(recovered)) return null;
  if (await deps.registry.putIfAbsent(recovered)) return binding.publicId;
  const existing = await deps.registry.get(recovered.responseId, {
    keyId: record.keyId,
    accountId: record.accountId,
  });
  return existing &&
    existing.keyId === record.keyId &&
    existing.accountId === record.accountId &&
    decodeMediaTaskBinding(existing)?.operationId === binding.operationId
    ? binding.publicId
    : null;
}

// Keep internal task IDs in the existing UUID format, including for providers
// that use the operation ID as their own task identity. Caller handles have a
// distinct namespace and are scoped to the same account and key as the row.
export const transcriptionJobOperationPattern =
  /^asr_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function callerTranscriptionOperationId(id: string, identity: MessagesIdentity): string {
  return scopedOperationId("transcription-job", id, identity);
}
export const dreaminaOperationPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function scopedOperationId(
  scope: "transcription-job" | "dreamina-image" | "dreamina-video" | "dreamina-project",
  id: string,
  identity: MessagesIdentity,
) {
  const hex = createHash("sha256")
    .update(JSON.stringify([scope, identity.accountId, identity.keyId, id]))
    .digest("hex");
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// A lost CLI response can still mean a paid submission. Charge one request on
// admission, never on recovery. The shared gate reserves fixed weeks itself.
export async function reserveDreaminaBudget(
  deps: Pick<VideosRouteDeps, "budgetGate" | "reserveRequest">,
  identity: MessagesIdentity,
  nowMs: number,
): Promise<void> {
  const caps = identity.caps?.budget;
  if (!caps) return;
  const keyId = identity.keyId;
  try {
    if (!deps.budgetGate) throw new Error("budget gate unavailable");
    const check = await deps.budgetGate.check({ keyId, caps, nowMs });
    if (!check.overBudget) {
      if (caps.weeklyAnchor != null || caps.requests == null) return;
      if (!deps.reserveRequest) throw new Error("budget reservation unavailable");
      if (await deps.reserveRequest(keyId, caps, nowMs)) return;
    }
  } catch {
    throw new DreaminaError("provider_unavailable", "not_sent");
  }
  throw new DreaminaError("budget_exceeded", "not_sent");
}

export async function createNativeMediaTask(
  c: Context<AppEnv>,
  deps: VideosRouteDeps,
  target: VideoCreateTarget,
  body: Record<string, unknown>,
  identity: MessagesIdentity,
  kind: "video" | "transcription",
  recordStart: (
    status: "ok" | "error",
    errorClass: string | null,
    upstream: Record<string, unknown> | null,
    errorDetail?: ProviderAttempt["error_detail"],
  ) => Promise<void>,
  callerOperation?: string,
  mediaBilling?: AsyncMediaBilling,
): Promise<Response> {
  const profile = target.nativeTask;
  if (
    !profile ||
    !target.providerAccount ||
    !Number.isSafeInteger(profile.queryTtlMs) ||
    profile.queryTtlMs <= 0 ||
    profile.queryTtlMs > MEDIA_TASK_RETENTION_MS
  )
    return error(c, 503, "media_profile_unavailable");
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const operationId = callerOperation
    ? scopedOperationId(
        kind === "video" ? "dreamina-video" : "transcription-job",
        callerOperation,
        identity,
      )
    : randomUUID();
  const receipt = callerOperation ?? operationId;
  const accounting = deps.transcriptionAccounting;
  const caps = identity.caps?.budget;
  const publicId = randomUUID();
  const binding: MediaTaskBinding = {
    version: 1,
    kind,
    publicId,
    operationId,
    providerAlias: target.providerAlias,
    providerName: target.providerName,
    providerModel: target.providerModel,
    providerAccount: target.providerAccount,
    laneName: target.laneName ?? null,
    profile: profile.profile,
    endpointIdentity: profile.endpointIdentity,
    dreaminaProjectId: profile.dreaminaProjectId,
    upstreamId: profile.clientAssignedRequestId ? operationId : "pending",
    state: "queued",
    queryExpiresAt: startedAt + profile.queryTtlMs,
    artifactExpiresAt: null,
    mediaBilling,
  };
  const reservation: ResponsesRegistryRecord = {
    responseId: `${kind}-create:${operationId}`,
    accountId: identity.accountId,
    keyId: identity.keyId,
    providerAlias: target.providerAlias,
    providerName: target.providerName,
    providerModel: target.providerModel,
    providerProtocol: null,
    providerAccount: target.providerAccount,
    selectedLane: kind,
    createdAt: startedAt,
    expiresAt: startedAt + MEDIA_TASK_RETENTION_MS,
    status: operationStatus(
      "dispatching",
      profile.clientAssignedRequestId ? operationId : null,
      binding,
    ),
  };
  try {
    if (!(await deps.registry.putIfAbsent(reservation)))
      return profile.profile === "dreamina"
        ? error(c, 409, "idempotency_conflict", receipt)
        : callerOperation
          ? error(c, 503, "outcome_unknown", receipt)
          : error(c, 503, "registry_unavailable");
  } catch {
    return error(c, 503, "registry_unavailable");
  }
  let spend: MediaSpendRecord | undefined;
  if (kind === "transcription" && (caps?.spendUsd ?? 0) > 0) {
    try {
      if (!accounting) throw new SpeechAccountingError("media_accounting_unavailable");
      let channelCount: number | undefined;
      if (target.pricing?.billing?.asyncJobCeiling?.maxChannels !== undefined) {
        if (profile.profile !== "bailian")
          throw new SpeechAccountingError("media_pricing_unavailable");
        const parsed = BailianTranscriptionRequestSchema.safeParse({
          ...body,
          model: target.providerModel,
        });
        if (!parsed.success) throw new SpeechAccountingError("media_pricing_unavailable");
        channelCount = parsed.data.parameters?.channel_id?.length ?? 1;
      }
      spend = await accounting.reserveAsync({
        id: reservation.responseId,
        keyId: identity.keyId,
        alias: target.providerAlias,
        model: target.providerModel,
        accountId: target.providerAccount,
        channelCount,
        pricing: target.pricing,
        caps,
      });
    } catch (cause) {
      const code =
        cause instanceof SpeechAccountingError ? cause.code : "media_accounting_unavailable";
      try {
        await deps.registry.put({
          ...reservation,
          status: operationStatus("not_sent", null, binding),
        });
      } catch {
        return error(c, 503, "registry_unavailable", receipt);
      }
      return error(
        c,
        code === "budget_exceeded" ? 429 : code === "media_pricing_unavailable" ? 422 : 503,
        code,
        receipt,
      );
    }
  }
  let upstreamId: string | null = profile.clientAssignedRequestId ? operationId : null;
  try {
    if (profile.profile === "dreamina") await reserveDreaminaBudget(deps, identity, startedAt);
    const raw = await target.client.create(
      { ...body, model: target.providerModel },
      requestSignal(c),
      undefined,
      profile.clientAssignedRequestId ? operationId : undefined,
    );
    const returnedId = profile.parseCreated(raw);
    if (profile.clientAssignedRequestId && returnedId !== operationId)
      throw new Error("media request identity mismatch");
    upstreamId = returnedId;
    if (!upstreamId || upstreamId.length > 1024) throw new Error("invalid accepted task");
    binding.upstreamId = upstreamId;
    await deps.registry.put({
      ...reservation,
      status: operationStatus("accepted", upstreamId, binding),
    });
    const mapped = await deps.registry.putIfAbsent({
      ...reservation,
      responseId: `${kind}:${publicId}`,
      status: encodeMediaTaskBinding(binding),
    });
    if (!mapped) throw new Error("task binding unavailable");
    await recordStart("ok", null, raw);
    if (profile.profile !== "dreamina" && deps.settleBudget && identity.caps?.budget) {
      try {
        await deps.settleBudget(
          identity.keyId,
          spend ? { ...identity.caps.budget, spendUsd: null } : identity.caps.budget,
          { requests: 1, tokens: 0, costUsd: null },
          now(),
        );
      } catch {
        /* A post-create accounting error cannot replay the paid write. */
      }
    }
    return c.json({ request_id: publicId, status: "queued" });
  } catch (cause) {
    const evidence = z
      .object({
        providerRaw: z.object({
          response: z.object({
            task_id: z.string().min(1).max(1024).optional(),
            output: z.object({ task_id: z.string().min(1).max(1024) }).optional(),
          }),
        }),
      })
      .safeParse(cause);
    if (upstreamId === null && evidence.success)
      upstreamId =
        evidence.data.providerRaw.response.output?.task_id ??
        evidence.data.providerRaw.response.task_id ??
        null;
    const rejected =
      cause !== null &&
      typeof cause === "object" &&
      "outcome" in cause &&
      cause.outcome === "rejected";
    const notSent =
      cause !== null &&
      typeof cause === "object" &&
      "outcome" in cause &&
      cause.outcome === "not_sent";
    if (spend) {
      try {
        await accounting?.markAsyncOutcome(spend, notSent);
      } catch {
        deps.log?.("media.transcription_accounting_failed", { operation_id: operationId });
      }
    }
    try {
      await deps.registry.put({
        ...reservation,
        status: operationStatus(
          rejected ? "rejected" : notSent ? "not_sent" : "outcome_unknown",
          rejected || notSent ? null : upstreamId,
          binding,
        ),
      });
    } catch {
      /* The pre-dispatch durable reservation remains for reconciliation. */
    }
    const detail = errorDetailOf(cause);
    await recordStart(
      "error",
      rejected ? "upstream_rejected" : notSent ? "not_sent" : "outcome_unknown",
      null,
      detail,
    );
    if (cause instanceof DreaminaError) return error(c, cause.status, cause.code, receipt);
    return error(
      c,
      rejected ? 400 : 503,
      rejected ? "upstream_rejected" : notSent ? "upstream_not_sent" : "outcome_unknown",
      receipt,
      detail,
    );
  }
}
export async function pollNativeMediaTask(
  c: Context<AppEnv>,
  deps: VideosRouteDeps,
  record: ResponsesRegistryRecord,
  identity: MessagesIdentity,
  kind: "video" | "transcription",
  requestId: string,
): Promise<Response> {
  const binding = decodeMediaTaskBinding(record);
  if (!binding || binding.kind !== kind || binding.publicId !== requestId)
    return error(c, 502, "invalid_task_binding");
  const blocked = createBlockedModelMatcher(identity.caps?.blockedModels);
  if (
    blocked &&
    [binding.providerAlias, binding.providerModel, binding.laneName].some(
      (v) => v !== null && blocked.matches(v),
    )
  )
    return error(c, 403, "model_blocked");
  if (
    binding.laneName !== null &&
    identity.caps?.allowedLanes != null &&
    !identity.caps.allowedLanes.includes(binding.laneName)
  )
    return error(c, 403, "lane_not_allowed");
  if (binding.laneName === null && identity.caps?.allowCustomModel !== true)
    return error(c, 403, "model_not_found");
  const now = (deps.now ?? Date.now)();
  if (now >= binding.queryExpiresAt) return error(c, 410, "task_query_expired");
  const client = await deps.resolver.poll(record);
  if (!client?.nativeTask) return error(c, 503, "provider_unavailable");
  if (
    client.nativeTask.endpointIdentity !== binding.endpointIdentity ||
    client.nativeTask.profile !== binding.profile
  )
    return error(c, 409, "task_provider_changed");
  const recordFailure = (cause: unknown) =>
    recordUpstreamFailure(deps.record, {
      keyId: identity.keyId,
      alias: binding.providerAlias,
      model: binding.providerModel,
      operation: `${kind}_poll`,
      error: cause,
      requestId: c.get("request_id"),
      traceId: c.get("trace_id"),
    });
  try {
    const signal = requestSignal(c);
    const raw = await client.retrieve(binding.upstreamId, signal);
    const normalized = client.nativeTask.normalize(raw, binding.upstreamId, binding.providerModel);
    const parsed = ResultSchema.safeParse(normalized);
    if (!parsed.success) {
      await recordFailure(new UpstreamError("upstream_error", "invalid task result", raw));
      return error(c, 502, "invalid_task_result");
    }
    let result = parsed.data;
    if (result.status === "failed")
      await recordFailure(new UpstreamError("upstream_error", "upstream task failed", raw));
    if (result.status === "done" && (kind === "video" ? !result.video : !result.transcription))
      return error(c, 502, "missing_task_artifact");
    if (result.video && new URL(result.video.url).protocol !== "https:")
      return error(c, 502, "invalid_artifact_url");
    if (kind === "transcription" && !["queued", "in_progress"].includes(result.status)) {
      try {
        const accounting = deps.transcriptionAccounting;
        const spend = await accounting?.asyncReceipt(
          `${kind}-create:${binding.operationId}`,
          identity.keyId,
        );
        const usage = AudioTranscriptionResultSchema.shape.usage.safeParse(result.usage).data;
        if (
          spend &&
          (spend.state === "reserved" ||
            (spend.state === "outcome_unknown" && spend.usage === null && usage))
        ) {
          await accounting?.markAsyncOutcome(spend, false, usage);
        }
      } catch {
        deps.log?.("media.transcription_accounting_failed", { operation_id: binding.operationId });
      }
    }
    if (
      result.status === "done" &&
      binding.mediaBilling &&
      ((kind === "video" &&
        ((binding.profile === "bailian" && binding.mediaBilling.profile === "wan") ||
          (binding.profile === "minimax" && binding.mediaBilling.profile === "minimax"))) ||
        (kind === "transcription" &&
          ((binding.profile === "bailian" &&
            ["fun-asr", "qwen-asr"].includes(binding.mediaBilling.profile)) ||
            (binding.profile === "doubao" && binding.mediaBilling.profile === "doubao-asr"))))
    ) {
      await applyAsyncMediaCost(
        deps,
        record,
        kind,
        binding.mediaBilling,
        raw,
        (deps.now ?? Date.now)(),
      );
    }
    if (client.nativeTask.materialize && result.status === "done") {
      const enriched = await client.nativeTask.materialize(raw, signal);
      result = ResultSchema.parse(
        client.nativeTask.normalize(enriched, binding.upstreamId, binding.providerModel),
      );
    }
    try {
      await deps.registry.put({
        ...record,
        status: encodeMediaTaskBinding({
          ...binding,
          state: result.status,
          artifactExpiresAt: result.artifact_expires_at ?? null,
        }),
      });
    } catch {
      deps.log?.("media.task_state_update_failed", { request_id: requestId });
    }
    if (binding.profile === "dreamina") c.header("Cache-Control", "no-store");
    return c.json({ request_id: requestId, ...result });
  } catch (cause) {
    await recordFailure(cause);
    return error(c, 502, "task_query_failed", undefined, errorDetailOf(cause));
  }
}
