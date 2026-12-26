import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { createAgyServer, helmBackend, localBackend } from "./agy-mcp.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "agy-client-"));
  cleanups.push(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}
async function connect(backend: Parameters<typeof createAgyServer>[0]) {
  const server = createAgyServer(backend);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(() => client.close());
  return client;
}
it("uses strict local ACP in an empty working directory and exposes only quota fields", async () => {
  const home = temp(),
    cli = join(home, "agy"),
    work = join(home, "work");
  mkdirSync(work);
  writeFileSync(
    cli,
    `#!${process.execPath}
const fs=require('fs'),path=require('path'),[command,...args]=process.argv.slice(2);
if(command==='usage'){
 console.log(JSON.stringify({status:"SUCCESS",response:"SECRET",command:{name:"usage",data:{groups:[{name:"Gemini",buckets:[{id:"g",window:"5h",remaining_fraction:0.5}]}]}}}));
}else if(command==='models')console.log('gemini-4-neon-high\\tGemini Neon');
else if(command==='acp'){
 const settings=JSON.parse(fs.readFileSync(path.join(process.env.HOME,'.gemini','antigravity-cli','helm-agy','settings.json')));
 if(settings.toolPermission!=='strict'||settings.useG1Credits!==false||!settings.permissions.deny.includes("command(*)")||!args.includes('helm-agy')||!args.includes('--sandbox')||args.includes('--dangerously-skip-permissions')||!process.cwd().startsWith(fs.realpathSync(process.env.HOME)+'/work/')||fs.readdirSync('.').length)process.exit(1);
 function send(m){console.log(JSON.stringify({jsonrpc:'2.0',...m}))}
 let chosen='';
 require('readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(method==='initialize')send({id,result:{protocolVersion:1}});
 if(method==='session/new')send({id,result:{sessionId:'session'}});
 if(method==='session/set_model'){chosen=params.modelId;send({id,result:{}})}
 if(method==='session/prompt'){
 const text=params.prompt[0].text;
 send({method:'session/update',params:{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:chosen+':'+text}}}});
 send({id,result:{stopReason:'end_turn'}});
 }
 });
}`,
    { mode: 0o700 },
  );
  const client = await connect(localBackend({ cli, home, work }));
  expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
    "ask",
    "models",
    "usage",
  ]);
  const call = (name: string, args: Record<string, string> = {}) =>
    client.callTool({ name, arguments: args });
  expect(JSON.stringify(await call("models"))).toContain("gemini-4-neon-high");
  const usage = JSON.stringify(await call("usage"));
  expect(usage).toContain("50");
  expect(usage).not.toContain("SECRET");
  expect((await call("ask", { prompt: "/login" })).isError).toBe(true);
  expect((await call("ask", { prompt: "hi", cwd: "/" })).isError).toBe(true);
  expect((await call("ask", { prompt: "hello", model: "gemini-4-neon-high" })).content).toEqual([
    { type: "text", text: "gemini-4-neon-high:hello" },
  ]);
  expect(readdirSync(join(work, "sessions"))).toEqual([]);
  const file = join(home, ".gemini/antigravity-cli/helm-agy/settings.json");
  expect(JSON.parse(readFileSync(file, "utf8")).useG1Credits).toBe(false);
  writeFileSync(file, '{"toolPermission":"always-proceed"}');
  expect((await call("ask", { prompt: "hello" })).isError).toBe(true);
  expect(readFileSync(file, "utf8")).toContain("always-proceed");
});
it("pins the Helm origin and account, collects fragmented SSE and closes each task", async () => {
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url.startsWith("https://helm.example/v1/agy/")).toBe(true);
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer demo");
    if (url.endsWith("usage?account=primary"))
      return Response.json({
        email: "PRIVATE",
        windows: [{ id: "g", window: "5h", group: "Gemini", remaining: 37, reset: null }],
      });
    expect(JSON.parse(String(init.body)).account).toBe("primary");
    if (url.endsWith("sessions"))
      return Response.json({
        account: "primary",
        sessionId: "e45aa906-5a66-4770-a26e-f84a95849b58",
      });
    if (url.endsWith("/cancel")) return Response.json({ closed: true });
    const data = JSON.parse(String(init.body)).prompt;
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const piece of [
            "event: delta\r\ndat",
            'a: {"text":"你好"}\r\n\r\n',
            data === "ok" ? "event: done\ndata: {}\n\n" : "",
          ])
            controller.enqueue(new TextEncoder().encode(piece));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const options = {
    origin: "https://helm.example",
    account: "primary",
    key: () => "demo",
    fetcher,
  };
  expect(() => helmBackend({ ...options, origin: "http://remote.example" })).toThrow();
  const client = await connect(helmBackend(options));
  const quota = JSON.stringify(await client.callTool({ name: "usage", arguments: {} }));
  expect(quota).toContain("37");
  expect(quota).not.toContain("PRIVATE");
  const call = (prompt: string) => client.callTool({ name: "ask", arguments: { prompt } });
  expect((await call("ok")).content).toEqual([{ type: "text", text: "你好" }]);
  const bad = await call("interrupted");
  expect(bad.isError).toBe(true);
  expect(JSON.stringify(bad)).not.toContain("你好");
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith("cancel"))).toHaveLength(2);
});
