import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import { parseUsage } from "./contract.js";
import { AgyAccounts, registerAgy, registerAgyAdmin } from "./routes.js";
import { agyWorker } from "./worker-app.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0)) fn();
});
const bucket = { id: "gemini-5h", window: "5h", remaining_fraction: 0.8125 };
const usage = {
  status: "SUCCESS",
  command: { name: "usage", data: { groups: [{ name: "Gemini", buckets: [bucket] }] } },
};
it("validates the official usage envelope and never guesses unavailable quota", () => {
  expect(parseUsage(usage)[0]).toMatchObject({ group: "Gemini", remaining: 81.25, reset: null });
  expect(() => parseUsage({ ...usage, status: "ERROR" })).toThrow();
  expect(() => parseUsage(JSON.parse(JSON.stringify(usage).replace("0.8125", "1.1")))).toThrow();
  expect(() => new AgyAccounts("first,../second")).toThrow();
  expect(() => new AgyAccounts("first,first")).toThrow();
});

async function fixture(
  lease = new AbortController(),
  offline = false,
  setup?: (runtime: { home: string; account: string; cli: string }) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), "ag-"));
  const cli = join(dir, "agy");
  writeFileSync(
    cli,
    `#!${process.execPath}
const fs=require('fs'),readline=require('readline'),[cmd,flag]=process.argv.slice(2);
const input=readline.createInterface({input:process.stdin});
const file=process.env.HOME+'/account';
fs.appendFileSync(file+'.calls',cmd+' ');
if(cmd==='login'&&fs.existsSync(file+'.error'))process.exit(2);
if(cmd==='login'&&flag==='--no-browser'){
 console.log('  https://accounts.google.com/o/oauth2/v2/auth?state=demo');
 input.once('line',code=>{if(code==='test-code')fs.writeFileSync(file,'ok');process.exit(code==='test-code'?0:1)})
}else if(cmd==='acp'){
 const write=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}));
 input.on('line',line=>{
 const {id,method,params,result}=JSON.parse(line);
 if(method==='initialize')write({id,result:{protocolVersion:1}});
 if(method==='session/new')write({id,result:{sessionId:'test'}});
 if(method==='session/set_model')write({id,result:{}});
 if(method==='session/prompt'){
 if(params.prompt[0].text==='hang'){
 write({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'started'}}}});
 return;
 }
 write({id:900,method:'session/request_permission',params:{}});
 global.promptId=id;
 }
 if(id===900&&result?.outcome.outcome==='cancelled'){
 for(const sessionId of ['wrong','test'])write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:sessionId}}}});
 write({id:global.promptId,result:{stopReason:'end_turn'}});
 }
 })
}else {
 if(cmd==='logout')fs.unlinkSync(file);
 if(!fs.existsSync(file)){console.error("Error: not signed in; run 'agy login' to sign in");process.exit(cmd==='logout'?0:1)}
 if(cmd==='login')console.log('Signed in as '+(fs.existsSync(file+'.changed')?'changed':require('path').basename(process.env.HOME))+'@example.org (Google OAuth).');
 if(cmd==='usage'&&fs.existsSync(file+'.offline'))process.exit(1);
 if(cmd==='usage'){
 const sample=${JSON.stringify(usage)};
 if(process.env.HOME.endsWith('two'))sample.command.data.groups[0].buckets[0].remaining_fraction=0.125;
 console.log(JSON.stringify(sample));
 }
 if(cmd==='models')console.log('gemini-neon-high\\tGemini Neon');
 process.exit(0)
}`,
    { mode: 0o700 },
  );
  for (const account of ["one", "two"]) {
    const home = join(dir, account);
    mkdirSync(home);
    if (account === "one") setup?.({ home, account, cli });
    if (offline) writeFileSync(join(home, "account.offline"), "");
    const server = createServer(getRequestListener(agyWorker({ account, home, cli }).fetch));
    await new Promise<void>((resolve) => server.listen(join(home, "worker.sock"), resolve));
    cleanup.push(() => {
      server.closeAllConnections();
      server.close();
    });
  }
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const app = new Hono<AppEnv>();
  const accounts = new AgyAccounts("one,two", dir);
  registerAgyAdmin(app, accounts);
  let held = false;
  registerAgy(app, accounts, {
    concurrencyGate: {
      async acquire() {
        if (held) return { ok: false, reason: "queue_full", retryAfterSeconds: 1 };
        held = true;
        return {
          ok: true,
          signal: lease.signal,
          release() {
            held = false;
          },
        };
      },
    },
    auth: {
      resolve: async (key) =>
        key === "unknown"
          ? null
          : {
              role: key === "user" ? "user" : "root",
              keyId: key ?? "none",
              accountId: "tenant",
              caps: {
                allowCustomModel: key !== "restricted",
                allowedLanes: key === "limited" ? ["tiny"] : null,
              },
            },
    },
  });
  return (path: string, body?: object, key = "root", origin = "http://localhost") =>
    app.request(path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        Origin: origin,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
}
it("isolates two real sockets, login challenges, quotas and ACP sessions", async () => {
  const req = await fixture(),
    admin = "/admin/api/agy/",
    api = "/v1/agy/";
  expect((await req(`${admin}one/login`, {}, "root", "https://other.test")).status).toBe(403);
  expect((await req(`${api}sessions`, { account: "one" }, "unknown")).status).toBe(401);
  for (const key of ["user", "limited", "restricted"])
    expect((await req(`${api}sessions`, { account: "one" }, key)).status).toBe(403);
  expect((await req(`${api}sessions`, {})).status).toBe(400);
  expect((await req(`${api}sessions`, { account: "other" })).status).toBe(404);
  for (const name of ["one", "two"]) {
    const login = (await (await req(`${admin + name}/login`, {})).json()) as {
      url: string;
      challenge: string;
    };
    expect(login.url).toContain("https://accounts.google.com/");
    expect(
      (
        await req(`${admin + name}/bind`, {
          challenge: "9f7a962e-1701-4b4a-87a5-907ae16c1a97",
          code: "test-code",
        })
      ).status,
    ).toBe(409);
    expect(
      (await req(`${admin + name}/bind`, { challenge: login.challenge, code: "test-code" })).status,
    ).toBe(200);
    expect(await (await req(`${admin + name}/usage`)).json()).toMatchObject({
      signedIn: true,
      email: `${name}@example.org`,
      windows: [{ remaining: name === "one" ? 81.25 : 12.5 }],
    });
  }
  for (const key of ["user", "limited", "restricted"])
    expect((await req("/v1/agy/usage?account=one", undefined, key)).status).toBe(403);
  for (const name of ["one", "two"]) {
    const quota = await (await req(`${api}usage?account=${name}`)).json();
    expect(quota).toMatchObject({ windows: [{ remaining: name === "one" ? 81.25 : 12.5 }] });
    expect(quota).not.toHaveProperty("email");
  }
  expect(await (await req(`${api}models?account=one`)).json()).toMatchObject({
    models: [{ id: "gemini-neon-high" }],
  });
  const { sessionId } = (await (
    await req(`${api}sessions`, { account: "one", model: "gemini-neon-high" })
  ).json()) as { sessionId: string };
  expect(sessionId).toBeTruthy();
  const path = `${api}sessions/${sessionId}`;
  expect((await req(`${path}/prompt`, { account: "two", prompt: "hi" })).status).toBe(404);
  expect((await req(`${path}/prompt`, { account: "one", prompt: "hi" }, "another")).status).toBe(
    404,
  );
  const result = await (await req(`${path}/prompt`, { account: "one", prompt: "hi" })).text();
  expect(result).toContain("event: delta");
  expect(result).toContain("test");
  expect(result).not.toContain("wrong");
  expect(result).toContain("event: done");
  const running = await req(`${path}/prompt`, { account: "one", prompt: "hang" });
  expect((await req(`${path}/cancel`, { account: "one" })).status).toBe(200);
  expect(await running.text()).toContain("outcome_unknown");
  expect((await req(`${admin}one/logout`, {})).status).toBe(200);
  expect(await (await req(`${admin}one/usage`)).json()).toMatchObject({ signedIn: false });
  expect(await (await req(`${admin}two/usage`)).json()).toMatchObject({ signedIn: true });
});

