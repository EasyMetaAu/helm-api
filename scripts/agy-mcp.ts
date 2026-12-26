import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { EventSourceParserStream } from "eventsource-parser/stream";
import { z } from "zod";
import { environment, startAcp } from "../apps/gateway/src/agy/acp.js";
import {
  modelId,
  parseModels,
  parseUsage,
  prompt,
  quota,
  slot,
} from "../apps/gateway/src/agy/contract.js";

const task = z.strictObject({ prompt: prompt.shape.prompt, model: modelId.optional() });
type Task = z.infer<typeof task>;
type Backend = {
  ask: (input: Task, signal: AbortSignal) => Promise<string>;
  models: (signal: AbortSignal) => Promise<{ id: string; name: string }[]>;
  usage: (signal: AbortSignal) => Promise<ReturnType<typeof parseUsage>>;
};

export function localBackend({
  cli,
  home,
  work,
}: {
  cli: string;
  home: string;
  work: string;
}): Backend {
  if (!isAbsolute(cli) || !isAbsolute(work) || !isAbsolute(home))
    throw Error("absolute_paths_required");
  const settingsDir = join(home, ".gemini", "antigravity-cli", "helm-agy");
  const file = join(settingsDir, "settings.json");
  const settings = {
    toolPermission: "strict",
    useG1Credits: false,
    permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "mcp(*)", "read_url(*)"] },
  };
  mkdirSync(work, { recursive: true, mode: 0o700 });
  mkdirSync(settingsDir, { recursive: true, mode: 0o700 });
  if (!existsSync(file)) writeFileSync(file, JSON.stringify(settings), { flag: "wx", mode: 0o600 });
  async function read(args: string[], signal: AbortSignal) {
    const { stdout } = await promisify(execFile)(cli, args, {
      cwd: work,
      env: environment(home),
      timeout: 25000,
      signal,
      maxBuffer: 512 * 1024,
    });
    return stdout;
  }
  return {
    models: async (signal) => parseModels(await read(["models"], signal)),
    usage: async (signal) => parseUsage(JSON.parse(await read(["usage", "--json"], signal))),
    async ask({ prompt, model }, signal) {
      signal.throwIfAborted();
      if (!isDeepStrictEqual(JSON.parse(readFileSync(file, "utf8")), settings))
        throw Error("unexpected_settings");
      const session = startAcp({ home, cli, account: "local" }, "local", () => {}, work);
      const cancel = () => void session.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await session.initialize(model);
        let result = "";
        await session.prompt(prompt, (chunk) => {
          result += chunk;
        });
        return result;
      } finally {
        signal.removeEventListener("abort", cancel);
        await session.cancel();
      }
    },
  };
}

async function collect(response: Response) {
  if (!response.body || response.headers.get("content-type")?.split(";")[0] !== "text/event-stream")
    throw Error("expected_sse");
  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new EventSourceParserStream({ onError: "terminate", maxBufferSize: 4 * 1024 * 1024 }),
    );
  let text = "";
  for await (const frame of events) {
    if (frame.event === "done" && text) return text;
    if (frame.event !== "delta") throw Error("incomplete");
    text += z.object({ text: z.string() }).parse(JSON.parse(frame.data)).text;
    if (text.length > 2 * 1024 * 1024) throw Error("too_large");
  }
  throw Error("incomplete");
}

export function helmBackend(options: {
  origin: string;
  account: string;
  key: () => string;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
}): Backend {
  const { key, fetcher = fetch } = options;
  const account = slot.parse(options.account);
  const url = new URL(options.origin);
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw Error("https_required");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/")
    throw Error("invalid_origin");
  const prefix = `${url.origin}/v1/agy/`;
  async function request(path: string, signal: AbortSignal, body?: object) {
    const token = z.string().trim().regex(/^\S+$/).parse(key());
    const response = await fetcher(prefix + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      redirect: "error",
      body: body ? JSON.stringify({ ...body, account }) : undefined,
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("helm_request_failed");
    }
    return response;
  }
  return {
    async usage(signal) {
      const result = await (await request(`usage?account=${account}`, signal)).json();
      return quota.parse(result).windows;
    },
    async models(signal) {
      const result = await (await request(`models?account=${account}`, signal)).json();
      return z
        .object({ models: z.array(z.object({ id: modelId, name: z.string() })) })
        .parse(result).models;
    },
    async ask({ prompt, model }, signal) {
      const created = await (await request("sessions", signal, { model })).json();
      const { sessionId } = z
        .object({ account: z.literal(account), sessionId: z.uuid() })
        .parse(created);
      const path = `sessions/${sessionId}`;
      try {
        return await collect(await request(`${path}/prompt`, signal, { prompt }));
      } finally {
        // Clean up even after the caller disconnects. Never replay a submitted prompt.
        try {
          const closed = await request(`${path}/cancel`, AbortSignal.timeout(5000), {});
          await closed.body?.cancel();
        } catch {
          console.error(
            "Agy session cleanup could not be confirmed. The session may remain busy until timeout.",
          );
        }
      }
    },
  };
}

export function createAgyServer(backend: Backend) {
  const server = new McpServer({ name: "agy", version: "1.0.0" });
  let busy = false;
  function result(text: string, isError = false) {
    return { content: [{ type: "text" as const, text }], isError };
  }
  server.registerTool(
    "ask",
    {
      description:
        "Delegate one self-contained text task to the Antigravity agent only when explicitly requested. Sends the provided text to Google. Do not send secrets, private files, or conversation history. Each task starts a fresh session.",
      inputSchema: task,
    },
    async (input, { signal }) => {
      if (busy) return result("Agy is busy. Wait for the active task.", true);
      busy = true;
      try {
        return result(
          await backend.ask(input, AbortSignal.any([signal, AbortSignal.timeout(300000)])),
        );
      } catch {
        return result(
          "Agy did not return a complete answer. Check sign-in, model and quota. Do not retry automatically.",
          true,
        );
      } finally {
        busy = false;
      }
    },
  );
  server.registerTool(
    "models",
    {
      description: "List available Agy model IDs and names.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    async (_args, { signal }) => {
      try {
        return result(JSON.stringify(await backend.models(signal)));
      } catch {
        return result("Unable to read Agy models. Check the account connection.", true);
      }
    },
  );
  server.registerTool(
    "usage",
    {
      description:
        "Show remaining Antigravity quota percentages and reset times by model group. Helm readings may be cached for five minutes. No account identifiers.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    async (_args, { signal }) => {
      try {
        return result(JSON.stringify(await backend.usage(signal)));
      } catch {
        return result("Unable to read Agy quota. Check the configured account and login.", true);
      }
    },
  );
  return server;
}
