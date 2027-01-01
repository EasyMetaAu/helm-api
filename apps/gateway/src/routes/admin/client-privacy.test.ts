import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { AppEnv } from "../../app.js";
import { outboundPrivacyMiddleware } from "../../middleware/outbound-privacy.js";
import { createClientPrivacy, registerClientPrivacy } from "./client-privacy.js";

function store() {
  const m = new Map<string, string>();
  return {
    m,
    async get(k: string) {
      return m.get(k) ?? null;
    },
    async set(k: string, v: string) {
      m.set(k, v);
    },
    async compareAndSet(k: string, expected: string | null, v: string) {
      if ((m.get(k) ?? null) !== expected) return false;
      m.set(k, v);
      return true;
    },
  };
}
const path = "/admin/api/settings/client-privacy";
const enc = Buffer.alloc(32, 3);
describe("client privacy settings", () => {
  it("keeps the boot policy, validates and applies changes for Messages and counting only", async () => {
    const config = store();
    const policy = await createClientPrivacy(config, "off", enc);
    const app = new Hono<AppEnv>();
    registerClientPrivacy(app, policy);
    app.use("*", outboundPrivacyMiddleware("off", enc, policy.current));
    const seen: string[] = [];
    app.post("*", async (c) => {
      const body = await c.req.json();
      seen.push(body.content);
      return c.json(body);
    });
    const input = { content: "/Users/alice/Projects/repo/Orchid" };
    const send = (url: string, data: unknown, method = "POST") =>
      app.request(url, {
        method,
        body: JSON.stringify(data),
        headers: { "content-type": "application/json" },
      });
    const next = {
      revision: null,
      mode: "mask",
      contacts: true,
      projects: true,
      terms: ["Orchid"],
    };
    const preview = await send(path + "/preview", { ...next, sample: input.content });
    expect(await preview.json()).toMatchObject({
      count: 3,
      categories: { username: 1, project: 1, custom: 1 },
      roundTrip: true,
    });
    const cwd = "/Users/alice/Projects/Team A/Project X";
    const projected = await send(path + "/preview", {
      ...next,
      sample: " - Primary working directory: " + cwd + "\n" + cwd + "/src/index.ts",
    });
    const result = (await projected.json()) as { masked: string };
    expect(result).toMatchObject({ roundTrip: true, categories: { username: 1, project: 2 } });
    expect(result.masked).not.toMatch(/alice|Team A|Project X/);
    expect(result.masked).toContain("/src/index.ts");
    expect(config.m.size).toBe(0);
    expect((await send(path, { ...next, mode: "typo" }, "PUT")).status).toBe(400);
    expect((await send(path, next, "PUT")).status).toBe(200);
    expect(JSON.stringify([...config.m.values()])).not.toContain("Orchid");
    expect(await (await app.request(path)).json()).toMatchObject({
      mode: "mask",
      termCount: 1,
      encrypted: true,
    });
    expect(await (await app.request(path)).text()).not.toContain("Orchid");
    for (const url of ["/v1/messages", "/v1/messages/count_tokens", "/messages"]) {
      expect(await (await send(url, input)).json()).toEqual(input);
      expect(seen.at(-1)).not.toMatch(/alice|repo|Orchid/);
    }
    await send("/v1/chat/completions", input);
    expect(seen.at(-1)).toBe(input.content);
    const restored = await createClientPrivacy(config, "block", enc);
    expect((await restored.current()).mode).toBe("block");
    expect((await restored.current()).terms).toEqual(["Orchid"]);
    await expect(createClientPrivacy(config, "off", Buffer.alloc(32, 4))).rejects.toThrow();
  });
  it("rejects unencrypted terms, stale edits and unreadable configuration", async () => {
    const config = store();
    const app = new Hono<AppEnv>();
    registerClientPrivacy(app, await createClientPrivacy(config, "off", null));
    const put = (terms?: string[]) =>
      app.request(path, {
        method: "PUT",
        body: JSON.stringify({
          revision: null,
          mode: "mask",
          contacts: false,
          projects: false,
          terms,
        }),
      });
    expect((await put(["secretword"])).status).toBe(400);
    expect((await put()).status).toBe(200);
    const key = [...config.m.keys()][0] ?? "missing";
    config.m.set(key, "broken");
    expect((await put()).status).toBe(409);
    await expect(createClientPrivacy(config, "off", null)).rejects.toThrow();
  });
});
it("refreshes policy across replicas and rejects stale page versions", async () => {
  const config = store();
  const a = await createClientPrivacy(config, "off", enc);
  const b = await createClientPrivacy(config, "off", enc);
  const old = { revision: null, mode: "mask" as const, projects: false, contacts: false };
  expect(await a.save(old)).toBe(200);
  expect((await b.current()).mode).toBe("mask");
  expect(await a.save({ ...old, mode: "off" })).toBe(409);
});

it("requires explicit per-category choices and respects the server floor and block policy", async () => {
  const db = store();
  const config = await createClientPrivacy(db, "off", null);
  expect(await config.current()).toMatchObject({ images: "reject", signedHistory: "reject" });
  const app = new Hono<AppEnv>();
  registerClientPrivacy(app, config);
  const next = {
    mode: "mask",
    contacts: false,
    projects: false,
    revision: null,
    images: "original",
    signedHistory: "omit",
  };
  const put = (body: unknown) => app.request(path, { method: "PUT", body: JSON.stringify(body) });
  expect((await put({ ...next, images: "any" })).status).toBe(400);
  expect((await put(next)).status).toBe(200);
  expect(await config.current()).toMatchObject({ images: "original", signedHistory: "omit" });
  for (const floor of ["mask", "block"] as const) {
    const strict = await createClientPrivacy(db, floor, null);
    expect(await strict.current()).toMatchObject({ images: "reject", signedHistory: "reject" });
  }
  const revision = (await config.view()).revision;
  expect((await put({ ...next, revision, mode: "block" })).status).toBe(200);
  expect(await config.current()).toMatchObject({ images: "reject", signedHistory: "reject" });
});
