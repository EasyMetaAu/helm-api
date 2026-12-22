import {
  type BudgetCaps,
  type ClientKind,
  classifyClient,
  createBlockedModelMatcher,
  type RateLimitProbe,
  type RealtimeSidebandTarget,
} from "@helm/core";
import type { MediaPricing } from "@helm/shared";
import { z } from "zod";
import type { ConcurrencyGatePort } from "./middleware/concurrency.js";
import { ASR_MODEL, createRealtimeAsr } from "./realtime-asr.js";
import { createRealtimeMeter, type RealtimeTotals } from "./realtime-meter.js";
import type { MessagesIdentity } from "./routes/messages.js";
import { type ServingAccount, withServingAccountCapture } from "./runtime/serving-account.js";

export const BAILIAN_REALTIME_MODEL = "qwen-audio-3.1-realtime-flash";

export function bailianRealtimeTarget(
  baseUrl: string,
  apiKey: string,
  proxy?: RealtimeSidebandTarget["proxy"],
  model = BAILIAN_REALTIME_MODEL,
): RealtimeSidebandTarget {
  const url = new URL("/api-ws/v1/realtime", baseUrl);
  if (url.protocol !== "https:" || !apiKey) throw new Error("Invalid Bailian configuration");
  url.protocol = "wss:";
  if (model !== BAILIAN_REALTIME_MODEL && model !== ASR_MODEL)
    throw Error("unsupported realtime model");
  url.searchParams.set("model", model);
  return { url: url.href, proxy, headers: async () => ({ Authorization: `Bearer ${apiKey}` }) };
}

const Event = z.object({ type: z.string().min(1) }).loose();
export type RealtimeRecord = RealtimeTotals & {
  clientKind: ClientKind;
  model: string;
  keyId: string;
  alias: string;
  servingAccount: ServingAccount | null;
  failed: boolean;
  latencyMs: number;
};
interface Dependencies {
  authenticate(key: string | null, userAgent?: string): Promise<MessagesIdentity | null>;
  resolve(model: string): Promise<{
    alias: string;
    pricing?: MediaPricing;
    connect(): Promise<RealtimeSidebandTarget>;
  } | null>;
  defaultTpm(): number;
  rate(probe: RateLimitProbe): Promise<boolean>;
  reserve(keyId: string, caps: BudgetCaps, now: number): Promise<boolean>;
  concurrencyGate: ConcurrencyGatePort;
  record(result: RealtimeRecord): Promise<void>;
  onFailure(stage: "release" | "telemetry"): void;
}

export interface BailianSession {
  target: RealtimeSidebandTarget;
  signal: AbortSignal;
  observe(text: string, fromUpstream: boolean): boolean;
  finish(failed: boolean): void;
}

export function createBailianRealtime(deps: Dependencies) {
  return async (
    key: string | null,
    userAgent: string | undefined,
    signal: AbortSignal,
    model = BAILIAN_REALTIME_MODEL,
  ): Promise<BailianSession | { status: number; message: string }> => {
    const identity = await deps.authenticate(key, userAgent);
    if (!identity) return { status: 401, message: "missing or invalid API key" };
    const clientKind = classifyClient(userAgent);
    const { keyId, caps } = identity;
    const blocked = createBlockedModelMatcher(caps?.blockedModels);
    const forbidden = { status: 403, message: "realtime model not allowed for this key" };
    if (!caps?.allowCustomModel || caps.allowedLanes != null || blocked?.matches(model))
      return forbidden;
    // Neither the turn count nor the token cost is known before a duplex stream starts.
    if (
      caps.budget?.tokens != null ||
      caps.budget?.spendUsd != null ||
      (caps.rateLimit?.tpm ?? deps.defaultTpm()) > 0
    )
      return { status: 422, message: "realtime cannot enforce token or spend limits" };
    if (
      !(await deps.rate({ keyId, override: caps.rateLimit, estimatedTokens: 0, now: Date.now() }))
    )
      return { status: 429, message: "rate limit exceeded" };
    const lease = await deps.concurrencyGate.acquire({
      keyId,
      limit: caps.concurrencyLimit ?? null,
      signal,
      maxHoldMs: 0,
    });
    if (!lease.ok)
      return {
        status: lease.reason === "unavailable" ? 503 : 429,
        message: "realtime concurrency unavailable",
      };
    const release = async () => {
      try {
        await lease.release();
      } catch {
        deps.onFailure("release");
      }
    };
    let handedOff = false;
    try {
      const active = lease.signal ? AbortSignal.any([signal, lease.signal]) : signal;
      active.throwIfAborted();
      const binding = await deps.resolve(model);
      if (!binding) return { status: 503, message: "Bailian realtime unavailable" };
      if (blocked?.matches(binding.alias)) return forbidden;
      const now = Date.now();
      if (caps.budget?.requests != null && !(await deps.reserve(keyId, caps.budget, now)))
        return { status: 429, message: "request budget exceeded" };
      active.throwIfAborted();
      const { result: target, servingAccount } = await withServingAccountCapture(binding.connect);
      const meter = createRealtimeMeter(model, binding.pricing);
      const asr = model === ASR_MODEL ? createRealtimeAsr(binding.pricing) : null;
      let failed = false;
      let finished = false;
      handedOff = true;
      return {
        target,
        signal: active,
        observe(text, fromUpstream) {
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            return false;
          }
          const parsed = Event.safeParse(raw);
          if (!parsed.success) return false;
          const event = parsed.data;
          if (asr) {
            if (
              fromUpstream &&
              (event.type === "error" ||
                event.type === "conversation.item.input_audio_transcription.failed")
            )
              failed = true;
            return asr.observe(event, fromUpstream);
          }
          if (!fromUpstream) return true;
          if (event.type === "error") failed = true;
          if (event.type === "response.done") {
            const response = event.response;
            if (
              response &&
              typeof response === "object" &&
              "status" in response &&
              response.status === "failed"
            )
              failed = true;
            meter.observe(
              response && typeof response === "object" && "usage" in response
                ? response.usage
                : null,
            );
          }
          return true;
        },
        finish(error) {
          if (finished) return;
          finished = true;
          void release();
          void deps
            .record({
              ...(asr?.result() ?? meter.result()),
              clientKind,
              model,
              keyId,
              alias: binding.alias,
              servingAccount,

              failed: failed || error,
              latencyMs: Date.now() - now,
            })
            .catch(() => deps.onFailure("telemetry"));
        },
      };
    } finally {
      if (!handedOff) await release();
    }
  };
}
