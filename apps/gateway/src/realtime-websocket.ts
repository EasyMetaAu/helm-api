import { type IncomingMessage, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import {
  providerErrorScrubber,
  type RealtimeSidebandTarget,
  runtimeMemoryBudget,
  UpstreamError,
} from "@helm/core";
import WebSocket, { WebSocketServer } from "ws";
import {
  BAILIAN_REALTIME_MODEL,
  type BailianSession,
  type createBailianRealtime,
} from "./bailian-realtime.js";
import { codexWebSocketAgent } from "./codex-responses-websocket.js";
import { HelmHttpError } from "./middleware/error-handler.js";
import { ASR_MODEL } from "./realtime-asr.js";
import type { RealtimeCallRegistry } from "./realtime-call-registry.js";
import { type BodyMemoryAdmission, createBodyMemoryAdmission } from "./runtime/memory-admission.js";
import { websocketUpstreamError } from "./websocket-upstream-error.js";

const DEFAULT_MAX_REALTIME_CONNECTIONS = 128;
const DEFAULT_REALTIME_IDLE_TIMEOUT_MS = 30 * 60_000;

export interface RealtimeWebSocketBridge {
  close(): Promise<void>;
}

export interface RealtimeWebSocketUpgradeServer {
  on(event: "upgrade", listener: UpgradeListener): unknown;
  off(event: "upgrade", listener: UpgradeListener): unknown;
}

type UpgradeListener = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

export interface RealtimeWebSocketBridgeOptions {
  server: RealtimeWebSocketUpgradeServer;
  registry: RealtimeCallRegistry;
  resolveKey(credential: string | null, userAgent?: string): Promise<string | null>;
  prepareBailian?: ReturnType<typeof createBailianRealtime>;
  memoryAdmission?: BodyMemoryAdmission;
  /** Optional test/embedding limit for bytes retained by `ws` before `message`. */
  maxPayloadBytes?: number;
  /** Optional test/embedding limit for active plus preflight realtime sessions. */
  maxConnections?: number;
  /** Optional test/embedding limit for an inactive realtime websocket session. */
  idleSessionTimeoutMs?: number;
}

interface PendingUpstream {
  meter?: RealtimeSidebandTarget["meter"];
  socket: WebSocket;
  pending: Array<{ data: WebSocket.RawData; isBinary: boolean }>;
  scrubText(text: string): string;
  stopQueue(): void;
  recordError(error: unknown): void;
}

class UpstreamUpgradeError extends UpstreamError {
  constructor(
    readonly status: number,
    error: UpstreamError,
  ) {
    super(error.errorClass, error.message, error.providerRaw, status, error.upstreamHeaders);
  }
}

function realtimeRoute(
  raw: string | undefined,
): { callId: string } | { model: string | null } | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, "http://helm.internal");
    if (url.pathname === "/v1/realtime") {
      const params = url.searchParams;
      if (params.has("model")) return { model: params.size === 1 ? params.get("model") : null };
      const callId = params.get("call_id");
      return callId === null ? null : { callId };
    }
    const live = /^\/v1\/live\/([^/]+)$/.exec(url.pathname);
    return live ? { callId: decodeURIComponent(live[1] ?? "") } : null;
  } catch {
    return null;
  }
}

export function isRealtimeWebSocketPath(raw: string | undefined): boolean {
  return realtimeRoute(raw) !== null;
}

function bearer(request: IncomingMessage): string | null {
  const raw = request.headers.authorization;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value ? (/^Bearer\s+(.+)$/.exec(value)?.[1] ?? null) : null;
}

