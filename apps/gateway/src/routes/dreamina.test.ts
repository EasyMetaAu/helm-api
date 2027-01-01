import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CircuitBreaker, ResponsesRegistryRecord } from "@helm/core";
import { ProviderConfigSchema } from "@helm/shared";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import { DreaminaConnection } from "../dreamina-connection.js";
import { dreaminaVideoPoll } from "../dreamina-media.js";
import type { AtomicResponsesRegistryPort } from "../responses-registry.js";
import { buildProviderClients, testStaticProviderKey } from "../server.js";
import { registerImagesRoute } from "./images.js";
import type { MessagesIdentity } from "./messages.js";
import { nativeMediaProfile } from "./native-media-profile.js";
import type { RecordServedDeps } from "./payload-capture.js";
import { registerVideosRoute } from "./videos.js";

const project = randomUUID();
const config = {
  name: "dreamina",
  type: "dreamina",
  media_account_id: "999999999999999999",
  dreamina: { profile: "helm", project_id: project, max_credits: 50 },
  models: [
    { alias: "dreamina/image", provider_model: "seedream_5.5" },
    { alias: "dreamina/video", provider_model: "video_fixture" },
  ],
};
let dir: string;
const receipt = randomUUID();
const image = "/v1/images/generations",
  video = "/v1/videos/generations";
const setMode = (mode: string) => writeFileSync(resolve(dir, "mode"), mode);
const lines = () =>
  readFileSync(resolve(dir, "calls"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s) as string[]);
