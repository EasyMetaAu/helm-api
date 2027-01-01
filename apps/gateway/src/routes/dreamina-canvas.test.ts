import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ConfigStore } from "@helm/core";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import { DreaminaConnection } from "../dreamina-connection.js";
import { dreaminaImageChain, dreaminaVideoTarget, selectDreaminaMedia } from "../dreamina-media.js";
import { registerDreaminaAdmin } from "./admin/dreamina.js";
import { registerDreaminaCanvas } from "./dreamina-canvas.js";
import { buildOpenApiDocument } from "./openapi.js";

const project = randomUUID(),
  uid = "112233445566778899",
  image = "seedream_5.5",
  video = "v_test";
const device = "sensitive-internal-test",
  token = "sensitive-approval";
function fixture() {
  const store = new Map<string, string>(),
    key = Buffer.alloc(32, 7);
  const db: ConfigStore = {
    async get(k) {
      return store.get(k) ?? null;
    },
    async set(k, v) {
      store.set(k, v);
    },
    async compareAndSet(k, old, v) {
      if ((store.get(k) ?? null) !== old) return false;
      store.set(k, v);
      return true;
    },
  };
  let active = false,
    owner = uid,
    badUrl = false,
    filePath = "";
  let finish = () => {};
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const cli = vi.fn(async (a: string[]) => {
    const cmd = a.join(" ");
    if (cmd.startsWith("auth status")) return { loggedIn: active };
    if (cmd.startsWith("auth login"))
      return {
        status: "authorization_required",
        challenge: {
          userCode: "ACME",
          verificationUri: badUrl ? "https://evil.example/x" : "https://jimeng.jianying.com/verify",
          deviceCode: device,
          pollSeconds: 2,
        },
      };
    if (cmd.startsWith("auth wait")) {
      await wait;
      active = true;
      return { status: "logged_in" };
    }
    if (cmd.startsWith("auth logout")) {
      active = false;
      return {};
    }
    if (cmd.startsWith("space current"))
      return { kind: "personal", userId: owner, displayName: "test", credits: { available: "20" } };
    if (cmd.startsWith("canvas ls")) return { items: [{ projectId: project, name: "Studio" }] };
    if (cmd.startsWith("canvas create"))
      return { project: { projectId: a[a.indexOf("--project-id") + 1], name: a[2] } };
    if (cmd.startsWith("model ls"))
      return { items: [{ model: a.includes("image") ? image : video }] };
    if (cmd.startsWith("resource upload")) {
      filePath = a[a.indexOf("--file") + 1] ?? "";
      return { contents: readFileSync(filePath).toString(), path: filePath };
    }
    if (cmd.startsWith("node confirm") || cmd.startsWith("workflow confirm"))
      return { creditConfirmationToken: token };
    if (cmd.startsWith("node delete confirm")) return { deleteConfirmationToken: token };
    if (cmd.startsWith("workflow quote")) return { quoteId: "quote_1", totalMaxCredits: 3 };
    if (cmd.startsWith("resource download"))
      return { downloadUrl: "https://example.invalid/result", path: "secret" };
    return {
      ok: true,
      creditConfirmationToken: token,
      localStorageWarning: { directory: "secret" },
    };
  });
  const connection = new DreaminaConnection(db, key, undefined, cli);
  const app = new Hono<AppEnv>();
  registerDreaminaAdmin(app, connection);
  const identity = { role: "root", accountId: "a", keyId: "k", caps: {} };
  const log = vi.fn();
  registerDreaminaCanvas(app, connection, {
    auth: { resolve: async (v) => (v === "test" ? identity : null) },
    log,
  });
  const admin = (path: string, body?: unknown, origin = "http://localhost") =>
    app.request("/admin/api/dreamina/" + path, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  const op = (payload: unknown, id: string = randomUUID(), auth = "test") =>
    app.request("/v1/dreamina/execute", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + auth,
        "Idempotency-Key": id,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  const bindBody = {
    accountId: uid,
    projectId: project,
    imageModel: image,
    videoModel: video,
    maxCredits: 10,
  };
  const bind = async () => {
    active = true;
    expect((await admin("bind", bindBody)).status).toBe(200);
    cli.mockClear();
  };
  return {
    app,
    identity,
    cli,
    connection,
    admin,
    bind,
    bindBody,
    op,
    store,
    db,
    key,
    log,
    finish,
    signedIn: () => {
      active = true;
    },
    bad: () => {
      badUrl = true;
    },
    switchAccount: () => {
      owner = "98765";
    },
    path: () => filePath,
  };
}
describe("Dreamina admin", () => {
  it("shares one login challenge, waits server side and binds a verified account", async () => {
    const f = fixture();
    expect((await f.admin("login", {}, "https://evil.test")).status).toBe(403);
    expect(f.cli).not.toHaveBeenCalled();
    const both = await Promise.all([f.admin("login", {}), f.admin("login", {})]);
    for (const r of both) {
      expect(r.headers.get("cache-control")).toBe("no-store");
      const b = await r.text();
      expect(b).toContain("ACME");
      expect(b).not.toContain(device);
    }
    expect(f.cli.mock.calls.filter(([a]) => a[1] === "login")).toHaveLength(1);
    expect(f.cli.mock.calls.filter(([a]) => a[1] === "wait")).toHaveLength(1);
    f.finish();
    await vi.waitFor(async () =>
      expect(await (await f.admin("status")).json()).toMatchObject({ loggedIn: true }),
    );
    expect(await (await f.admin("choices")).json()).toMatchObject({
      accountId: uid,
      canvases: [{ projectId: project }],
      images: [image],
      videos: [video],
    });
    for (const change of [
      { accountId: "9" },
      { projectId: randomUUID() },
      { videoModel: "unknown" },
      { maxCredits: -1 },
      { profile: "foreign" },
    ])
      expect((await f.admin("bind", { ...f.bindBody, ...change })).status).toBeGreaterThanOrEqual(
        400,
      );
    await f.bind();
    expect(JSON.stringify([...f.store])).not.toContain(uid);
    const restart = new DreaminaConnection(f.db, f.key, undefined, f.cli);
    expect(await restart.provider()).toMatchObject({
      media_account_id: uid,
      dreamina: { profile: "helm", project_id: project, max_credits: 10 },
    });
    expect((await f.admin("disconnect", {})).status).toBe(200);
    expect(await restart.provider()).toBeUndefined();
  });
  it("binds a verified account alone, with no catalog dependency or implicit fixed canvas", async () => {
    const f = fixture();
    expect((await f.admin("bind", { accountId: uid })).status).toBe(409);
    f.signedIn();
    const status = await (await f.admin("status")).json();
    expect(status).toMatchObject({ account: { accountId: uid, displayName: "test" } });
    expect((await f.admin("bind", { accountId: "99" })).status).toBe(409);
    expect((await f.admin("bind", { accountId: uid })).status).toBe(200);
    expect(f.cli.mock.calls.some(([a]) => ["model", "canvas"].includes(a[0] ?? ""))).toBe(false);
    expect(JSON.stringify([...f.store])).not.toContain(uid);
    const restored = new DreaminaConnection(f.db, f.key, undefined, f.cli);
    expect(await restored.status()).toMatchObject({
      bound: true,
      matches: true,
      setup: { maxCredits: null },
    });
    expect((await f.admin("logout", {})).status).toBe(409);
    expect((await f.op({ command: "canvas ls" })).status).toBe(200);
    expect((await f.op({ command: "node ls" })).status).toBe(400);
    expect((await f.op({ command: "node ls", project_id: randomUUID() })).status).toBe(403);
    expect((await f.op({ command: "node ls", project_id: project })).status).toBe(200);
    expect(f.cli.mock.calls.at(-1)?.[0]).toContain(project);
    const cmd = {
      command: "node run",
      project_id: project,
      options: { "node-id": ["node_1"] },
      confirm: true,
    };
    expect((await f.op(cmd)).status).toBe(400);
    expect((await f.op({ ...cmd, credit_ceiling: 400 })).status).toBe(200);
    expect(
      f.cli.mock.calls.some(
        ([a]) => a[1] === "confirm" && a.includes("400") && a.includes(project),
      ),
    ).toBe(true);
    f.switchAccount();
    expect((await f.op({ command: "canvas ls" })).status).toBe(503);
  });
  it("scopes dynamic projects and refuses to change a legacy binding implicitly", async () => {
    const f = fixture();
    await f.bind();
    expect((await f.op({ command: "node ls", project_id: randomUUID() })).status).toBe(403);
    expect((await f.admin("bind", { accountId: uid })).status).toBe(409);
    expect((await f.admin("disconnect", {})).status).toBe(200);
    expect((await f.admin("bind", { accountId: uid, maxCredits: 5 })).status).toBe(200);
    const other = randomUUID();
    const impl = f.cli.getMockImplementation()!;
    f.cli.mockImplementation(async (a) =>
      a[0] === "canvas"
        ? {
            items: [
              { projectId: project, name: "A" },
              { projectId: other, name: "B" },
            ],
          }
        : impl(a),
    );
    const read = (id: string) => f.op({ command: "node ls", project_id: id });
    expect((await Promise.all([read(project), read(other)])).map((r) => r.status)).toEqual([
      200, 200,
    ]);
    expect(
      f.cli.mock.calls
        .filter(([a]) => a[0] === "node")
        .map(([a]) => a[a.indexOf("--project-id") + 1])
        .sort(),
    ).toEqual([project, other].sort());
    expect(
      (
        await f.op({
          command: "node run",
          project_id: project,
          options: { "node-id": ["a"] },
          confirm: true,
          credit_ceiling: 6,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await f.op({
          command: "workflow quote",
          project_id: project,
          options: { source: "group", "group-node-id": "node_3" },
          confirm: true,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.op({
          command: "workflow run",
          project_id: other,
          options: { "quote-id": "quote_1" },
          credit_ceiling: 3,
          confirm: true,
        })
      ).status,
    ).toBe(400);
  });
  it("keeps the same paid-write reservation across binding modes and recovers historical receipts", async () => {
    const f = fixture();
    await f.bind();
    const id = randomUUID();
    const cmd = {
      command: "node run",
      options: { "node-id": ["node_1"] },
      confirm: true,
      credit_ceiling: 2,
    };
    const first = await f.op(cmd, id);
    expect(first.status).toBe(200);
    const result = (await first.json()) as { operation_id: string; submit_ids: string[] };
    await f.admin("disconnect", {});
    expect((await f.admin("bind", { accountId: uid })).status).toBe(200);
    expect((await f.op({ ...cmd, project_id: project }, id)).status).toBe(409);
    const lookup = async (key: string) =>
      f.app.request("/v1/dreamina/operations/" + key + "?project_id=" + project, {
        headers: { Authorization: "Bearer test" },
      });
    expect(await (await lookup(id)).json()).toMatchObject({
      operation_id: result.operation_id,
      submit_ids: result.submit_ids,
    });
    const historical = randomUUID();
    const hash = (...parts: string[]) =>
      createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const oldScope = hash(hash("dreamina", uid, "helm", project), f.identity.keyId);
    const oldSubmit = randomUUID();
    f.store.set(
      "dreamina.command." + hash(oldScope, historical),
      JSON.stringify({ command: "node run", ids: [oldSubmit], expiresAt: Date.now() + 60000 }),
    );
    expect((await f.op({ ...cmd, project_id: project }, historical)).status).toBe(409);
    expect(await (await lookup(historical)).json()).toMatchObject({ submit_ids: [oldSubmit] });
    const other = randomUUID();
    expect((await f.op({ ...cmd, project_id: project }, other)).status).toBe(200);
    await f.admin("disconnect", {});
    await f.bind();
    expect((await f.op(cmd, other)).status).toBe(409);
    expect(f.cli.mock.calls.some(([a]) => a[1] === "confirm")).toBe(false);
  });
  it("keeps disconnect available if a logged-in profile stops being a personal space", async () => {
    const f = fixture();
    await f.bind();
    f.cli
      .mockResolvedValueOnce({ loggedIn: true })
      .mockRejectedValueOnce(Error("not a personal space"));
    expect(await (await f.admin("status")).json()).toMatchObject({ bound: true, matches: false });
    expect((await f.admin("disconnect", {})).status).toBe(200);
  });
  it("rejects untrusted authorization URLs", async () => {
    const f = fixture();
    f.bad();
    expect((await f.admin("login", {})).status).toBeGreaterThanOrEqual(400);
    expect(f.cli.mock.calls.some(([a]) => a[1] === "wait")).toBe(false);
  });
});
describe("Dreamina canvas", () => {
  it("accepts the OpenAPI canvas examples and uses the selected project for node reads", async () => {
    const f = fixture();
    f.signedIn();
    expect((await f.admin("bind", { accountId: uid })).status).toBe(200);
    const paths = buildOpenApiDocument().paths as Record<
      string,
      {
        post: {
          requestBody: {
            content: {
              "application/json": { examples: Record<string, { value: Record<string, unknown> }> };
            };
          };
        };
      }
    >;
    const examples =
      paths["/v1/dreamina/execute"]?.post.requestBody.content["application/json"].examples;
    expect(examples).toBeDefined();
    const list = await f.op(examples?.list?.value);
    expect(await list.json()).toMatchObject({ data: { items: [{ projectId: project }] } });
    const receipt = randomUUID();
    const create = await f.op(examples?.create?.value, receipt);
    expect(await create.json()).toMatchObject({
      data: { project: { projectId: expect.any(String) } },
    });
    expect((await f.op(examples?.create?.value, receipt)).status).toBe(409);
    const models = await f.op(examples?.models?.value);
    expect(await models.json()).toMatchObject({ data: { items: [{ model: image }] } });
    const videos = await f.op(examples?.videos?.value);
    expect(await videos.json()).toMatchObject({ data: { items: [{ model: video }] } });
    const nodes = await f.op({ ...examples?.nodes?.value, project_id: project });
    expect(nodes.status).toBe(200);
    expect(f.cli.mock.calls.at(-1)?.[0]).toEqual(
      expect.arrayContaining(["node", "ls", "--project-id", project]),
    );
  });

  it("only lists permitted model discovery for ordinary keys", async () => {
    const f = fixture();
    await f.bind();
    const manifest = () =>
      f.app.request("/v1/dreamina/commands", { headers: { Authorization: "Bearer test" } });
    const r = await manifest();
    expect(r.status).toBe(200);
    const body = (await r.json()) as { commands: { command: string }[] };
    const names = body.commands.map((c) => c.command);
    expect(names).toEqual(
      expect.arrayContaining([
        "node create audio",
        "node create model3d",
        "node translate video",
        "node edit table",
        "node recreate video",
        "workflow run",
        "resource upload",
        "director apply",
        "model",
      ]),
    );
    expect(names).not.toContain("auth desktop");
    f.identity.role = "user";
    expect(await (await manifest()).json()).toMatchObject({ commands: [{ command: "model ls" }] });
    expect((await f.op({ command: "node ls" })).status).toBe(403);
    expect((await f.op({ command: "node ls" }, randomUUID(), "bad")).status).toBe(401);
    expect(f.cli).not.toHaveBeenCalled();
  });
  it("prevents unscoped executables, local paths, raw tokens, over-budget and duplicate writes", async () => {
    const f = fixture();
    await f.bind();
    for (const payload of [
      { command: "node ls; date" },
      { command: "auth logout" },
      { command: "node ls", options: { "project-id": randomUUID() } },
      { command: "node ls", args: ["--profile", "default"] },
      { command: "node edit table", options: { "node-id": "node_1", ops: "@/etc/passwd" } },
      { command: "resource upload", options: { file: "/etc/passwd" } },
      { command: "resource upload", options: { "source-url": "http://localhost" } },
      { command: "node run", options: { "node-id": ["node_1"], "credit-token": "other" } },
      { command: "node create audio", options: { run: true } },
      { command: "node create image", options: { run: true, "credit-ceiling": 11 } },
      { command: "node create text", options: { text: "x" } },
      { command: "workflow run", options: { "quote-id": "foreign" }, credit_ceiling: 1 },
      { command: "node ls", options: { yes: true } },
      { command: "director apply", options: { input: "/etc/passwd" } },
      { command: "node delete", options: { "node-id": ["node_1"] } },
    ]) {
      const r = await f.op({
        confirm: true,
        ...payload,
        ...(payload.command === "node create text" ? { confirm: false } : {}),
      });
      expect(r.status, JSON.stringify(payload)).toBeGreaterThanOrEqual(400);
    }
    expect(f.cli.mock.calls.filter(([a]) => a[0] !== "space")).toHaveLength(0);
    const id = randomUUID();
    const cmd = {
      command: "node create video",
      options: {
        mode: "m2v",
        model: video,
        ref: ["node:node_1", "res:resource_1"],
        run: true,
        prompt: "one ; $(secret)",
        "credit-ceiling": 4,
      },
      confirm: true,
    };
    const res = await Promise.all([f.op(cmd, id), f.op(cmd, id)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const calls = f.cli.mock.calls.filter(([a]) => a[0] === "node");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toEqual(
      expect.arrayContaining([
        "--project-id",
        project,
        "--submit-id",
        "--ref",
        "node:node_1",
        "res:resource_1",
        "one ; $(secret)",
        "--credit-ceiling",
        "4",
      ]),
    );
    expect(JSON.stringify([...f.store]) + JSON.stringify(f.log.mock.calls)).not.toContain(
      "$(secret)",
    );
    expect(await res.find((r) => r.ok)?.text()).not.toMatch(/sensitive|directory/);
    f.switchAccount();
    expect((await f.op({ command: "node ls" })).status).toBe(503);
  });
  it("preserves server-side approval and permits safe file transfer", async () => {
    const f = fixture();
    await f.bind();
    const up = await f.op({
      command: "resource upload",
      confirm: true,
      upload: { extension: "png", base64: "YWJj" },
    });
    expect(up.status).toBe(200);
    expect(await up.json()).toMatchObject({ data: { contents: "abc" } });
    expect(existsSync(f.path())).toBe(false);
    const down = await f.op({ command: "resource download", args: ["resource_1"] });
    expect(await down.text()).not.toContain("secret");
    expect(f.cli.mock.calls.at(-1)?.[0]).toContain("--url-only");
    for (const cmd of [
      { command: "node run", options: { "node-id": ["node_1"] }, credit_ceiling: 3 },
      { command: "node delete", options: { "node-id": ["node_2"] } },
      { command: "workflow quote", options: { source: "group", "group-node-id": "node_3" } },
      { command: "workflow run", options: { "quote-id": "quote_1" }, credit_ceiling: 4 },
    ]) {
      const r = await f.op({
        ...cmd,
        confirm: true,
        ...(cmd.command === "node delete" ? { confirm_delete: true } : {}),
      });
      expect(r.status, cmd.command).toBe(200);
      expect(await r.text()).not.toContain(token);
    }
    expect(f.cli.mock.calls.filter(([a]) => a.includes(token))).toHaveLength(3);
    expect(JSON.stringify([...f.store])).not.toContain(token);
  });
  it("accepts media dry runs without a write and rejects a mismatched bound user", async () => {
    const f = fixture();
    await f.bind();
    expect(
      (
        await f.op(
          {
            command: "node create image",
            options: { "dry-run": true, mode: "i2i", ref: ["node:node_x"] },
          },
          "",
        )
      ).status,
    ).toBe(200);
    f.switchAccount();
    expect((await f.op({ command: "node ls" })).status).toBe(503);
  });
});

it("makes the selected models immediately usable on the standard routes, and withdraws both on disconnect", async () => {
  const f = fixture();
  const select = () =>
    selectDreaminaMedia(f.connection, "image", {}, f.identity, new AbortController().signal);
  expect((await select()).ok).toBe(false);
  await f.bind();
  const selected = await select();
  if (!selected.ok) throw Error("missing fixed binding");
  expect(dreaminaImageChain(selected.provider)).toMatchObject({
    ok: true,
    isLane: true,
    laneName: "dreamina-image",
    targets: [{ providerModel: image }],
  });
  const target = dreaminaVideoTarget(selected.provider);
  expect(target).toMatchObject({
    laneName: "dreamina-video",
    providerModel: video,
    nativeTask: { profile: "dreamina" },
  });
  await f.admin("disconnect", {});
  expect((await select()).ok).toBe(false);
});

it("does not allow embedded director file reads or cross-project workflow cancellation", async () => {
  const f = fixture();
  await f.bind();
  const unsafe = await f.op({
    command: "director apply",
    options: { "node-id": "node_d" },
    input: [{ op: "motion.import", params: { file: "/etc/passwd" } }],
    confirm: true,
  });
  expect(unsafe.status).toBe(400);
  const cancel = await f.op({ command: "workflow cancel", args: ["run_1"], confirm: true });
  expect(cancel.status).toBe(403);
  expect(f.cli.mock.calls.some(([a]) => a.includes("cancel") || a.includes("apply"))).toBe(false);
});
it("retrieves the original submit IDs without another execution and hides them from other keys", async () => {
  const f = fixture();
  await f.bind();
  const key = randomUUID();
  const read = () =>
    f.app.request("/v1/dreamina/operations/" + key, { headers: { Authorization: "Bearer test" } });
  const res = await f.op(
    {
      command: "node translate video",
      options: { "node-id": ["node_x"], "target-language": ["en", "fr"], "credit-ceiling": 3 },
      confirm: true,
    },
    key,
  );
  const out = (await res.json()) as { submit_ids: string[] };
  expect(out.submit_ids).toHaveLength(2);
  const saved = await read();
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    submit_ids: out.submit_ids,
    command: "node translate video",
  });
  f.identity.keyId = "k2";
  expect((await read()).status).toBe(404);
});
it("refreshes only the configured CLI session without handing tokens to the browser", async () => {
  const f = fixture();
  await f.bind();
  expect((await f.admin("refresh", {})).status).toBe(200);
  expect(f.cli.mock.calls.some(([a]) => a[0] === "auth" && a[1] === "refresh")).toBe(true);
});
it("rejects raw command access with key limits or an unavailable config store", async () => {
  const f = fixture();
  await f.bind();
  for (const cap of [
    { blockedModels: ["*"] },
    { allowedLanes: ["dreamina-image"] },
    { budget: { requests: 1 } },
  ]) {
    f.identity.caps = cap;
    expect((await f.op({ command: "canvas ls" })).status).toBe(403);
  }
  f.identity.caps = {};
  f.db.compareAndSet = undefined;
  expect(
    (
      await f.op({
        command: "node create text",
        options: { title: "test", text: "demo" },
        confirm: true,
      })
    ).status,
  ).toBe(503);
  expect(f.cli.mock.calls.some(([a]) => a[0] === "node")).toBe(false);
});

it("filters ordinary model discovery by type, lane and blocked model without exposing the account", async () => {
  const f = fixture();
  f.signedIn();
  await f.connection.save({ accountId: uid, maxCredits: null });
  f.identity.role = "user";
  f.identity.caps = { allowedLanes: ["dreamina-video"] };
  const query = { command: "model ls", options: { type: "video" } };
  expect(await (await f.op(query)).json()).toEqual({ data: { items: [{ model: video }] } });
  expect((await f.op({ ...query, options: { type: "image" } })).status).toBe(403);
  for (const body of [
    { command: "canvas ls" },
    { command: "canvas create", confirm: true },
    { command: "resource upload" },
    { ...query, project_id: project },
    { ...query, options: { type: "video", refresh: true } },
  ])
    expect((await f.op(body)).status).toBe(403);
  f.identity.caps = { blockedModels: [video] };
  expect(await (await f.op(query)).json()).toEqual({ data: { items: [] } });
  expect(f.cli.mock.calls.some(([a]) => a[0] === "canvas" || a[0] === "resource")).toBe(false);
});
