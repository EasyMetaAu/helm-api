import {
  createKeyedSemaphore,
  type DistributedKeyedSemaphore,
  type KeyedSemaphore,
} from "@helm/core";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../app.js";
import { openAIErrorEnvelope } from "./error-handler.js";
import { requestSignal } from "./limits.js";

// Per-API-key concurrency overflow queue (issue #93, feature A). Glue ONLY: the
// counting semaphore (FIFO handoff, timeout, abort, watchdog) lives in core;
// this layer reads the live runtime settings, computes the effective queue
// capacity, and renders the 429. Position is a contract: AFTER auth (needs the
// resolved key_id + per-key limit) and AFTER rate-limit (a hard-rejected request
// must not occupy a queue slot), BEFORE classify/route.

export interface ConcurrencyGateConfig {
  enabled: boolean;
  // Fixed process-wide cap for memory-heavy provider work. Unlike the optional
  // per-key queue, this also protects keys whose concurrency_limit is null.
  globalLimit?: number;
  // 固定最小排队数: fixed minimum queue capacity per key.
  minSize: number;
  // 排队数倍数: effective max queue = multiplier > 0
  //   ? MAX(floor(multiplier × limit), minSize) : minSize.
  multiplier: number;
  // 排队超时: max wait for a slot before the 429.
  waitTimeoutMs: number;
}

export type ConcurrencyAcquireResult =
  | { ok: true; signal?: AbortSignal; release: () => void | Promise<void> }
  | {
      ok: false;
      reason: "queue_full" | "timeout" | "aborted" | "unavailable";
      retryAfterSeconds: number;
    };

// Injected into the self-auth routes (messages / responses / gemini) the same
// way their RateLimiterPort is — and consumed by concurrencyMiddleware for the
// chat surface. One port, every entrypoint.
export interface ConcurrencyGatePort {
  acquire(args: {
    keyId: string;
    limit: number | null;
    signal: AbortSignal;
    /** A long-lived socket releases its own local slot on close. */
    maxHoldMs?: number;
  }): Promise<ConcurrencyAcquireResult>;
}

export interface ConcurrencyGateDeps {
  semaphore: KeyedSemaphore | DistributedKeyedSemaphore;
  // Live settings thunk (re-bound by the admin PUT) — read fresh on every
  // acquire so the toggle/knobs apply without a restart.
  getConfig: () => ConcurrencyGateConfig;
}

export function createConcurrencyGate(deps: ConcurrencyGateDeps): ConcurrencyGatePort {
  // Memory capacity belongs to this process, not the distributed API-key store.
  const globalSemaphore = createKeyedSemaphore();
  return {
    async acquire({ keyId, limit, signal, maxHoldMs }) {
      const cfg = deps.getConfig();
      let keyRelease: (() => void | Promise<void>) | undefined;
      let globalRelease: (() => void) | undefined;
      let acquiredSignal = signal;
      let handedOff = false;
      try {
        if (cfg.enabled && limit !== null && limit > 0) {
          const result = await deps.semaphore.acquire({
            key: keyId,
            limit,
            maxQueue:
              cfg.multiplier > 0
                ? Math.max(Math.floor(cfg.multiplier * limit), cfg.minSize)
                : cfg.minSize,
            timeoutMs: cfg.waitTimeoutMs,
            signal,
            maxHoldMs,
          });
          if (!result.ok)
            return {
              ok: false,
              reason: result.reason,
              retryAfterSeconds: result.reason === "queue_full" ? 1 : 5,
            };
          keyRelease = result.release;
          acquiredSignal = "signal" in result ? AbortSignal.any([signal, result.signal]) : signal;
        }
        // The existing queue toggle is the master switch. A global limit is
        // inert while queueing is disabled, just like the per-key limit.
        if (cfg.enabled && (cfg.globalLimit ?? 0) > 0) {
          const result = await globalSemaphore.acquire({
            key: "global",
            limit: cfg.globalLimit ?? 0,
            maxQueue: cfg.minSize,
            timeoutMs: cfg.waitTimeoutMs,
            signal: acquiredSignal,
            // A long-running stream still owns memory. Only its lifecycle may
            // release the slot; the request deadline handles abandoned work.
            maxHoldMs: 0,
          });
          if (!result.ok)
            return {
              ok: false,
              reason: result.reason,
              retryAfterSeconds: result.reason === "queue_full" ? 1 : 5,
            };
          globalRelease = result.release;
        }
        handedOff = true;
        return {
          ok: true,
          signal: acquiredSignal,
          release: async () => {
            globalRelease?.();
            await keyRelease?.();
          },
        };
      } finally {
        if (!handedOff) {
          globalRelease?.();
          await keyRelease?.();
        }
      }
    },
  };
}