it("reports interrupted streams when the admission lease is lost", async () => {
  const lease = new AbortController();
  const req = await fixture(lease);
  const login = (await (await req("/admin/api/agy/one/login", {})).json()) as { challenge: string };
  await req("/admin/api/agy/one/bind", { challenge: login.challenge, code: "test-code" });
  const session = (await (await req("/v1/agy/sessions", { account: "one" })).json()) as {
    sessionId: string;
  };
  const running = await req(`/v1/agy/sessions/${session.sessionId}/prompt`, {
    account: "one",
    prompt: "hang",
  });
  lease.abort();
  expect(await running.text()).toContain("outcome_unknown");
});

it("leaves logout available when a signed-in account cannot report quota", async () => {
  const req = await fixture(undefined, true);
  const login = (await (await req("/admin/api/agy/one/login", {})).json()) as { challenge: string };
  await req("/admin/api/agy/one/bind", { challenge: login.challenge, code: "test-code" });
  expect(await (await req("/admin/api/agy/one/usage")).json()).toMatchObject({
    signedIn: true,
    quotaUnavailable: true,
    windows: [],
  });
  expect((await req("/v1/agy/usage?account=one")).status).toBe(503);
  expect((await req("/admin/api/agy/one/logout", {})).status).toBe(200);
});

it("keeps an optional OAuth label with the worker identity until logout without exposing it to task clients", async () => {
  const request = await fixture();
  const base = "/admin/api/agy/one/";
  const login = async () =>
    ((await (await request(`${base}login`, {})).json()) as { challenge: string }).challenge;
  const challenge = await login();
  expect(
    (await request(`${base}bind`, { challenge, code: "test-code", label: "bad\nlabel" })).status,
  ).toBe(400);
  expect(
    (await request(`${base}bind`, { challenge, code: "test-code", label: "  工作  " })).status,
  ).toBe(200);
  expect(await (await request(`${base}usage`)).json()).toMatchObject({
    signedIn: true,
    label: "工作",
  });
  expect(await (await request("/v1/agy/usage?account=one")).json()).not.toHaveProperty("label");
  expect((await request(`${base}logout`, {})).status).toBe(200);
  expect(
    (await request(`${base}bind`, { challenge: await login(), code: "test-code" })).status,
  ).toBe(200);
  expect(await (await request(`${base}usage`)).json()).not.toHaveProperty("label");
});

