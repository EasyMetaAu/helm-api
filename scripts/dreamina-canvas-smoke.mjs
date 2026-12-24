// Run with docker run --rm --network none -i IMAGE node --input-type=module - < scripts/dreamina-canvas-smoke.mjs
import { strict as assert } from "node:assert";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Hono } from "hono";
import { basicAuth } from "./dist/middleware/basic-auth.js";
import { DreaminaConnection } from "./dist/dreamina-connection.js";
import { registerDreaminaAdmin } from "./dist/routes/admin/dreamina.js";
import { registerDreaminaCanvas } from "./dist/routes/dreamina-canvas.js";
const cli = (...args) =>
  JSON.parse(
    execFileSync(
      "dreamina-canvas",
      [...args, "--format", "json", "--non-interactive", "--profile", "helm"],
      { maxBuffer: 3000000, stdio: ["ignore", "pipe", "pipe"], timeout: 15000 },
    ),
  ).data;
assert.equal(cli("auth", "status").loggedIn, false);
const root = cli("schema");
root.subcommands = root.subcommands
  .filter((x) => x.name !== "director")
  .concat(cli("schema", "director").subcommands);
const publicCommands = new Map();
function walk(node, path = "") {
  for (const s of node.subcommands ?? []) {
    const name = (path + " " + s.name).trim();
    if (!s.subcommands?.length || s.successData?.fields?.length)
      publicCommands.set(name, s);
    walk(s, name);
  }
}
walk(root);
const rows = new Map(),
  encKey = randomBytes(32),
  project = randomUUID(),
  admin = randomUUID(),
  api = randomUUID(),
  uid = "123456789";
const db = {
  get: async (k) => rows.get(k) ?? null,
  compareAndSet: async (k, v, next) => {
    if ((rows.get(k) ?? null) !== v) return false;
    rows.set(k, next);
    return true;
  },
};
const app = new Hono();
app.use(
  "/admin/api/*",
  basicAuth(
    { enabled: true, username: "test", password: admin },
    { allowSession: true },
  ),
);
const simulated = async (args) => {
  const cmd = args.slice(0, 2).join(" ");
  if (cmd === "space current") return { userId: uid, kind: "personal" };
  if (cmd === "auth status") return { loggedIn: true };
  if (cmd === "canvas ls")
    return { items: [{ name: "fixture", projectId: project }] };
  if (cmd === "model ls") return { items: [{ model: "seedream_5.5" }] };
  if (
    cmd === "node create" &&
    args.includes("--dry-run") &&
    args.includes(project)
  ) {
    const p = cli(...args);
    assert.equal(p.dryRun, true);
    assert.deepEqual(p.sideEffects, []);
    return p;
  }
  throw Error("not an allowed offline action");
};
const connection = new DreaminaConnection(db, encKey, undefined, simulated);
registerDreaminaAdmin(app, connection);
registerDreaminaCanvas(app, connection, {
  auth: {
    resolve: async (v) =>
      v === api
        ? { keyId: "fixture", accountId: "fixture", role: "root" }
        : null,
  },
});
const headers = {
  authorization: "Bearer " + api,
  "content-type": "application/json",
};
const base = "/admin/api/dreamina";
assert.equal((await app.request(base + "/status")).status, 401);
assert.equal(
  (
    await app.request(base + "/bind", {
      method: "POST",
      headers: {
        authorization:
          "Basic " + Buffer.from("test:" + admin).toString("base64"),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        accountId: uid,
        projectId: project,
        maxCredits: 0,
        imageModel: "seedream_5.5",
      }),
    })
  ).status,
  200,
);
assert(!JSON.stringify([...rows]).includes(project));
const { commands } = await (
  await app.request("/v1/dreamina/commands", { headers })
).json();
assert.equal(commands.length, 75);
for (const c of commands) {
  const official = publicCommands.get(c.command);
  assert.ok(official, c.command);
  for (const [k, t] of Object.entries(c.options))
    assert.equal(
      official.flags.find((f) => f.name === k)?.type,
      t,
      c.command + " " + k,
    );
  assert.equal(
    c.write,
    (official.writes && c.command !== "update") ||
      c.command === "workflow quote",
    c.command,
  );
}
console.log(
  "Protected admin and encrypted binding OK. Verified",
  commands.length,
  "commands against",
  publicCommands.size,
  "official command schemas.",
);
for (const [kind, options] of [
  ["image", { mode: "i2i", prompt: "red cube", ref: ["node:node_test"] }],
  ["video", { mode: "m2v", prompt: "a red cube", ref: ["node:node_test"] }],
  [
    "audio",
    {
      mode: "tts",
      prompt: "Hello",
      model: "offline_placeholder",
      "voice-id": "1234",
    },
  ],
  [
    "model3d",
    { mode: "text_to_3d", prompt: "a red cube", model: "offline_placeholder" },
  ],
  ["text", { text: "text" }],
  ["element", { main: "node_test" }],
  ["table", { template: "blank" }],
  ["timeline", { clip: ["node_test"] }],
]) {
  const res = await app.request("/v1/dreamina/execute", {
    method: "POST",
    headers,
    body: JSON.stringify({
      command: "node create " + kind,
      options: { ...options, "dry-run": true, title: "offline" },
    }),
  });
  assert.equal(res.status, 200, kind);
  assert.equal((await res.json()).data.dryRun, true);
  console.log("Official CLI dry run", kind, "OK");
}
