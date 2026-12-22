import { AsyncLocalStorage } from "node:async_hooks";
import { type ClientKind, classifyClient } from "@helm/core";
import type { MiddlewareHandler } from "hono";

const inboundClient = new AsyncLocalStorage<{ userAgent: string | undefined; kind: ClientKind }>();

/** Capture the HTTP header independently of protocol translation and body metadata. */
export function relayClientIdentityMiddleware(): MiddlewareHandler {
  return (c, next) => {
    const userAgent = c.req.header("user-agent");
    const kind = classifyClient(userAgent, c.req.raw.headers);
    return inboundClient.run({ userAgent, kind }, next);
  };
}

/** Only the coarse product label may enter telemetry. */
export function inboundClientKind(): ClientKind {
  return inboundClient.getStore()?.kind ?? "unknown";
}

/** Apply only at a Helm relay's final HTTP send or WebSocket handshake. */
export function helmRelayHeaders(source: ConstructorParameters<typeof Headers>[0]): Headers {
  const headers = new Headers(source);
  const client = inboundClient.getStore();
  if (client) {
    // An empty value suppresses fetch's default "node" UA when ingress had none.
    headers.set("user-agent", client.userAgent ?? "");
  }
  return headers;
}
