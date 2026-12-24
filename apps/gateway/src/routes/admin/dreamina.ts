import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app.js";
import {
  ConnectionError,
  type DreaminaConnection,
  DreaminaSetup,
} from "../../dreamina-connection.js";
import { sameOrigin } from "../admin-login.js";

// Mounted under the existing authenticated /admin/api/* middleware.
export function registerDreaminaAdmin(
  app: Hono<AppEnv>,
  connection: DreaminaConnection | undefined,
  audit?: (action: string, status: number) => void,
) {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!sameOrigin(c) || c.req.header("Sec-Fetch-Site") === "cross-site")
      return c.json({ error: { code: "untrusted_origin" } }, 403);
    if (!connection)
      return c.req.method === "GET"
        ? c.json({ enabled: false })
        : c.json({ error: { code: "disabled" } }, 404);
    await next();
    if (c.req.method === "POST") audit?.(c.req.path.split("/").at(-1) ?? "", c.res.status);
  });
  routes.onError((e, c) =>
    c.json(
      { error: { code: e instanceof ConnectionError ? e.code : "dreamina_unavailable" } },
      e instanceof ConnectionError ? e.status : 503,
    ),
  );
  if (connection) {
    routes.get("/available", async (c) =>
      c.json({ enabled: true, bound: !!(await connection.provider()) }),
    );
    routes.get("/status", async (c) => c.json(await connection.status()));
    routes.get("/choices", async (c) => c.json(await connection.choices(c.req.raw.signal)));
    routes.post("/bind", async (c) => {
      const body = DreaminaSetup.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: { code: "invalid_binding" } }, 400);
      return c.json(await connection.save(body.data, c.req.raw.signal));
    });
    for (const action of ["login", "disconnect", "logout", "refresh"] as const) {
      routes.post("/" + action, async (c) => {
        if (!z.strictObject({}).safeParse(await c.req.json().catch(() => null)).success)
          return c.json({ error: { code: "invalid_request" } }, 400);
        if (action === "login") return c.json(await connection.start());
        if (action === "refresh") return c.json(await connection.refresh());
        if (action === "logout") return c.json(await connection.logout());
        return c.json(await connection.save(null));
      });
    }
  } else routes.on("GET", ["/status", "/available"], (c) => c.json({ enabled: false }));
  app.route("/admin/api/dreamina", routes);
}