const writes = () => lines().filter((a) => a[0] === "node");
beforeEach(() => {
  dir = mkdtempSync(resolve("node_modules", ".dreamina-test-"));
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  vi.stubEnv("HELM_ADMIN_PASSWORD", "must-not-leak");
  setMode("success");
  writeFileSync(resolve(dir, "calls"), "");
  writeFileSync(
    resolve(dir, "dreamina-canvas"),
    `#!/usr/bin/env node
const fs=require("node:fs"), a=process.argv.slice(2), mode=fs.readFileSync(__dirname+"/mode","utf8");
const arg=k=>a[a.indexOf("--"+k)+1];
fs.appendFileSync(__dirname+"/calls",JSON.stringify(a)+"\\n");
if (process.env.HELM_ADMIN_PASSWORD||arg("profile")!=="helm"||arg("format")!=="json"||!a.includes("--non-interactive")||a.includes("--yes"))process.exit(2);
let data;
if(a[0]==="space")data={kind:"personal",userId:mode==="other"?"888":"999999999999999999"};
else if(a[0]==="resource"&&a[1]==="upload"){
 const bytes=fs.readFileSync(arg("file"));
 if(bytes.readUInt32BE(0)!==0x89504e47||!arg("project-id")||!arg("resource-id"))process.exit(2);
 data={resourceId:mode==="bad-upload"?"wrong":arg("resource-id"),mediaType:"image"};
}
else if(a[0]==="node"){
 if(mode==="approval" || mode==="lost"){console.error(JSON.stringify({schemaVersion:"2",ok:false,error:{code:mode==="approval"?40018:20089,message:"secret-in-cli"},creditConfirmation:{minimumCreditCeiling:51}}));process.exit(mode==="approval"?10:20)}
 data={submission:{submitId:mode==="wrong"? "bad":arg("submit-id"),state:"ACCEPTED",resources:[]}};
}else if(a[0]==="operation")data={operationRef:a[2],state:mode==="pending"?"running":"succeeded",resources:[{resourceId:"resource_123",state:mode==="failed"?"failed":"succeeded"}]};
else if(a[0]==="resource"&&a[1]==="download"&&a.includes("--url-only"))data={resourceId:a[2],downloadUrl:mode==="unsafe"?"file:///tmp/invalid":"https://cdn.example/asset?signature=private"};
else process.exit(2);
console.log(JSON.stringify({schemaVersion:"2",ok:true,data}));`,
    { mode: 0o755 },
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function fixture(managed?: DreaminaConnection) {
  const p = ProviderConfigSchema.parse(config);
  const client = buildProviderClients([p], "https://unused.example", 1000).get(p.name);
  if (!client?.videoGeneration || !client.videoRetrieve || !client.imageGeneration)
    throw Error("missing client");
  const { videoGeneration, videoRetrieve } = client;
  const profile = nativeMediaProfile(p, "video");
  const rows = new Map<string, ResponsesRegistryRecord>();
  const registry: AtomicResponsesRegistryPort = {
    put: async (row) => {
      rows.set(row.responseId, row);
    },
    putIfAbsent: async (row) => {
      if (rows.has(row.responseId)) return false;
      rows.set(row.responseId, row);
      return true;
    },
    get: async (id, who) => {
      const row = rows.get(id);
      return row?.keyId === who.keyId ? row : null;
    },
  };
  const identity: MessagesIdentity = {
    keyId: "key-A",
    accountId: "owner",
    caps: { allowedLanes: ["dreamina-image", "dreamina-video"] },
  };
  const auth = {
    resolve: async (credential: string | null) => (credential === "test" ? identity : null),
  };
  const app = new Hono<AppEnv>();
  const settleBudget = vi.fn();
  const reserveRequest = vi.fn().mockResolvedValue(true);
  const check = vi.fn().mockResolvedValue({ overBudget: false });
  const enqueuePayload = vi.fn();
  const enqueueTelemetry = vi.fn();
  const record = {
    telemetry: { insert: vi.fn() },
    redact: (d: unknown) => d,
    now: Date.now,
    capturePayloads: () => true,
    writes: { enqueuePayload, enqueueTelemetry },
  } as unknown as RecordServedDeps;
  registerImagesRoute(app, {
    dreamina: managed,
    auth,
    registry,
    settleBudget,
    reserveRequest,
    budgetGate: { check },
    record,
    breaker: {
      canAttempt: () => ({ allow: true }),
      recordSuccess: vi.fn(),
      recordAbort: vi.fn(),
      recordFailure: vi.fn(),
    } as unknown as CircuitBreaker,
    costOf: () => null,
    resolveImageChain: () => ({
      ok: true,
      isLane: true,
      laneName: "dreamina-image",
      candidateChain: ["dreamina/image"],
      targets: [{ client, providerModel: "seedream_5.5", kind: "openai", alias: "dreamina/image" }],
    }),
  });
  registerVideosRoute(app, {
    dreamina: managed,
    auth,
    registry,
    settleBudget,
    reserveRequest,
    budgetGate: { check },
    resolver: {
      create: async () => ({
        nativeTask: profile,
        providerAlias: "dreamina/video",
        providerName: p.name,
        providerModel: "video_fixture",
        providerAccount: p.media_account_id ?? null,
        laneName: "dreamina-video",
        client: {
          create: (body, signal, _, providerRequestId) =>
            videoGeneration(body, { signal, providerRequestId }),
        },
      }),
      poll: async (record) =>
        managed
          ? dreaminaVideoPoll(managed, record)
          : {
              nativeTask: nativeMediaProfile(p, "video"),
              retrieve: (id, signal) => videoRetrieve(id, { signal }),
            },
    },
  });
  const post = (path: string, fields: Record<string, unknown> = {}, id: string = receipt) =>
    app.request(path, {
      method: "POST",
      headers: {
        authorization: "Bearer test",
        "content-type": "application/json",
        "Idempotency-Key": id,
      },
      body: JSON.stringify({
        model: path === image ? "dreamina-image" : "dreamina-video",
        prompt: "a red cube; $(exit 1)",
        credit_ceiling: 30,
        ...fields,
      }),
    });
  const get = (path: string) =>
    app.request(`/v1/videos/${path}`, { headers: { authorization: "Bearer test" } });
  return {
    app,
    identity,
    post,
    get,
    p,
    client,
    rows,
    registry,
    settleBudget,
    reserveRequest,
    check,
    enqueuePayload,
    enqueueTelemetry,
  };
}
it("uses a dedicated CLI identity, rejects unsafe configurations and exposes no chat provider", async () => {
  for (const bad of [
    { media_account_id: undefined },
    { api_key_env: "KEY" },
    { base_url: "https://example.org" },
    { dreamina: undefined },
    { dreamina: { ...config.dreamina, profile: "../other" } },
    { dreamina: { ...config.dreamina, max_credits: -1 } },
    { type: "openai", api_key_env: "KEY" },
  ])
    expect(ProviderConfigSchema.safeParse({ ...config, ...bad }).success).toBe(false);
  const { client, p } = fixture();
  expect(client.mediaOnly).toBe(true);
  await expect(testStaticProviderKey(p, "x")).rejects.toThrow("chat connectivity");
  expect(lines()).toHaveLength(0);
});
it("synchronously returns one image URL and only reads the original operation on replay", async () => {
  const { post, rows } = fixture();
  const res = await post(image, { size: "2K", aspect_ratio: "1:1" });
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toMatchObject({
    data: [{ url: "https://cdn.example/asset?signature=private" }],
  });
  expect(writes()[0]).toEqual(
    expect.arrayContaining([
      "--run",
      "--credit-ceiling",
      "30",
      project,
      "t2i",
      "seedream_5.5",
      "a red cube; $(exit 1)",
    ]),
  );
  expect((await post(image, { size: "2K", aspect_ratio: "1:1" })).status).toBe(200);
  expect((await post(image, { prompt: "different" })).status).toBe(409);
  expect(writes()).toHaveLength(1);
  expect(JSON.stringify([...rows.values()])).not.toMatch(/signature|red cube/);
});
it("binds video jobs to caller, profile and project, polls without a paid replay", async () => {
  const { post, get, identity, p } = fixture();
  const res = await post(video, { duration: 5, resolution: "720P" });
  expect(res.status).toBe(200);
  const { request_id: id } = (await res.json()) as { request_id: string };
  expect(writes()[0]).toEqual(expect.arrayContaining(["t2v", "video_fixture", "--duration", "5"]));
  expect((await post(video, { duration: 5, resolution: "720P" })).status).toBe(409);
  expect(writes()).toHaveLength(1);
  identity.keyId = "other";
  expect((await get(id)).status).toBe(404);
  identity.keyId = "key-A";
  setMode("pending");
  expect(await (await get(id)).json()).toMatchObject({ status: "in_progress" });
  setMode("success");
  const result = await get(id);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.json()).toMatchObject({
    status: "done",
    video: { url: "https://cdn.example/asset?signature=private" },
  });
  if (!p.dreamina) throw new Error("missing CLI config");
  p.dreamina.project_id = randomUUID();
  expect((await get(id)).status).toBe(409);
});
it.each([
  image,
  video,
])("rejects missing auth, invalid options, foreign references, budgets and changed account before generation %s", async (path) => {
  const { app, post, identity } = fixture();
  expect((await app.request(path, { method: "POST" })).status).toBe(401);
  for (const bad of [
    { credit_ceiling: 51 },
    { credit_ceiling: undefined },
    { prompt: "use {{node:node_test}}" },
    { profile: "other" },
    { prompt: "\u0000" },
    { n: 3 },
  ])
    expect((await post(path, bad)).status).toBe(400);
  expect((await post(path, {}, "bad")).status).toBe(400);
  identity.caps = { allowedLanes: ["other"] };
  expect((await post(path)).status).toBeGreaterThanOrEqual(400);
  identity.caps = {
    budget: {
      requests: null,
      tokens: null,
      spendUsd: 1,
      windowSeconds: null,
      behavior: "reject",
      degradeLane: null,
    },
  };
  expect((await post(path)).status).toBe(422);
  expect(lines()).toHaveLength(0);
  identity.caps = {};
  setMode("other");
  expect((await post(path)).status).toBe(503);
  expect(writes()).toHaveLength(0);
});
it.each([
  image,
  video,
])("does not echo CLI output or re-submit an unapproved task %s", async (path) => {
  setMode("approval");
  const { post } = fixture();
  const r = await post(path);
  expect(r.status).toBe(422);
  const body = await r.text();
  expect(body).toContain("credit_approval_required");
  expect(body).not.toContain("secret-in-cli");
  expect(writes()).toHaveLength(1);
});
it("recovers an ambiguous video submit only through the original handle", async () => {
  const { post, get } = fixture();
  setMode("lost");
  const res = await post(video);
  expect(res.status).toBe(503);
  const body = (await res.json()) as { error: { operation_id: string } };
  expect(body.error.operation_id).toBe(receipt);
  setMode("success");
  const lookup = await get(`operations/${receipt}`);
  const { request_id: id } = (await lookup.json()) as { request_id: string };
  expect(id).toBeTruthy();
  expect((await get(id)).status).toBe(200);
  expect(writes()).toHaveLength(1);
});
it.each([
  "wrong",
  "unsafe",
  "failed",
])("never returns success for invalid CLI results: %s", async (mode) => {
  setMode(mode);
  const { post } = fixture();
  const r = await post(image);
  expect(r.status).toBeGreaterThanOrEqual(400);
  expect(await r.text()).not.toContain("file://");
  expect(writes()).toHaveLength(1);
});
it.each([
  image,
  video,
])("reserves one paid operation per key under concurrent requests %s", async (path) => {
  const { identity, post, settleBudget, reserveRequest, rows } = fixture();
  identity.caps = {
    budget: {
      requests: 3,
      tokens: null,
      spendUsd: null,
      windowSeconds: null,
      behavior: "reject",
      degradeLane: null,
    },
  };
  const pair = await Promise.all([post(path), post(path)]);
  expect(pair.some((r) => r.status === 200)).toBe(true);
  expect(writes()).toHaveLength(1);
  expect(reserveRequest).toHaveBeenCalledTimes(1);
  expect(settleBudget).not.toHaveBeenCalled();
  expect([...rows.values()][0]?.selectedLane).toBe(path === video ? "video" : "dreamina-image");
});
it.each([image, video])("fails closed if the registry cannot reserve %s", async (path) => {
  const { post, registry } = fixture();
  registry.putIfAbsent = async () => {
    throw Error("secret-in-registry");
  };
  const r = await post(path);
  expect(r.status).toBe(503);
  expect(await r.text()).not.toContain("secret-in-registry");
  expect(lines()).toHaveLength(0);
});
const rolling = {
  requests: 1,
  tokens: null,
  spendUsd: null,
  windowSeconds: null,
  behavior: "degrade" as const,
  degradeLane: null,
};
it.each([
  image,
  video,
])("refuses exhausted degrade budgets and concurrent reservation losses %s", async (path) => {
  const { identity, post, check, reserveRequest } = fixture();
  identity.caps = { budget: rolling };
  check.mockResolvedValueOnce({ overBudget: true, behavior: "degrade" });
  expect((await post(path)).status).toBe(429);
  expect(reserveRequest).not.toHaveBeenCalled();
  reserveRequest.mockResolvedValueOnce(false);
  expect((await post(path, {}, randomUUID())).status).toBe(429);
  expect(writes()).toHaveLength(0);
});
it("recovers an image after a lost submission response without another create", async () => {
  const { post, identity, reserveRequest, check, settleBudget, enqueuePayload, enqueueTelemetry } =
    fixture();
  identity.caps = { budget: rolling };
  setMode("lost");
  expect((await post(image)).status).toBe(503);
  setMode("success");
  expect((await post(image)).status).toBe(200);
  expect(writes()).toHaveLength(1);
  expect(reserveRequest).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
  expect(settleBudget).not.toHaveBeenCalled();
  expect(enqueueTelemetry).toHaveBeenCalledTimes(2);
  expect(enqueuePayload).not.toHaveBeenCalled();
  expect(JSON.stringify(enqueueTelemetry.mock.calls)).not.toContain("red cube");
});

it("loads the opt-in YAML with the actual Helm catalog and resolver without enabling it by default", async () => {
  const { loadConfig, loadRuntimeCatalog } = await import("@helm/core");
  const { buildRegistry } = await import("../server.js");
  const { parse, stringify } = await import("yaml");
  const base = loadConfig({ env: {} });
  expect(base.providers.some((p) => p.type === "dreamina")).toBe(false);
  const sample = parse(readFileSync("config/dreamina.example.yaml", "utf8"));
  const readFile = (file: string) => {
    const content = readFileSync(file, "utf8");
    if (file.endsWith("/providers.yaml")) {
      const existing = parse(content);
      return stringify({ ...existing, providers: [...existing.providers, ...sample.providers] });
    }
    if (file.endsWith("/lanes.yaml")) return stringify({ ...parse(content), ...sample.lanes });
    if (file.endsWith("/capabilities.yaml"))
      return stringify({ ...parse(content), ...sample.capabilities });
    return content;
  };
  const runtime = loadConfig({ env: {}, readFile });
  const catalog = loadRuntimeCatalog({ readFile });
  const lanes = runtime.lanes ?? {};
  const registry = buildRegistry(
    runtime.providers,
    "unused",
    "https://unused.example",
    undefined,
    lanes,
    "https://unused.example",
  );
  for (const kind of ["image", "video"]) {
    const alias = lanes[`dreamina-${kind}`]?.primary ?? "";
    expect(registry.resolve(alias)).toMatchObject({
      ok: true,
      value: { providerName: "dreamina" },
    });
    expect(catalog.get(alias)?.capabilities[kind === "image" ? "outputImage" : "outputVideo"]).toBe(
      true,
    );
  }
});

it("routes new account-only media per request and polls using the original canvas", async () => {
  const other = randomUUID();
  let raw: string | null = null;
  const conn = new DreaminaConnection(
    {
      get: async () => raw,
      set: async () => {},
      compareAndSet: async (_, prev, next) => {
        if (prev !== raw) return false;
        raw = next;
        return true;
      },
    },
    Buffer.alloc(32, 1),
    undefined,
    async (a) => {
      if (a[0] === "auth") return { loggedIn: true };
      if (a[0] === "space") return { kind: "personal", userId: config.media_account_id };
      if (a[0] === "canvas")
        return {
          items: [
            { name: "A", projectId: project },
            { name: "B", projectId: other },
          ],
        };
      if (a[0] === "model")
        return { items: [{ model: a.includes("image") ? "seedream_5.5" : "video_fixture" }] };
      throw Error("unexpected command");
    },
  );
  await conn.save({ accountId: config.media_account_id, maxCredits: null });
  const { identity, post, get } = fixture(conn);
  const first = { project_id: project, dreamina_model: "seedream_5.5" };
  const second = { project_id: other, dreamina_model: "video_fixture" };
  expect((await post(image, first)).status).toBe(403);
  identity.role = "root";
  identity.caps = {};
  expect((await post(image)).status).toBe(400);
  expect((await post(video, { ...second, project_id: randomUUID() })).status).toBe(403);
  expect((await post(image, { ...first, dreamina_model: "bad" })).status).toBe(400);
  expect(writes()).toHaveLength(0);
  const res = await post(video, second);
  expect(res.status).toBe(200);
  const { request_id: id } = (await res.json()) as { request_id: string };
  expect((await post(image, first)).status).toBe(200);
  expect((await post(image, { ...first, project_id: other })).status).toBe(409);
  expect((await get(id)).status).toBe(200);
  expect(writes().map((a) => a[a.indexOf("--project-id") + 1])).toEqual([other, project]);
  expect(
    lines()
      .filter((a) => a[0] === "resource")
      .at(-1),
  ).toContain(other);
  await conn.save(null);
  expect((await get(id)).status).toBeGreaterThanOrEqual(400);
});

function cliArg(args: string[] | undefined, name: string) {
  const index = args?.indexOf(`--${name}`) ?? -1;
  const value = args?.[index + 1];
  if (index < 0 || !value) throw Error(`missing --${name}`);
  return value;
}
async function privateMedia() {
  const store = new Map<string, string>();
  const cli = vi.fn(async (args: string[]) => {
    if (args[0] === "auth") return { loggedIn: true };
    if (args[0] === "space") return { kind: "personal", userId: config.media_account_id };
    if (args[0] === "model")
      return { items: [{ model: args.includes("video") ? "seedance_2.6_flash" : "seedream_5.5" }] };
    if (args[0] === "canvas" && args[1] === "create")
      return { project: { projectId: args[args.indexOf("--project-id") + 1] } };
    throw Error("unexpected account command");
  });
  const conn = new DreaminaConnection(
    {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => {
        store.set(k, v);
      },
      compareAndSet: async (k, prev, v) => {
        if ((store.get(k) ?? null) !== prev) return false;
        store.set(k, v);
        return true;
      },
    },
    Buffer.alloc(32, 1),
    undefined,
    cli,
  );
  await conn.save({ accountId: config.media_account_id, maxCredits: 35 });
  const f = fixture(conn);
  f.identity.role = "user";
  const frame = {
    first_frame_png_base64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4n8EAAAPRAWj0T7bHAAAAAElFTkSuQmCC",
    dreamina_model: "seedance_2.6_flash",
    duration: 5,
    resolution: "720P",
    aspect_ratio: "16:9",
    credit_ceiling: 35,
  };
  return {
    ...f,
    frame,
    created: () => cli.mock.calls.filter(([args]) => args[0] === "canvas" && args[1] === "create"),
  };
}
it("submits a first frame from an ordinary key once, recovers and downloads only for its owner", async () => {
  const { post, get, frame, identity, created, enqueuePayload, rows } = await privateMedia();
  const result = await post(video, frame);
  expect(result.status).toBe(200);
  const { request_id: id } = (await result.json()) as { request_id: string };
  const upload = lines().find((a) => a[1] === "upload");
  const first = writes()[0];
  const canvas = cliArg(first, "project-id");
  expect(cliArg(upload, "project-id")).toBe(canvas);
  expect(cliArg(created()[0]?.[0], "project-id")).toBe(canvas);
  expect(existsSync(cliArg(upload, "file"))).toBe(false);
  expect(cliArg(first, "ref")).toBe(`res:${cliArg(upload, "resource-id")}`);
  expect(cliArg(first, "mode")).toBe("first_last_frame");
  expect(cliArg(first, "model")).toBe(frame.dreamina_model);
  expect(cliArg(first, "credit-ceiling")).toBe("35");
  expect((await post(video, frame)).status).toBe(409);
  expect((await get(`operations/${receipt}`)).status).toBe(200);
  expect(await (await get(id)).json()).toMatchObject({
    status: "done",
    video: { url: expect.stringMatching(/^https:/) },
  });
  expect(lines().filter((a) => a[1] === "upload")).toHaveLength(1);
  expect(writes()).toHaveLength(1);
  expect(JSON.stringify([lines(), [...rows.values()]])).not.toContain(frame.first_frame_png_base64);
  expect(enqueuePayload).not.toHaveBeenCalled();
  expect((await post(image, { dreamina_model: "seedream_5.5" }, randomUUID())).status).toBe(200);
  expect(cliArg(writes()[1], "project-id")).toBe(canvas);
  expect(created()).toHaveLength(1);
  identity.keyId = "key-B";
  expect((await get(id)).status).toBe(404);
  expect((await get(`operations/${receipt}`)).status).toBe(404);
  expect((await post(video, { ...frame, project_id: canvas })).status).toBe(403);
  expect((await post(video, { dreamina_model: frame.dreamina_model })).status).toBe(200);
  expect(cliArg(writes()[2], "project-id")).not.toBe(canvas);
  expect(cliArg(writes()[2], "mode")).toBe("t2v");
  expect(created()).toHaveLength(2);
});
it("enforces media policies and validates inputs before creating a key canvas or uploading", async () => {
  const { post, frame, identity, created } = await privateMedia();
  identity.caps = { allowedLanes: ["other"] };
  expect((await post(video, frame)).status).toBe(403);
  identity.caps = { blockedModels: ["seedance*"] };
  expect((await post(video, frame)).status).toBe(400);
  identity.caps = {};
  for (const invalid of [
    { credit_ceiling: 36 },
    { first_frame_png_base64: "YWJjZA==" },
    { first_frame_png_base64: "" },
    { ref: "res:" + randomUUID() },
    { prompt: "{{node:node_foo}}" },
  ])
    expect((await post(video, { ...frame, ...invalid })).status).toBe(400);
  expect(created()).toHaveLength(0);
  expect(lines()).toHaveLength(0);
  setMode("bad-upload");
  expect((await post(video, frame)).status).toBe(503);
  expect(writes()).toHaveLength(0);
  const upload = lines().find((a) => a[1] === "upload");
  expect(existsSync(cliArg(upload, "file"))).toBe(false);
});

it("rejects a truncated first frame before recording any operation or reserving budget", async () => {
  const { identity, post, frame, created, rows, reserveRequest } = await privateMedia();
  identity.caps = {
    budget: {
      requests: 1,
      tokens: null,
      spendUsd: null,
      windowSeconds: null,
      behavior: "reject",
      degradeLane: null,
    },
  };
  const corrupt = Buffer.from(frame.first_frame_png_base64, "base64");
  corrupt.fill(0, 41, 50);
  for (const data of [
    corrupt.toString("base64"),
    "iVBORw0KGgoAAAANSUhEUg==",
    Buffer.from(frame.first_frame_png_base64, "base64").subarray(0, 45).toString("base64"),
  ]) {
    expect((await post(video, { ...frame, first_frame_png_base64: data })).status).toBe(400);
  }
  expect(rows.size).toBe(0);
  expect(reserveRequest).not.toHaveBeenCalled();
  expect(created()).toHaveLength(0);
  expect(lines()).toHaveLength(0);
});