declare module "hono" {
  interface ContextVariableMap {
    // Streaming claim (chat route): streamSSE returns its Response BEFORE the
    // stream body finishes, so the middleware's own finally would release a
    // streamed request's slot too early. The route CLAIMS the lease right
    // before returning streamSSE and releases it inside the stream's finally;
    // an unclaimed lease (non-stream, or a throw before the stream started) is
    // released by the middleware. Releases are idempotent either way.
    concurrencyClaim?: () => () => void | Promise<void>;
    // Self-auth surfaces (messages / responses / gemini): the HANDLER acquires
    // (auth happens inside it) and parks the release here; the route-scoped
    // concurrencyReleaseGuard frees an unclaimed lease on ANY exit path. A
    // stream handler claims by clearing this var and releasing in its own
    // finally instead.
    concurrencyRelease?: (() => void | Promise<void>) | undefined;
  }
}

// Release guard for the SELF-AUTH routes (messages / responses / gemini), where
// auth — and therefore the acquire — happens inside the handler. Registered on
// the route path BEFORE the handler: whatever the handler parks on
// `concurrencyRelease` is freed here on every exit path, including a throw into
// onError. Stream handlers claim the lease (clear the var) and release in their
// own finally, since this guard runs as soon as the Response is returned —
// before the stream body has finished. Releases are idempotent.
async function releaseClaim(c: Context<AppEnv>): Promise<void> {
  const release = c.get("concurrencyRelease");
  c.set("concurrencyRelease", undefined);
  await release?.();
}

export function concurrencyReleaseGuard(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    try {
      await next();
    } finally {
      await releaseClaim(c);
    }
  };
}

export function concurrencyMiddleware(gate: ConcurrencyGatePort): MiddlewareHandler {
  return async (c, next) => {
    const identity = c.get("identity") as
      | { keyId?: string; caps?: { concurrencyLimit?: number | null } }
      | undefined;
    const keyId = identity?.keyId;
    // No resolved identity — nothing to gate; downstream handles auth.
    if (keyId === undefined) {
      await next();
      return;
    }
    const acquired = await gate.acquire({
      keyId,
      limit: identity?.caps?.concurrencyLimit ?? null,
      signal: requestSignal(c as never),
    });
    if (!acquired.ok) {
      if (acquired.reason === "unavailable") {
        const { status, body } = openAIErrorEnvelope({
          error_class: "lane_unavailable",
          message: "concurrency lease unavailable",
          trace_id: c.get("trace_id") ?? "unknown",
        });
        return c.json(body, status as ContentfulStatusCode);
      }
      c.header("retry-after", String(acquired.retryAfterSeconds));
      return c.json(
        {
          error: {
            type: "rate_limited" as const,
            message:
              acquired.reason === "queue_full"
                ? "concurrency queue is full"
                : "timed out waiting for a concurrency slot",
            limited_by: "concurrency",
            retry_after_seconds: acquired.retryAfterSeconds,
          },
        },
        429 as ContentfulStatusCode,
      );
    }
    // The lease manager's signal includes ownership loss. Compose it with the
    // preexisting timeout/client signal so all downstream paths use one signal.
    c.set(
      "concurrency_signal",
      AbortSignal.any([requestSignal(c as never), acquired.signal ?? c.req.raw.signal]),
    );
    let claimed = false;
    c.set("concurrencyClaim", () => {
      claimed = true;
      return acquired.release;
    });
    try {
      await next();
    } finally {
      if (!claimed) await acquired.release();
    }
  };
}
