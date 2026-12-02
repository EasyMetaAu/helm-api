import { ArkAssetIdSchema } from "@helm/shared";
import { Hono } from "hono";
import type { AppEnv } from "../../app.js";
import { ArkAssetAccessError, ArkAssetGrantInput } from "../../ark-asset-grants.js";
import { ArkLibraryError, AssetInput, GroupInput } from "../../ark-asset-library.js";
import { requestSignal } from "../../middleware/limits.js";
import { sameOrigin } from "../admin-login.js";
import type { AdminApiDeps } from "./deps.js";
export function registerArkAssetRoutes(
  app: Hono<AppEnv>,
  deps: Pick<AdminApiDeps, "arkAssetLibrary" | "arkAssets">,
): void {
  registerVirtualAssetRoutes(app, deps.arkAssetLibrary);
  app.on(["GET", "PUT"], "/admin/api/keys/:id/ark-assets", async (c) => {
    if (!deps.arkAssets)
      return c.json(
        { error: { code: "unavailable", message: "Asset authorization unavailable" } },
        503,
      );
    try {
      if (c.req.method === "GET") return c.json(await deps.arkAssets.read(c.req.param("id")));
      const parsed = ArkAssetGrantInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json({ error: { code: "invalid_request", message: "Invalid asset grant" } }, 400);
      return c.json(await deps.arkAssets.replace(c.req.param("id"), parsed.data));
    } catch (error) {
      const known = error instanceof ArkAssetAccessError;
      return c.json(
        {
          error: {
            code: "asset_grant_failed",
            message: known ? error.message : "Asset authorization unavailable",
          },
        },
        known ? error.status : 503,
      );
    }
  });
}

function registerVirtualAssetRoutes(app: Hono<AppEnv>, library: AdminApiDeps["arkAssetLibrary"]) {
  const routes = new Hono<AppEnv>();
  if (!library) {
    routes.all("*", (c) =>
      c.json(
        { error: { code: "unavailable", message: "Ark asset management is not configured" } },
        503,
      ),
    );
  } else {
    routes.use("*", async (c, next) => {
      if (c.req.method === "POST" && !sameOrigin(c))
        return c.json(
          { error: { code: "untrusted_origin", message: "Untrusted request origin" } },
          403,
        );
      return next();
    });
    routes.onError((error, c) => {
      if (!(error instanceof ArkLibraryError)) throw error;
      return c.json(
        { error: { code: error.code, message: error.message, upstreamCode: error.upstreamCode } },
        error.status,
      );
    });
    routes.post("/asset-groups", async (c) => {
      const parsed = GroupInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json(
          { error: { code: "invalid_request", message: "Invalid virtual asset group" } },
          400,
        );
      return c.json(await library.createGroup(parsed.data, requestSignal(c)), 201);
    });
    routes.post("/assets", async (c) => {
      const parsed = AssetInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        return c.json(
          {
            error: {
              code: "invalid_request",
              message: "Expected a group ID, HTTPS URL and supported media type",
            },
          },
          400,
        );
      return c.json(await library.upload(parsed.data, requestSignal(c)), 202);
    });
    routes.get("/assets/:id", async (c) => {
      const parsed = ArkAssetIdSchema.safeParse(c.req.param("id"));
      if (!parsed.success)
        return c.json({ error: { code: "invalid_request", message: "Invalid asset ID" } }, 400);
      return c.json(await library.status(parsed.data, requestSignal(c)));
    });
  }
  app.route("/admin/api/ark", routes);
}
