import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import type { AppEnv } from "../../app.js";
import { ArkAssetLibrary } from "../../ark-asset-library.js";
import { registerArkAssetRoutes } from "./ark-assets.js";

it("stops before upload when the gateway deadline expires during group lookup", async () => {
  const app = new Hono<AppEnv>();
  const controller = new AbortController();
  app.use("*", async (c, next) => {
    c.set("request_timeout", {
      signal: controller.signal,
      deadlineSignal: controller.signal,
      timedOut: false,
    });
    return next();
  });
  const actions: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const action = new URL(String(input)).searchParams.get("Action") ?? "";
      actions.push(action);
      if (action === "GetAssetGroup") {
        controller.abort();
        return Response.json({
          Result: { Id: "group-studio", GroupType: "AIGC", ProjectName: "default" },
        });
      }
      return Response.json({ Result: { Id: "asset-created" } });
    }),
  );
  try {
    registerArkAssetRoutes(app, {
      arkAssetLibrary: ArkAssetLibrary.fromEnv({
        ARK_ASSET_ACCESS_KEY_ID: "test",
        ARK_ASSET_SECRET_ACCESS_KEY: "test",
      }),
    });
    const response = await app.request("/admin/api/ark/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        groupId: "group-studio",
        mediaType: "image",
        url: "https://example.com/source.png",
      }),
    });
    expect(actions).toEqual(["GetAssetGroup"]);
    expect(response.ok).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