async function rejectUpgrade(socket: Duplex, status: number, message: string): Promise<void> {
  const body = JSON.stringify({ error: { type: "invalid_request_error", message } });
  const response = [
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}`,
    "Connection: close",
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "",
    body,
  ].join("\r\n");
  await new Promise<void>((resolve) => socket.end(response, resolve));
}

function rawBytes(data: WebSocket.RawData): number {
  return Array.isArray(data)
    ? data.reduce((total, chunk) => total + chunk.byteLength, 0)
    : data.byteLength;
}

function forwardedCloseCode(code: number): number {
  return code === 1000 ||
    (code >= 1001 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999)
    ? code
    : 1000;
}

async function openUpstream(
  target: RealtimeSidebandTarget,
  maxPayload: number,
  userAgent: string | undefined,
  signal?: AbortSignal,
): Promise<PendingUpstream> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      target.assertCurrent?.();
      const headers = new Headers(await target.headers());
      target.assertCurrent?.();
      signal?.throwIfAborted();
      const scrub = providerErrorScrubber(
        { baseUrl: target.url },
        headers.get("Authorization") ?? undefined,
      );
      const recordError = (error: unknown) => {
        void target.recordError?.(error).catch(() => {});
      };
      if (target.forwardClientUserAgent) headers.set("user-agent", userAgent ?? "");
      return await new Promise<PendingUpstream>((resolve, reject) => {
        const pending: PendingUpstream["pending"] = [];
        let pendingBytes = 0;
        const socket = new WebSocket(target.url, {
          headers: Object.fromEntries(headers),
          agent: codexWebSocketAgent(target.proxy),
          perMessageDeflate: false,
          maxPayload,
          handshakeTimeout: 60_000,
          signal,
        });
        const queue = (data: WebSocket.RawData, isBinary: boolean) => {
          pendingBytes += rawBytes(data);
          if (maxPayload > 0 && pendingBytes > maxPayload) {
            socket.close(1009, "pending response too large");
            return;
          }
          pending.push({ data, isBinary });
        };
        socket.on("message", queue);
        socket.once("open", () =>
          resolve({
            meter: target.meter,
            socket,
            pending,
            scrubText: (text) => scrub(text) as string,
            stopQueue: () => socket.off("message", queue),
            recordError: (error) =>
              recordError(
                error instanceof UpstreamError
                  ? new UpstreamError(
                      error.errorClass,
                      error.message,
                      scrub(error.providerRaw),
                      error.upstreamStatus,
                      error.upstreamHeaders,
                    )
                  : error,
              ),
          }),
        );
        socket.once("unexpected-response", (request, response) => {
          void websocketUpstreamError(response, headers.get("Authorization") ?? undefined).then(
            (error) => {
              reject(new UpstreamUpgradeError(response.statusCode ?? 502, error));
              request.socket?.destroy();
            },
          );
        });
        socket.once("error", reject);
      });
    } catch (cause) {
      if (
        attempt === 0 &&
        cause instanceof UpstreamUpgradeError &&
        cause.status === 401 &&
        target.onUnauthorized
      ) {
        target.onUnauthorized();
        continue;
      }
      if (cause instanceof UpstreamUpgradeError && cause.status === 401) {
        target.onCredentialFailure?.(401);
      }
      await target.recordError?.(cause).catch(() => {});
      throw cause;
    }
  }
}

export function installRealtimeWebSocketBridge(
  options: RealtimeWebSocketBridgeOptions,
): RealtimeWebSocketBridge {
  const memoryBudget = runtimeMemoryBudget();
  const admission =
    options.memoryAdmission ??
    createBodyMemoryAdmission({
      activeRequestBytes: memoryBudget.websocketIngressBytes,
      jsonAmplification: 1,
      minRequestChargeBytes: 1,
    });
  const websocketMaxPayloadBytes = Math.max(
    1,
    Math.floor(options.maxPayloadBytes ?? memoryBudget.responseCaptureBytes),
  );
  const websocketMaxConnections = Math.max(
    1,
    Math.floor(options.maxConnections ?? DEFAULT_MAX_REALTIME_CONNECTIONS),
  );
  const websocketIdleSessionTimeoutMs = Math.max(
    1,
    Math.floor(options.idleSessionTimeoutMs ?? DEFAULT_REALTIME_IDLE_TIMEOUT_MS),
  );
  const websocketServer = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: websocketMaxPayloadBytes,
  });
  const upstreams = new Set<WebSocket>();
  const preflightControllers = new Set<AbortController>();
  let closed = false;

  const bind = (client: WebSocket, pending: PendingUpstream, session?: BailianSession) => {
    const upstream = pending.socket;
    pending.stopQueue();
    upstreams.add(upstream);
    let closing = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearIdleTimer = () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
    };
    const closeBoth = (code: number, reason: string, failed = code === 1011 || code === 1013) => {
      if (closing) return;
      closing = true;
      session?.signal.removeEventListener("abort", onLeaseLoss);
      session?.finish(failed);
      pending.meter?.finish();
      clearIdleTimer();
      const forwardedCode = forwardedCloseCode(code);
      if (client.readyState === WebSocket.OPEN) client.close(forwardedCode, reason);
      else if (client.readyState !== WebSocket.CLOSED) client.terminate();
      if (upstream.readyState === WebSocket.OPEN) upstream.close(forwardedCode, reason);
      else if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate();
    };
    const onLeaseLoss = () => closeBoth(1013, "realtime lease lost");
    session?.signal.addEventListener("abort", onLeaseLoss, { once: true });
    const armIdleTimer = () => {
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        closeBoth(1001, "realtime websocket session idle timeout");
      }, websocketIdleSessionTimeoutMs);
      idleTimer.unref?.();
    };
    const relay = (destination: WebSocket, data: WebSocket.RawData, isBinary: boolean) => {
      if (closing) return;
      if (session) {
        const text = data.toString();
        if (isBinary || !session.observe(text, destination === client)) {
          closeBoth(destination === client ? 1011 : 1007, "expected JSON event");
          return;
        }
        if (destination === client) {
          const safe = pending.scrubText(text);
          if (safe !== text) data = Buffer.from(safe);
        }
        if (destination.bufferedAmount + rawBytes(data) > websocketMaxPayloadBytes) {
          closeBoth(1013, "realtime peer too slow");
          return;
        }
      } else if (destination === client && !isBinary) {
        try {
          const raw: unknown = JSON.parse(data.toString());
          if (raw && typeof raw === "object" && "type" in raw && raw.type === "response.done") {
            const response = "response" in raw ? raw.response : null;
            pending.meter?.observe(
              response && typeof response === "object" && "usage" in response
                ? response.usage
                : null,
            );
          }
          if (raw && typeof raw === "object" && "type" in raw && raw.type === "error") {
            pending.recordError(
              new UpstreamError("upstream_error", "realtime upstream error", raw),
            );
          }
        } catch {
          /* Non-JSON events are forwarded unchanged. */
        }
      }
      // Size/capacity checks are disabled; maintenance pause remains.
      const acquired = admission.acquire(rawBytes(data));
      if (!acquired.ok) {
        closeBoth(1013, "database maintenance in progress");
        return;
      }
      if (destination.readyState !== WebSocket.OPEN) {
        acquired.lease.release();
        closeBoth(1011, "realtime peer closed");
        return;
      }
      destination.send(data, { binary: isBinary }, (error) => {
        acquired.lease.release();
        if (error) closeBoth(1011, "realtime relay failed");
      });
    };
    client.on("message", (data, isBinary) => {
      armIdleTimer();
      relay(upstream, data, isBinary);
    });
    upstream.on("message", (data, isBinary) => {
      armIdleTimer();
      relay(client, data, isBinary);
    });
    client.on("close", (code, reason) => closeBoth(code, session ? "" : reason.toString(), false));
    upstream.on("close", (code, reason) =>
      closeBoth(
        session && code === 1006 ? 1011 : code,
        session ? "" : reason.toString(),
        ![1000, 1001, 1005].includes(code),
      ),
    );
    client.on("error", () => closeBoth(1011, "realtime client error", false));
    upstream.on("error", () => closeBoth(1011, "realtime upstream error"));
    upstream.on("close", () => {
      clearIdleTimer();
      upstreams.delete(upstream);
    });
    armIdleTimer();
    for (const frame of pending.pending) relay(client, frame.data, frame.isBinary);
  };

  const onUpgrade: UpgradeListener = (request, socket, head) => {
    const route = realtimeRoute(request.url);
    if (!route) return;
    if (websocketServer.clients.size + preflightControllers.size >= websocketMaxConnections) {
      const onRejectedSocketError = () => socket.destroy();
      socket.once("error", onRejectedSocketError);
      void rejectUpgrade(socket, 503, "realtime websocket capacity is temporarily exhausted")
        .catch(() => socket.destroy())
        .finally(() => socket.off("error", onRejectedSocketError));
      return;
    }
    const preflightController = new AbortController();
    preflightControllers.add(preflightController);
    const onSocketError = () => {
      preflightController.abort();
      socket.destroy();
    };
    const onSocketClose = () => preflightController.abort();
    socket.on("error", onSocketError);
    socket.on("close", onSocketClose);
    void (async () => {
      if ("model" in route) {
        if (!route.model) return rejectUpgrade(socket, 400, "expected a single model parameter");
        if (
          (route.model !== BAILIAN_REALTIME_MODEL && route.model !== ASR_MODEL) ||
          !options.prepareBailian
        )
          return rejectUpgrade(socket, 404, "unknown realtime model");
        const session = await options.prepareBailian(
          bearer(request),
          request.headers["user-agent"],
          preflightController.signal,
          route.model,
        );
        if ("status" in session) return rejectUpgrade(socket, session.status, session.message);
        let upstream: PendingUpstream | undefined;
        let attached = false;
        try {
          upstream = await openUpstream(
            session.target,
            websocketMaxPayloadBytes,
            undefined,
            session.signal,
          );
          const pending = upstream;
          if (
            closed ||
            socket.destroyed ||
            session.signal.aborted ||
            pending.socket.readyState !== WebSocket.OPEN
          )
            throw new Error("realtime connection unavailable");
          websocketServer.handleUpgrade(request, socket, head, (client) => {
            bind(client, pending, session);
            attached = true;
            websocketServer.emit("connection", client, request);
          });
        } finally {
          if (!attached) {
            upstream?.socket.terminate();
            session.finish(true);
          }
        }
        return;
      }
      const { callId } = route;
      const keyId = await options.resolveKey(bearer(request), request.headers["user-agent"]);
      if (!keyId) {
        await rejectUpgrade(socket, 401, "missing or invalid API key");
        return;
      }
      const call = options.registry.take(callId, keyId);
      if (!call.ok) {
        await rejectUpgrade(socket, 404, "realtime call not found");
        return;
      }
      let upstream: PendingUpstream;
      try {
        upstream = await openUpstream(
          call.target,
          websocketMaxPayloadBytes,
          request.headers["user-agent"],
        );
      } catch (cause) {
        // Stale tickets must not be restored for a later attempt through the old proxy.
        try {
          call.target.assertCurrent?.();
          options.registry.put(callId, keyId, call.target);
        } catch {
          /* retired account transport */
        }
        throw cause;
      }
      if (closed || socket.destroyed) {
        upstream.socket.terminate();
        // Stale tickets must not be restored for a later attempt through the old proxy.
        try {
          call.target.assertCurrent?.();
          options.registry.put(callId, keyId, call.target);
        } catch {
          /* retired account transport */
        }
        return;
      }
      websocketServer.handleUpgrade(request, socket, head, (client) => {
        websocketServer.emit("connection", client, request);
        bind(client, upstream);
      });
    })()
      .catch(async (cause: unknown) => {
        if (socket.destroyed) return;
        if ("model" in route) {
          const status = cause instanceof HelmHttpError ? cause.helm.http_status : 502;
          await rejectUpgrade(socket, status, "realtime connection unavailable").catch(() =>
            socket.destroy(),
          );
          return;
        }
        const message = cause instanceof Error ? cause.message : "realtime websocket failed";
        await rejectUpgrade(
          socket,
          cause instanceof HelmHttpError
            ? cause.helm.http_status
            : cause instanceof UpstreamError
              ? cause.httpStatus
              : 502,
          message,
        ).catch(() => socket.destroy());
      })
      .finally(() => {
        preflightControllers.delete(preflightController);
        socket.off("error", onSocketError);
        socket.off("close", onSocketClose);
      });
  };
  options.server.on("upgrade", onUpgrade);

  return {
    async close() {
      if (closed) return;
      closed = true;
      options.server.off("upgrade", onUpgrade);
      for (const controller of preflightControllers) controller.abort();
      for (const socket of websocketServer.clients) socket.terminate();
      for (const socket of upstreams) socket.terminate();
      await new Promise<void>((resolve) => websocketServer.close(() => resolve()));
    },
  };
}
