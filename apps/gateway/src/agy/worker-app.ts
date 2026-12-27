import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { environment, type Runtime, startAcp } from "./acp.js";
import { accountLabel, command, parseModels, parseUsage } from "./contract.js";

function beginLogin(runtime: Runtime) {
  const child = spawn(runtime.cli, ["login", "--no-browser"], {
    env: environment(runtime.home),
    cwd: runtime.home,
    timeout: 300000,
  });
  const challenge = randomUUID();
  const done = new Promise<boolean>((resolve) => {
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.on("error", () => child.kill());
  });
  const url = new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("login_timeout"));
    }, 15000);
    done.then(() => {
      clearTimeout(timer);
      reject(Error("login_closed"));
    });
    const read = (buf: Buffer) => {
      output += buf.toString();
      if (output.length > 32768) {
        child.kill();
        return;
      }
      const match = output.match(/https:\/\/accounts\.google\.com\/[^\s]+(?=\s)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
  });
  return {
    url,
    challenge,
    done,
    stop: () => child.kill(),
    async finish(code: string) {
      const timer = setTimeout(() => child.kill(), 30000);
      child.stdin.end(`${code}\n`);
      try {
        return await done;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function agyWorker(runtime: Runtime) {
  const { home, cli } = runtime;
  const dir = join(home, ".gemini", "antigravity-cli");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Keep the display name on the same private volume as the CLI identity.
  const labelPath = join(home, ".helm-account-label");
  function readLabel() {
    if (!existsSync(labelPath)) return undefined;
    return accountLabel.safeParse(readFileSync(labelPath, "utf8")).data;
  }
  // Each worker owns a dedicated CLI home. Never inherit host plugins or tool permissions.
  function configure() {
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({
        useG1Credits: false,
        toolPermission: "strict",
        permissions: { deny: ["read_file(*)", "write_file(*)", "command(*)", "mcp(*)"] },
      }),
      { mode: 0o600 },
    );
  }
  configure();
  async function run(args: string[]) {
    const { stdout } = await promisify(execFile)(cli, args, {
      env: environment(home),
      cwd: home,
      timeout: 20000,
      maxBuffer: 512 * 1024,
    });
    return stdout;
  }
  async function identity() {
    try {
      const result = await run(["login", "--status"]);
      const match = /Signed in as (\S+) \(Google OAuth\)/.exec(result);
      if (!match) throw Error("unsupported_login");
      return match[1];
    } catch (e) {
      if (typeof e === "object" && e && "stderr" in e && /not signed in/i.test(String(e.stderr)))
        return null;
      throw e;
    }
  }
  let login: ReturnType<typeof beginLogin> | undefined;
  let active: ReturnType<typeof startAcp> | undefined;
  let cache:
    | { email: string; windows: ReturnType<typeof parseUsage>; capturedAt: number }
    | undefined;
  let locked = false;
  const app = new Hono();
  app.onError((_err, c) => c.json({ error: { code: "agy_unavailable" } }, 503));
  app.post("/", async (c) => {
    const parsed = command.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || parsed.data.account !== runtime.account)
      return c.json({ error: { code: "invalid_request" } }, 400);
    const body = parsed.data;
    const busy = () => c.json({ error: { code: "account_busy" } }, 409);
    if (body.action === "prompt" || body.action === "cancel") {
      const session = active;
      if (!session || session.id !== body.sessionId || session.owner !== body.owner)
        return c.json({ error: { code: "session_not_found" } }, 404);
      if (body.action === "cancel") {
        await session.cancel();
        return c.json({ closed: true });
      }
      if (session.busy) return busy();
      return streamSSE(c, async (stream) => {
        stream.onAbort(() => session.cancel());
        try {
          await session.prompt(body.prompt, (text) => {
            void stream.writeSSE({ event: "delta", data: JSON.stringify({ text }) });
          });
          await stream.writeSSE({ event: "done", data: "{}" });
        } catch {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({ code: "outcome_unknown" }),
          });
        }
      });
    }
    if (locked) return busy();
    locked = true;
    try {
      if (body.action === "bind") {
        if (!login || body.challenge !== login.challenge)
          return c.json({ error: { code: "login_expired" } }, 409);
        const flow = login;
        login = undefined;
        try {
          // Never replace a previous label after a new sign-in has already succeeded.
          rmSync(labelPath, { force: true });
          if (body.label) writeFileSync(labelPath, body.label, { mode: 0o600, flag: "wx" });
        } catch (e) {
          flow.stop();
          await flow.done;
          throw e;
        }
        if (!(await flow.finish(body.code)) || !(await identity())) {
          rmSync(labelPath, { force: true });
          return c.json({ error: { code: "login_failed" } }, 401);
        }
        cache = undefined;
        return c.json({ signedIn: true });
      }
      if (body.action === "logout") {
        if (active) return busy();
        if (login) {
          login.stop();
          await login.done;
          login = undefined;
        }
        if (await identity()) await run(["logout"]);
        if (await identity()) throw Error("logout_failed");
        rmSync(labelPath, { force: true });
        cache = undefined;
        return c.json({ signedIn: false });
      }
      const email = await identity();
      if (body.action === "login") {
        if (active || email) return busy();
        if (login) {
          login.stop();
          await login.done;
        }
        const flow = beginLogin(runtime);
        login = flow;
        flow.done.then(() => {
          if (login === flow) login = undefined;
        });
        return c.json({ url: await flow.url, challenge: flow.challenge });
      }
      if (!email) {
        cache = undefined;
        return body.action === "usage" || body.action === "refresh"
          ? c.json({ signedIn: false })
          : c.json({ error: { code: "login_required" } }, 401);
      }
      if (body.action === "usage" || body.action === "refresh" || body.action === "quota") {
        if (
          body.action === "refresh" ||
          cache?.email !== email ||
          Date.now() - cache.capturedAt >= 300000
        ) {
          try {
            const windows = parseUsage(JSON.parse(await run(["usage", "--json"])));
            cache = { windows, email, capturedAt: Date.now() };
          } catch {
            // An unavailable quota must not hide the signed-in identity or block sign-out.
            cache = undefined;
            if (body.action === "quota")
              return c.json({ error: { code: "quota_unavailable" } }, 503);
            return c.json({
              signedIn: true,
              email,
              label: readLabel(),
              quotaUnavailable: true,
              windows: [],
            });
          }
        }
        if (body.action === "quota")
          return c.json({ windows: cache.windows, capturedAt: cache.capturedAt });
        return c.json({ signedIn: true, label: readLabel(), ...cache });
      }
      if (body.action === "models") {
        const models = parseModels(await run(["models"]));
        return c.json({ models });
      }
      if (body.action !== "sessions" || active) return busy();
      configure();
      const session = startAcp(runtime, body.owner, () => {
        if (active === session) active = undefined;
      });
      active = session;
      const abort = () => session.close();
      c.req.raw.signal.addEventListener("abort", abort, { once: true });
      try {
        await session.initialize(body.model);
        return c.json({ sessionId: session.id, account: body.account });
      } catch (e) {
        session.close();
        throw e;
      } finally {
        c.req.raw.signal.removeEventListener("abort", abort);
      }
    } finally {
      locked = false;
    }
  });
  return app;
}
