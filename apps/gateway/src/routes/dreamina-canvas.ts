import { createBlockedModelMatcher, DreaminaError } from "@helm/core";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import { canvasCommands, canvasReceipt, runCanvasCommand } from "../dreamina-canvas.js";
import { ConnectionError, type DreaminaConnection } from "../dreamina-connection.js";
import { clientPolicyRejection } from "../middleware/client-policy.js";
import { concurrencyReleaseGuard } from "../middleware/concurrency.js";
import { requestSignal } from "../middleware/limits.js";
import { isUnrestrictedRoot } from "../middleware/unrestricted-root.js";
import {
  memoryAdmissionReleaseGuard,
  RequestAdmissionError,
  readAdmittedRequestBody,
} from "../runtime/memory-admission.js";
import { admitMedia, type VideosRouteDeps } from "./videos.js";

const discovery = z.strictObject({
  command: z.literal("model ls"),
  options: z.strictObject({ type: z.enum(["image", "video"]) }),
});
const discoveryCommands = [
  {
    command: "model ls",
    write: false,
    min: 0,
    max: 0,
    options: { type: "string" },
    required: ["type"],
  },
];

type CanvasDeps = Pick<
  VideosRouteDeps,
  "auth" | "rateLimiter" | "concurrencyGate" | "memoryAdmission" | "log"
>;
export function registerDreaminaCanvas(
  app: Hono<AppEnv>,
  connection: DreaminaConnection,
  deps: CanvasDeps,
) {
  const root = "/v1/dreamina";
  app.use(root + "/*", concurrencyReleaseGuard());
  app.use(root + "/*", memoryAdmissionReleaseGuard());
  app.use(root + "/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const credential = /^Bearer\s+(.+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    const identity = credential ? await deps.auth.resolve(credential) : null;
    const error = (code: string, status: 400 | 401 | 403 | 409 | 413 | 422 | 429 | 502 | 503) =>
      c.json({ error: { code, trace_id: c.get("trace_id") } }, status);
    if (!identity) return error("invalid_api_key", 401);
    const denied = clientPolicyRejection(c, identity);
    if (denied) return denied;
    // Account-wide canvas access is never granted by an ordinary generation lane.
    const privileged = isUnrestrictedRoot(identity);
    if (!privileged && c.req.path !== root + "/commands" && c.req.path !== root + "/execute")
      return error("unrestricted_root_required", 403);
    const admission = await admitMedia(c, deps, identity);
    if (admission) return admission;
    if (c.req.method === "GET" && c.req.path === root + "/commands")
      return c.json({ commands: privileged ? canvasCommands : discoveryCommands });
    if (c.req.method === "GET" && c.req.path.startsWith(root + "/operations/")) {
      try {
        const value = await canvasReceipt(
          connection,
          identity.keyId,
          c.req.path.slice((root + "/operations/").length),
          c.req.query("project_id"),
        );
        return value
          ? c.json(value)
          : c.json({ error: { code: "operation_not_found", trace_id: c.get("trace_id") } }, 404);
      } catch {
        return error("registry_unavailable", 503);
      }
    }
    if (c.req.method !== "POST" || c.req.path !== root + "/execute") return next();
    let command: string | undefined;
    let write = false;
    try {
      const max = privileged ? 34 * 1024 * 1024 : 4096;
      if (Number(c.req.header("content-length")) > max) return error("body_too_large", 413);
      if (c.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
        return error("json_required", 400);
      const read = deps.memoryAdmission
        ? await readAdmittedRequestBody(c.req.raw, deps.memoryAdmission)
        : null;
      if (read) c.set("requestMemoryRelease", read.release);
      const text = read?.text ?? (await c.req.text());
      if (Buffer.byteLength(text) > max) return error("body_too_large", 413);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return error("invalid_request", 400);
      }
      read?.materialized();
      if (!privileged) {
        const parsed = discovery.safeParse(body);
        if (!parsed.success) return error("unrestricted_root_required", 403);
        command = parsed.data.command;
        const kind = parsed.data.options.type;
        const lane = `dreamina-${kind}`;
        const lanes = identity.caps?.allowedLanes;
        if (lanes != null && !lanes.includes(lane)) return error("lane_not_allowed", 403);
        const provider = await connection.provider();
        if (!provider) return error("provider_unavailable", 503);
        await connection.verify(provider, requestSignal(c));
        const alias = `dreamina/${kind}`;
        const models =
          "accountOnly" in provider
            ? await connection.models(kind, requestSignal(c))
            : provider.models.filter((m) => m.alias === alias).map((m) => m.provider_model);
        const blocked = createBlockedModelMatcher(identity.caps?.blockedModels);
        const items = models
          .filter((model) => ![lane, alias, model].some((name) => blocked?.matches(name)))
          .map((model) => ({ model }));
        return c.json({ data: { items } });
      }
      const result = await runCanvasCommand(
        connection,
        body,
        c.req.header("Idempotency-Key"),
        identity.keyId,
        requestSignal(c),
        (cmd, w) => {
          command = cmd;
          write = w;
        },
      );
      return c.json(result);
    } catch (e) {
      if (
        e instanceof ConnectionError ||
        e instanceof DreaminaError ||
        e instanceof RequestAdmissionError
      )
        return error(e.code, e.status);
      return error(write ? "outcome_unknown" : "provider_unavailable", 503);
    } finally {
      deps.log?.("dreamina.command", {
        key_id: identity.keyId,
        command,
        write,
        trace_id: c.get("trace_id"),
      });
    }
  });
}
