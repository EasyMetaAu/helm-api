import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

const frame = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
const message = z.object({
  sessionId: z.string(),
  update: z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    content: z.object({ type: z.literal("text"), text: z.string() }),
  }),
});
export type Runtime = { cli: string; home: string; account: string };
export function environment(home: string) {
  return { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", NO_COLOR: "1" };
}

// One live process per session. The public handle never exposes the CLI's conversation ID.
export function startAcp(runtime: Runtime, owner: string, onClose: () => void, localWork?: string) {
  const id = randomUUID(),
    cwd = join(localWork ?? runtime.home, "sessions", id);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const child = spawn(
    runtime.cli,
    [
      "acp",
      "--stdio",
      ...(localWork ? ["--cli_dir_name", "helm-agy"] : []),
      "--sandbox",
      "--disable-telemetry",
      "--include-default-customizations=false",
    ],
    { cwd, env: environment(runtime.home), stdio: ["pipe", "pipe", "ignore"] },
  );
  let sequence = 0,
    sessionId = "",
    closed = false;
  let pending:
    | { id: number; resolve: (v: unknown) => void; reject: (e: Error) => void }
    | undefined;
  let emit: ((text: string) => void) | undefined;
  let timer = setTimeout(close, 30000);
  function send(body: object) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...body })}\n`);
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending?.reject(Error("acp_closed"));
    pending = undefined;
    if (child.exitCode === null) {
      child.kill();
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 1500).unref();
    }
  }
  function request(method: string, params: object, timeout = 30000) {
    if (closed || pending) throw Error("acp_unavailable");
    clearTimeout(timer);
    timer = setTimeout(close, timeout);
    return new Promise<unknown>((resolve, reject) => {
      pending = { id: ++sequence, resolve, reject };
      send({ id: sequence, method, params });
    });
  }
  child.once("error", close);
  child.stdin.on("error", close);
  const exited = new Promise<void>((resolve) =>
    child.once("close", () => {
      close();
      onClose();
      resolve();
      rmSync(cwd, { recursive: true, force: true });
    }),
  );
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (closed) return;
    try {
      const rpc = frame.parse(JSON.parse(line));
      if (rpc.method) {
        if (rpc.id !== undefined) {
          // No host file or terminal capabilities, no automatic permission grants.
          send(
            rpc.method === "session/request_permission"
              ? { id: rpc.id, result: { outcome: { outcome: "cancelled" } } }
              : { id: rpc.id, error: { code: -32601, message: "Unsupported" } },
          );
        } else if (rpc.method === "session/update" && emit) {
          const parsed = message.safeParse(rpc.params);
          if (parsed.success && parsed.data.sessionId === sessionId)
            emit(parsed.data.update.content.text);
        }
        return;
      }
      if (!pending || rpc.id !== pending.id) return;
      const call = pending;
      pending = undefined;
      if (rpc.error !== undefined || rpc.result === undefined) call.reject(Error("acp_failed"));
      else call.resolve(rpc.result);
    } catch {
      close();
    }
  });
  function idle() {
    clearTimeout(timer);
    timer = setTimeout(close, 300000);
    timer.unref();
  }
  return {
    id,
    owner,
    close,
    get busy() {
      return closed || !!pending || !sessionId;
    },
    async initialize(model?: string) {
      const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      z.object({ protocolVersion: z.literal(1) }).parse(init);
      const session = await request("session/new", { cwd, mcpServers: [] });
      sessionId = z.object({ sessionId: z.string().min(1) }).parse(session).sessionId;
      if (model) await request("session/set_model", { sessionId, modelId: model });
      idle();
    },
    async prompt(text: string, delta: (s: string) => void) {
      let size = 0;
      emit = (chunk) => {
        size += Buffer.byteLength(chunk);
        if (size > 2 * 1024 * 1024) close();
        else delta(chunk);
      };
      try {
        const result = await request(
          "session/prompt",
          { sessionId, prompt: [{ type: "text", text }] },
          300000,
        );
        z.object({ stopReason: z.literal("end_turn") }).parse(result);
        if (!size) throw Error("empty_answer");
        idle();
      } catch (error) {
        close();
        throw error;
      } finally {
        emit = undefined;
      }
    },
    cancel() {
      if (sessionId && pending) send({ method: "session/cancel", params: { sessionId } });
      close();
      return exited;
    },
  };
}
