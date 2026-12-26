import { join } from "node:path";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { stream } from "hono/streaming";
import { Client } from "undici";
import { z } from "zod";
import type { AppEnv } from "../app.js";
import { clientPolicyRejection } from "../middleware/client-policy.js";
import { concurrencyReleaseGuard } from "../middleware/concurrency.js";
import { requestSignal } from "../middleware/limits.js";
import { isUnrestrictedRoot } from "../middleware/unrestricted-root.js";
import { sameOrigin } from "../routes/admin-login.js";
import { admitMedia, type VideosRouteDeps } from "../routes/videos.js";
import { binding, type Command, create, prompt, slot } from "./contract.js";

const invalid = (c: Context<AppEnv>) => c.json({ error: { code: "invalid_request" } }, 400);
const json = (c: Context<AppEnv>) =>
  c.req.header("Content-Type")?.split(";")[0]?.trim() === "application/json";
export class AgyAccounts {
  readonly names: string[];
  constructor(
    raw: string,
    private readonly root = "/run/agy",
  ) {
    this.names = z
      .array(slot)
      .min(1)
      .parse(raw.split(",").map((s) => s.trim()));
    if (new Set(this.names).size !== this.names.length) throw Error("Duplicate HELM_AGY_ACCOUNTS");
  }
  async call(c: Context<AppEnv>, body: Command) {
    if (!this.names.includes(body.account))
      return c.json({ error: { code: "unknown_account" } }, 404);
    // Never pass through client headers, URLs, credentials or arbitrary CLI arguments.
    const client = new Client("http://localhost", {
      socketPath: join(this.root, body.account, "worker.sock"),
      pipelining: 0,
      headersTimeout: 90000,
      bodyTimeout: 310000,
    });
    const abort = new AbortController();
    const signal = AbortSignal.any([requestSignal(c), abort.signal]);
    try {
      const res = await client.request({
        method: "POST",
        path: "/",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (
        body.action === "prompt" &&
        res.statusCode === 200 &&
        String(res.headers["content-type"]).startsWith("text/event-stream")
      ) {
        const release = c.get("concurrencyRelease");
        c.set("concurrencyRelease", undefined);
        c.header("Content-Type", "text/event-stream");
        c.header("X-Accel-Buffering", "no");
        return stream(c, async (out) => {
          out.onAbort(() => abort.abort());
          try {
            for await (const chunk of res.body) await out.write(chunk);
          } catch {
            if (!abort.signal.aborted && !c.req.raw.signal.aborted)
              await out.write('\n\nevent: error\ndata: {"code":"outcome_unknown"}\n\n');
          } finally {
            await release?.();
          }
        });
      }
      const value = await res.body.json();
      if (res.statusCode !== 200) {
        const err = z
          .object({ error: z.object({ code: z.string().regex(/^[a-z_]+$/) }) })
          .parse(value);
        return c.json(
          err,
          res.statusCode === 400
            ? 400
            : res.statusCode === 401
              ? 401
              : res.statusCode === 404
                ? 404
                : res.statusCode === 409
                  ? 409
                  : 503,
        );
      }
      return c.json(value as object);
    } catch {
      return c.json(
        { error: { code: body.action === "prompt" ? "outcome_unknown" : "agy_unavailable" } },
        503,
      );
    } finally {
      void client.close();
    }
  }
}
type Audit = (action: string, status: number, account?: string) => void;
export function registerAgyAdmin(app: Hono<AppEnv>, accounts?: AgyAccounts, audit?: Audit) {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!sameOrigin(c) || c.req.header("Sec-Fetch-Site") === "cross-site")
      return c.json({ error: { code: "untrusted_origin" } }, 403);
    await next();
  });
  routes.get("/accounts", (c) => c.json({ accounts: accounts?.names ?? [] }));
  if (accounts) {
    routes.get("/:account/usage", (c) =>
      accounts.call(c, { account: c.req.param("account"), action: "usage" }),
    );
    for (const action of ["login", "bind", "logout", "refresh"] as const) {
      routes.post(`/:account/${action}`, async (c) => {
        const account = c.req.param("account") ?? "";
        const data = json(c) ? await c.req.json().catch(() => null) : null;
        const parsed = binding.safeParse(data);
        const response =
          action === "bind"
            ? parsed.success
              ? await accounts.call(c, { account, action, ...parsed.data })
              : invalid(c)
            : z.strictObject({}).safeParse(data).success
              ? await accounts.call(c, { account, action })
              : invalid(c);
        audit?.(action, response.status, accounts.names.includes(account) ? account : undefined);
        return response;
      });
    }
  }
  app.route("/admin/api/agy", routes);
}

type Deps = Pick<VideosRouteDeps, "auth" | "rateLimiter" | "concurrencyGate" | "log">;
export function registerAgy(app: Hono<AppEnv>, accounts: AgyAccounts, deps: Deps) {
  const routes = new Hono<AppEnv>();
  routes.use("*", concurrencyReleaseGuard());
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const token = /^Bearer\s+(.+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    const identity = token ? await deps.auth.resolve(token) : null;
    if (!identity) return c.json({ error: { code: "invalid_api_key" } }, 401);
    const denied = clientPolicyRejection(c, identity);
    if (denied) return denied;
    if (
      !isUnrestrictedRoot(identity) ||
      identity.caps?.allowCustomModel !== true ||
      identity.caps.maxReasoningEffort != null
    )
      return c.json({ error: { code: "unrestricted_root_required" } }, 403);
    // Cancellation must not wait for the very generation slot it needs to release.
    const cancel = c.req.method === "POST" && c.req.path.endsWith("/cancel");
    const admission = await admitMedia(
      c,
      cancel ? { rateLimiter: deps.rateLimiter } : deps,
      identity,
    );
    if (admission) return admission;
    c.set("agyOwner", identity.keyId);
    try {
      await next();
    } finally {
      deps.log?.("agy.request", {
        key_id: identity.keyId,
        trace_id: c.get("trace_id"),
        status: c.res.status,
      });
    }
  });
  routes.get("/usage", (c) =>
    accounts.call(c, { account: c.req.query("account") ?? "", action: "quota" }),
  );
  routes.get("/models", (c) =>
    accounts.call(c, { account: c.req.query("account") ?? "", action: "models" }),
  );
  routes.use(
    "*",
    bodyLimit({
      maxSize: 128 * 1024,
      onError: (c) => c.json({ error: { code: "body_too_large" } }, 413),
    }),
  );
  routes.post("/sessions", async (c) => {
    const input = create.safeParse(json(c) ? await c.req.json().catch(() => null) : null);
    if (!input.success) return invalid(c);
    return accounts.call(c, { ...input.data, owner: c.get("agyOwner"), action: "sessions" });
  });
  routes.post("/sessions/:id/:action", async (c) => {
    const sessionId = c.req.param("id"),
      action = c.req.param("action"),
      owner = c.get("agyOwner");
    if (!z.uuid().safeParse(sessionId) || !json(c)) return invalid(c);
    const data = await c.req.json().catch(() => null);
    if (action === "cancel") {
      const input = z.strictObject({ account: slot }).safeParse(data);
      return input.success
        ? accounts.call(c, { ...input.data, sessionId, owner, action })
        : invalid(c);
    }
    const input = prompt.safeParse(data);
    return action === "prompt" && input.success
      ? accounts.call(c, { ...input.data, sessionId, owner, action })
      : invalid(c);
  });
  app.route("/v1/agy", routes);
}
declare module "hono" {
  interface ContextVariableMap {
    agyOwner: string;
  }
}