it("shares quota work across readers, caches CLI status and revalidates persisted snapshots", async () => {
  let runtime!: Parameters<typeof agyWorker>[0];
  const req = await fixture(undefined, false, (r) => {
    runtime = r;
    writeFileSync(join(r.home, "account"), "ok");
  });
  const file = join(runtime.home, "account");
  const calls = () => readFileSync(`${file}.calls`, "utf8").trim().split(" ");
  const base = "/admin/api/agy/one/";
  const task = "/v1/agy/usage?account=one";
  const [admin, api, refresh] = await Promise.all([
    req(`${base}usage`),
    req(task),
    req(`${base}refresh`, {}),
  ]);
  expect([admin.status, api.status, refresh.status]).toEqual([200, 200, 200]);
  const snapshot = (await admin.json()) as { capturedAt: number; windows: unknown[] };
  const { windows, capturedAt } = snapshot;
  expect(await api.json()).toEqual({ windows, capturedAt });
  expect(await refresh.json()).toEqual(snapshot);
  expect(await (await req(`${base}usage`)).json()).toEqual(snapshot);
  expect(await (await req(task)).json()).toEqual({ windows, capturedAt });
  expect(calls()).toEqual(["login", "usage"]);
  const restarted = () =>
    agyWorker(runtime).request("/", {
      method: "POST",
      body: JSON.stringify({ account: "one", action: "usage" }),
    });
  expect(await (await restarted()).json()).toEqual(snapshot);
  expect(calls()).toEqual(["login", "usage", "login"]);
  const now = vi.spyOn(Date, "now").mockReturnValue(capturedAt + 300000);
  writeFileSync(`${file}.offline`, "");
  expect(await (await req(`${base}usage`)).json()).toEqual({ ...snapshot, stale: true });
  expect((await req(task)).status).toBe(503);
  expect(calls().slice(3)).toEqual(["login", "usage"]);
  rmSync(`${file}.offline`);
  now.mockReturnValue(capturedAt + 301000);
  expect(await (await req(`${base}refresh`, {})).json()).toEqual({
    ...snapshot,
    capturedAt: capturedAt + 301000,
  });
  expect((await req(`${base}logout`, {})).status).toBe(200);
  expect(await (await req(`${base}usage`)).json()).toEqual({ signedIn: false });
  expect((await req(task)).status).toBe(401);
  writeFileSync(file, "ok");
  writeFileSync(`${file}.offline`, "");
  expect(await (await restarted()).json()).toMatchObject({ windows: [], quotaUnavailable: true });
});

it("keeps an empty slot cheap to read and invalidates it on binding", async () => {
  let file = "";
  const req = await fixture(undefined, false, (r) => {
    file = join(r.home, "account");
  });
  const base = "/admin/api/agy/one/";
  for (let i = 0; i < 2; i++)
    expect(await (await req(`${base}usage`)).json()).toEqual({ signedIn: false });
  expect(readFileSync(`${file}.calls`, "utf8")).toBe("login ");
  const { challenge } = (await (await req(`${base}login`, {})).json()) as { challenge: string };
  await req(`${base}bind`, { challenge, code: "test-code" });
  const snapshot = (await (await req(`${base}usage`)).json()) as object;
  expect(snapshot).toMatchObject({ signedIn: true, windows: [{ remaining: 81.25 }] });
  writeFileSync(`${file}.error`, "");
  expect(await (await req(`${base}refresh`, {})).json()).toEqual({ ...snapshot, stale: true });
  expect((await req("/v1/agy/usage?account=one")).status).toBe(503);
});

it("backs off failed identity lookups and never restores another identity's quota", async () => {
  let runtime!: Parameters<typeof agyWorker>[0];
  const req = await fixture(undefined, false, (r) => {
    runtime = r;
    writeFileSync(join(r.home, "account"), "ok");
  });
  const file = join(runtime.home, "account");
  writeFileSync(`${file}.error`, "");
  const base = "/admin/api/agy/one/";
  expect((await req(`${base}usage`)).status).toBe(503);
  expect((await req(`${base}usage`)).status).toBe(503);
  expect(readFileSync(`${file}.calls`, "utf8")).toBe("login ");
  rmSync(`${file}.error`);
  expect((await req(`${base}refresh`, {})).status).toBe(200);
  writeFileSync(`${file}.changed`, "");
  writeFileSync(`${file}.offline`, "");
  const response = await agyWorker(runtime).request("/", {
    method: "POST",
    body: JSON.stringify({ account: "one", action: "usage" }),
  });
  expect(await response.json()).toEqual({
    signedIn: true,
    email: "changed@example.org",
    windows: [],
    quotaUnavailable: true,
  });
});
