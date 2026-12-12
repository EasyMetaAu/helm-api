import { createHash } from "node:crypto";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type CreateKeyInput, createSqliteDb, hashKey, SqliteKeyStore } from "@helm/core";
import { expect, it, vi } from "vitest";
import { buildServer, type ServerHandle } from "./server.js";

it("routes configured Ark models through SDK, enforces key boundaries and restores owned tasks after restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "helm-ark-integration-"));
  const db = createSqliteDb(join(dir, "helm.db"));
  let server: ServerHandle | undefined;
  const tasks = new Map<string, string>();
  const calls: { path: string; method: string; body: Record<string, unknown> }[] = [];
  const headers = (key = "owner") => ({
    Authorization: `Bearer test-${key}`,
    "content-type": "application/json",
  });
  const video = {
    model: "seedance-video",
    content: [{ type: "text", text: "A red apple" }],
    duration: 4,
    resolution: "480p",
  };
  const threeD = {
    model: "seed3d",
    content: [{ type: "image_url", image_url: { url: "https://example.com/apple.png" } }],
  };
  try {
    await cp(resolve("config"), join(dir, "config"), { recursive: true });
    for (const [keyId, extra] of [
      ["owner", { allowCustomModel: true }],
      ["other", { allowCustomModel: true }],
      ["spend", { budgetSpendUsd: 1, budgetWindowSeconds: 3600 }],
      ["blocked", { blockedModels: ["ark/*"] }],
      ["blocked-wire", { blockedModels: ["doubao-*"] }],
      ["restricted", { allowedLanes: ["balanced"] }],
    ] satisfies Array<[string, Partial<CreateKeyInput>]>)
      await new SqliteKeyStore(db).createKey({
        keyId,
        hash: hashKey(`test-${keyId}`),
        prefix: "test",
        accountId: "test",
        role: "user",
        ...extra,
      });
    vi.stubEnv("HELM_ADMIN_USER", "test-admin");
    vi.stubEnv("HELM_ADMIN_PASSWORD", "test-password");
    vi.stubEnv("ARK_API_KEY", "test-only-ark-credential");
    vi.stubEnv("HELM_DATA_DIR", dir);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", "11".repeat(32));
    vi.stubEnv("HELM_AUTH_CACHE_TTL_MS", "0");
    vi.stubEnv("ARK_ASSET_ACCESS_KEY_ID", "test-control-ak");
    vi.stubEnv("ARK_ASSET_SECRET_ACCESS_KEY", "test-control-sk");
    vi.stubEnv("ARK_ASSET_PROJECT", "test-project");
    const actions: string[] = [];
    let groupType = "AIGC";
    let uploadMode = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (new URL(request.url).hostname === "ark.cn-beijing.volcengineapi.com") {
          const url = new URL(request.url);
          const action = url.searchParams.get("Action") ?? "";
          actions.push(action);
          expect(url.origin + url.pathname).toBe("https://ark.cn-beijing.volcengineapi.com/");
          expect(url.searchParams.get("Version")).toBe("2024-01-01");
          expect(request.method).toBe("POST");
          expect(request.redirect).toBe("error");
          expect(request.headers.get("Authorization")).toMatch(
            /^HMAC-SHA256 Credential=test-control-ak\/\d{8}\/cn-beijing\/ark\/request,/,
          );
          const raw = await request.text();
          expect(request.headers.get("x-content-sha256")).toBe(
            createHash("sha256").update(raw).digest("hex"),
          );
          const payload = JSON.parse(raw);
          expect(payload.ProjectName).toBe("test-project");
          const group = {
            Id: "group-synthetic",
            GroupType: groupType,
            ProjectName: "test-project",
          };
          if (action === "CreateAssetGroup") {
            expect(payload).toEqual({
              Name: "Studio",
              GroupType: "AIGC",
              ProjectName: "test-project",
            });
            return Response.json({ Result: { Id: group.Id } });
          }
          if (action === "GetAssetGroup") {
            expect(payload.Id).toBe(group.Id);
            return Response.json({ Result: group });
          }
          if (action === "CreateAsset") {
            expect(payload).toEqual({
              GroupId: group.Id,
              URL: "https://example.com/ref.png",
              AssetType: "Image",
              Name: "Portrait",
              ProjectName: "test-project",
            });
            if (uploadMode === "timeout") throw new Error("synthetic-secret");
            return Response.json({ Result: { Id: "asset-synthetic-001" } });
          }
          expect(action).toBe("GetAsset");
          expect(payload.Id).toBe("asset-synthetic-001");
          return Response.json({
            Result: {
              Id: payload.Id,
              GroupId: group.Id,
              ProjectName: "test-project",
              AssetType: "Image",
              Status: uploadMode,
              URL: "https://example.com/private?token=secret",
              Error: { Code: "ModerationRejected", Message: "synthetic-secret" },
            },
          });
        }
        expect(new URL(request.url).origin).toBe("https://ark.cn-beijing.volces.com");
        expect(request.headers.get("authorization")).toBe("Bearer test-only-ark-credential");
        const body =
          request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
        calls.push({ path, method: request.method, body });
        if (path.endsWith("/images/generations"))
          return Response.json({
            model: body.model,
            created: 1,
            data: [
              { url: "https://example.com/result.png", size: "1024x1024", output_format: "png" },
            ],
          });
        if (request.method === "POST") {
          const id = `task-${tasks.size + 1}`;
          tasks.set(id, String(body.model));
          return Response.json({ id });
        }
        const id = path.split("/").at(-1) ?? "";
        const model = tasks.get(id);
        if (!model) throw new Error("Unknown upstream task");
        return Response.json({
          id,
          model,
          status: "succeeded",
          content: model.includes("seed3d")
            ? { file_url: "https://example.com/asset.zip" }
            : { video_url: "https://example.com/video.mp4" },
        });
      }),
    );
    const start = () =>
      buildServer({
        configDir: join(dir, "config"),
        resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
        logger: { log: () => {} },
      });
    server = await start();
    const app = server.app;
    const post = (path: string, body: unknown, key = "owner") =>
      app.request(path, {
        method: "POST",
        headers: headers(key),
        body: JSON.stringify(body),
      });
    for (const [path, body] of [
      ["/v1/images/generations", { model: "seedream-flash", prompt: "An apple" }],
      ["/v1/videos/generations", video],
      ["/v1/videos/generations", { ...video, model: "seedance-video-flash" }],
      ["/v1/3d/generations", threeD],
    ] as const) {
      for (const key of ["spend", "blocked", "blocked-wire", "restricted"]) {
        const denied = await post(path, body, key);
        expect(denied.status, `${path} ${key}: ${await denied.text()}`).toBeGreaterThanOrEqual(400);
      }
    }
    expect(calls).toHaveLength(0);
    const adminModels = await server.app.request("/admin/api/models", {
      headers: {
        Authorization: `Basic ${Buffer.from("test-admin:test-password").toString("base64")}`,
      },
    });
    expect(await adminModels.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ alias: "ark/seedream-5.0-flash", outputKind: "image" }),
        expect.objectContaining({ alias: "ark/seedance-2.5", outputKind: "video" }),
        expect.objectContaining({ alias: "ark/seedance-2.5-flash", outputKind: "video" }),
        expect.objectContaining({ alias: "ark/seed3d-2.0", outputKind: "3d" }),
      ]),
    );
    const modelsResponse = await server.app.request("/v1/models", { headers: headers() });
    const models = (await modelsResponse.json()) as {
      data: { id: string; capabilities?: { outputThreeD?: boolean } }[];
    };
    expect(models.data.find((m) => m.id === "ark/seed3d-2.0")?.capabilities?.outputThreeD).toBe(
      true,
    );
    for (const model of ["seedream-flash", "doubao-seedream-5-0-pro-260628"]) {
      const result = await post("/v1/images/generations", { model, prompt: "An apple" });
      expect(result.status, await result.text()).toBe(200);
    }
    expect(calls.map((call) => call.body.model)).toEqual([
      "doubao-seedream-5-0-flash-260915",
      "doubao-seedream-5-0-pro-260628",
    ]);
    for (const [mode, wire] of [
      ["standard", "doubao-seedream-5-5-261028"],
      ["fast", "doubao-seedream-5-0-pro-260628"],
    ]) {
      const result = await post("/v1/images/generations", {
        model: "seedream-pro",
        prompt: "Apple",
        optimize_prompt_options: { mode },
      });
      expect(result.status, await result.text()).toBe(200);
      expect(calls.at(-1)?.body.model).toBe(wire);
    }
    const beforeFlashValidation = calls.length;
    for (const resolution of ["480p", "720p", "1080p"]) {
      const result = await post("/v1/videos/validate", {
        ...video,
        model: "seedance-video-flash",
        resolution,
      });
      expect(result.status).toBe(resolution === "1080p" ? 400 : 200);
    }
    expect(calls).toHaveLength(beforeFlashValidation);
    const created = [];
    for (const [kind, body] of [
      ["videos", video],
      ["videos", { ...video, model: "seedance-video-flash" }],
      ["videos", { ...video, model: "doubao-seedance-2-5-flash-261115" }],
      ["3d", threeD],
    ] as const) {
      const result = await post(`/v1/${kind}/generations`, body);
      const content = (await result.json()) as { request_id: string };
      expect(result.status, JSON.stringify(content)).toBe(200);
      expect(content.request_id).toBeTruthy();
      expect(content.request_id.startsWith("task-")).toBe(false);
      created.push({ kind, id: content.request_id });
    }
    await server.dispose?.();
    server = await start();
    for (const { kind, id } of created) {
      const before = calls.length;
      expect(
        (await server.app.request(`/v1/${kind}/${id}`, { headers: headers("other") })).status,
      ).toBe(404);
      expect(calls).toHaveLength(before);
      const result = await server.app.request(`/v1/${kind}/${id}`, { headers: headers() });
      const body = (await result.json()) as { status: string };
      expect(result.status, JSON.stringify(body)).toBe(200);
      expect(body.status).toBe("done");
    }
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(8);
    const assetBody = {
      ...video,
      watermark: false,
      omni_reference_task_type: "reference",
      content: [
        {
          type: "image_url",
          image_url: { url: "asset://asset-synthetic-001" },
          role: "reference_image",
        },
      ],
    };
    const adminHeaders = {
      Authorization: `Basic ${Buffer.from("test-admin:test-password").toString("base64")}`,
      "content-type": "application/json",
    };
    const restartedApp = server.app;
    const groupsPath = "/admin/api/ark/asset-groups";
    const uploadsPath = "/admin/api/ark/assets";
    const upload = {
      groupId: "group-synthetic",
      url: "https://example.com/ref.png",
      mediaType: "image",
      name: "Portrait",
    };
    const adminPost = (path: string, body: unknown, extra: Record<string, string> = {}) =>
      restartedApp.request(path, {
        method: "POST",
        headers: { ...adminHeaders, ...extra },
        body: JSON.stringify(body),
      });
    expect((await adminPost(uploadsPath, upload, headers())).status).toBe(401);
    expect(
      (await adminPost(uploadsPath, upload, { Origin: "https://other.example.com" })).status,
    ).toBe(403);
    for (const invalid of [
      { ...upload, url: "file:///tmp/test" },
      { ...upload, ProjectName: "outside" },
    ]) {
      expect((await adminPost(uploadsPath, invalid)).status).toBe(400);
    }
    expect(actions).toEqual([]);
    expect(await (await adminPost(groupsPath, { name: "Studio" })).json()).toEqual({
      groupId: "group-synthetic",
    });
    groupType = "LivenessFace";
    expect((await adminPost(uploadsPath, upload)).status).toBe(403);
    expect(actions).toEqual(["CreateAssetGroup", "GetAssetGroup"]);
    groupType = "AIGC";
    const uploaded = await adminPost(uploadsPath, upload);
    expect(uploaded.status).toBe(202);
    expect(await uploaded.json()).toEqual({ assetId: "asset-synthetic-001" });
    uploadMode = "timeout";
    const lost = await adminPost(uploadsPath, upload);
    expect(lost.status).toBe(502);
    expect(await lost.text()).toContain("outcome_unknown");
    expect(actions.filter((a) => a === "CreateAsset")).toHaveLength(2);
    for (const status of ["Processing", "Active", "Failed"]) {
      uploadMode = status;
      const response = await restartedApp.request(`${uploadsPath}/asset-synthetic-001`, {
        headers: adminHeaders,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        assetId: "asset-synthetic-001",
        groupId: "group-synthetic",
        mediaType: "image",
        status,
        ...(status === "Active" ? { uri: "asset://asset-synthetic-001" } : {}),
        ...(status === "Failed" ? { errorCode: "ModerationRejected" } : {}),
      });
    }
    const grantsPath = "/admin/api/keys/owner/ark-assets";
    const grant = {
      revision: null,
      providerName: "ark",
      attestation: "same-account-project-enrolled",
      assets: [{ assetId: "asset-synthetic-001", mediaType: "image" }],
    };
    const validate = (key = "owner") => {
      if (!server) throw new Error("Server not running");
      return server.app.request("/v1/videos/validate", {
        method: "POST",
        headers: headers(key),
        body: JSON.stringify(assetBody),
      });
    };
    const noGrant = await validate();
    expect(noGrant.status).toBe(403);
    expect(
      (
        await server.app.request(grantsPath, {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify(grant),
        })
      ).status,
    ).toBe(401);
    const savedResponse = await server.app.request(grantsPath, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify(grant),
    });
    expect(savedResponse.status, await savedResponse.clone().text()).toBe(200);
    const saved = (await savedResponse.json()) as { revision: string };
    expect(saved).not.toHaveProperty("providerScope");
    expect(
      (
        await server.app.request(grantsPath, {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify(grant),
        })
      ).status,
    ).toBe(409);
    const beforeAssets = calls.length;
    expect((await validate()).status).toBe(200);
    expect((await validate("other")).status).toBe(403);
    expect(calls).toHaveLength(beforeAssets);
    const assetCreate = await server.app.request("/v1/videos/generations", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(assetBody),
    });
    expect(assetCreate.status, await assetCreate.text()).toBe(200);
    expect(calls).toHaveLength(beforeAssets + 1);
    expect(calls.at(-1)?.body).toMatchObject({ watermark: false, content: assetBody.content });
    await server.dispose?.();
    server = await start();
    expect((await validate()).status).toBe(200);
    const revoke = await server.app.request(grantsPath, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ ...grant, revision: saved.revision, assets: [] }),
    });
    expect(revoke.status).toBe(200);
    expect((await validate()).status).toBe(403);

    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: "InvalidParameter.InputImage",
            param: "content[1].image_url.url",
            message: "https://private.example.test/portrait?signature=private-signature",
          },
        },
        { status: 400, headers: { "x-request-id": "ark-integration-request" } },
      ),
    );
    const rejected = await server.app.request("/v1/videos/generations", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(video),
    });
    expect(rejected.status).toBe(400);
    const rejectedId = rejected.headers.get("x-helm-request-id");
    expect(rejectedId).toBeTruthy();
    await server.dispose?.();
    server = undefined;
    const row = db.$sqlite
      .prepare("SELECT decision_json FROM telemetry WHERE request_id = ?")
      .get(rejectedId) as { decision_json: string };
    expect(JSON.parse(row.decision_json).provider_attempts[0].error_detail).toMatchObject({
      upstream_status: 400,
      message: "Ark upstream returned HTTP 400",
      provider_raw: {
        error: {
          code: "InvalidParameter.InputImage",
          param: "content[1].image_url.url",
          message: "https://private.example.test/portrait",
        },
      },
      provider_headers: { "x-request-id": "ark-integration-request" },
    });
    expect(row.decision_json).not.toContain("private-signature");
    expect(row.decision_json).toContain("https://private.example.test/portrait");
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});
