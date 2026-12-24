import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DreaminaError, dreaminaIdentity } from "@helm/core";
import { z } from "zod";
import { dreaminaCommands } from "./dreamina-commands.js";
import { ConnectionError, type DreaminaConnection } from "./dreamina-connection.js";

const text = z
  .string()
  .min(1)
  .max(32000)
  .refine((v) => !v.includes("\0"));
export const dreaminaCanvasRequest = z.strictObject({
  command: z.string().min(1).max(80),
  project_id: z.uuid().optional(),
  args: z
    .array(text.refine((v) => !v.startsWith("-")))
    .max(16)
    .default([]),
  options: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.unknown()).default({}),
  confirm: z.boolean().optional(),
  confirm_delete: z.boolean().optional(),
  credit_ceiling: z.int().nonnegative().optional(),
  input: z.unknown().optional(),
  upload: z
    .strictObject({
      extension: z.enum([
        "png",
        "jpg",
        "jpeg",
        "webp",
        "gif",
        "mp4",
        "mov",
        "webm",
        "mp3",
        "wav",
        "m4a",
        "aac",
        "flac",
        "glb",
        "fbx",
        "obj",
      ]),
      base64: z
        .base64()
        .min(4)
        .max(32 * 1024 * 1024),
    })
    .optional(),
});
const specSchema = z.object({
  command: z.string(),
  write: z.boolean(),
  project: z.boolean().optional(),
  request: z.boolean().optional(),
  update: z.boolean().optional(),
  submit: z.enum(["string", "string[]"]).optional(),
  argument: z.string().optional(),
  min: z.number().default(0),
  max: z.number().default(0),
  options: z.record(z.string(), z.string()),
  required: z.array(z.string()),
});
export const canvasCommands = z.array(specSchema).parse(dreaminaCommands);
const types: Record<string, z.ZodType> = {
  string: text,
  boolean: z.boolean(),
  integer: z.int(),
  number: z.number(),
  duration: z.string().regex(/^(?:0|[1-9]\d{0,5}(?:ms|s|m))$/),
  "string[]": z.array(text).min(1).max(100),
};
const invalid = (): never => {
  throw new ConnectionError("invalid_command", 400);
};
const hash = (...v: string[]) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function scopedId(scope: string, receipt: string, index: number) {
  const h = hash(scope, receipt, String(index));
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-4" +
    h.slice(13, 16) +
    "-a" +
    h.slice(17, 20) +
    "-" +
    h.slice(20, 32)
  );
}
function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([k]) =>
            !/(?:token|cookie|credential|password|secret|deviceCode|localStorage|^file$|^path$|^directory$|^authorization$)/i.test(
              k,
            ),
        )
        .map(([k, v]) => [k, sanitize(v)]),
    );
  return value;
}
function optionArgs(options: Record<string, unknown>, spec: z.infer<typeof specSchema>) {
  if (spec.required.some((k) => !Object.hasOwn(options, k))) invalid();
  const argv: string[] = [];
  for (const [k, v] of Object.entries(options)) {
    const type = spec.options[k];
    if (!Object.hasOwn(spec.options, k) || !type || !types[type]?.safeParse(v).success) invalid();
    if (typeof v === "boolean") {
      argv.push("--" + k + (v ? "" : "=false"));
      continue;
    }
    for (const item of Array.isArray(v) ? v : [v]) argv.push("--" + k, String(item));
  }
  if (Buffer.byteLength(argv.join(" ")) > 100000) invalid();
  return argv;
}
function approval(data: unknown, kind: "credit" | "delete") {
  const token = z.object({ [kind + "ConfirmationToken"]: z.string().min(1) }).safeParse(data);
  const value = token.success ? token.data[kind + "ConfirmationToken"] : undefined;
  if (!value) throw new DreaminaError("credit_approval_required", "rejected");
  return value;
}
const quote = z.object({
  quoteId: text,
  totalMaxCredits: z.int().nonnegative(),
  confirmationRequired: z.boolean().default(true),
  canStart: z.boolean().default(true),
});
const receiptSchema = z.object({
  command: text,
  ids: z.array(z.uuid()),
  expiresAt: z.int(),
  projectScope: z.string().optional(),
});
function commandScope(p: Parameters<typeof dreaminaIdentity>[0], keyId: string, project?: string) {
  if (!p.dreamina) throw new ConnectionError("provider_unavailable");
  return hash(
    dreaminaIdentity({ ...p, dreamina: { profile: p.dreamina.profile, project_id: project } }),
    keyId,
  );
}
function commandKey(scope: string, receipt: string) {
  return "dreamina.command." + hash(scope, receipt);
}
export async function canvasReceipt(
  connection: DreaminaConnection,
  keyId: string,
  receipt: string,
  projectId?: string,
) {
  if (
    !z.uuidv4().safeParse(receipt).success ||
    (projectId !== undefined && !z.uuid().safeParse(projectId).success)
  )
    return null;
  const p = await connection.provider();
  if (!p?.dreamina) return null;
  const fixed = p.dreamina.project_id;
  if (fixed && projectId && projectId !== fixed) return null;
  const project = fixed ?? projectId;
  const accountScope = commandScope(p, keyId);
  const projectScope = project ? commandScope(p, keyId, project) : undefined;
  for (const scope of projectScope ? [accountScope, projectScope] : [accountScope]) {
    const raw = await connection.store.get(commandKey(scope, receipt));
    if (!raw) continue;
    const data = receiptSchema.parse(JSON.parse(raw));
    if (Date.now() >= data.expiresAt) continue;
    if (projectScope && scope === accountScope && data.projectScope !== projectScope) return null;
    return {
      command: data.command,
      operation_id: scopedId(scope, receipt, 0),
      submit_ids: data.ids,
    };
  }
  return null;
}

// The director's motion.import command can open local files from nested JSON.
function checkInlineInput(obj: unknown, project: string | undefined, depth = 0): void {
  if (depth > 64) invalid();
  if (obj === null || typeof obj !== "object") return;
  for (const [key, value] of Object.entries(obj)) {
    if (/^(?:file|path|filePath|url|operationRef|outputPath|inputFile|localPath|force)$/i.test(key))
      invalid();
    if (/^(?:projectId|sourceProjectId|targetProjectId)$/i.test(key) && value !== project)
      invalid();
    checkInlineInput(value, project, depth + 1);
  }
}
export async function runCanvasCommand(
  connection: DreaminaConnection,
  raw: unknown,
  receipt: string | undefined,
  keyId: string,
  signal: AbortSignal,
  audit: (command: string, write: boolean) => void,
) {
  const parsed = dreaminaCanvasRequest.safeParse(raw);
  if (!parsed.success) return invalid();
  const body = parsed.data;
  const { command, args, options } = body;
  const spec = canvasCommands.find((s) => s.command === command);
  if (!spec || args.length < spec.min || args.length > spec.max) return invalid();
  const flags = optionArgs(options, spec);
  const dry = options["dry-run"] === true;
  const write = spec.write && !dry;
  const paid = !!spec.submit && (!Object.hasOwn(spec.options, "run") || options.run === true);
  const ceiling =
    command === "node run" || command === "workflow run"
      ? body.credit_ceiling
      : options["credit-ceiling"];
  const cfg = await connection.provider();
  if (!cfg?.dreamina) throw new ConnectionError("provider_unavailable");
  if (
    (paid && !dry && ceiling === undefined) ||
    (ceiling !== undefined &&
      (typeof ceiling !== "number" ||
        ceiling < 0 ||
        (cfg.dreamina.max_credits !== null && ceiling > cfg.dreamina.max_credits)))
  )
    invalid();
  if (
    (write &&
      (!body.confirm ||
        !receipt ||
        !z.uuidv4().safeParse(receipt).success ||
        receipt !== receipt.toLowerCase())) ||
    (command === "node delete" && !body.confirm_delete)
  )
    invalid();
  if (command === "resource upload" ? !body.upload : !!body.upload) invalid();
  if (command === "director export" && options.type !== "fbx") invalid();
  if (
    ["director apply", "director show", "director export"].includes(command) &&
    !options["node-id"]
  )
    invalid();
  const needsArray = command === "node edit table" || command === "director apply";
  const acceptsObject = [
    "workflow quote",
    "workflow template instantiate",
    "director push",
  ].includes(command);
  if (needsArray && (!Array.isArray(body.input) || !body.input.length)) invalid();
  if (
    body.input !== undefined &&
    !needsArray &&
    (!acceptsObject || !body.input || typeof body.input !== "object" || Array.isArray(body.input))
  )
    invalid();
  const fixed = cfg.dreamina.project_id;
  if (fixed && body.project_id && body.project_id !== fixed)
    throw new ConnectionError("wrong_project", 403);
  const project = fixed ?? body.project_id;
  const needsProject =
    spec.project ||
    [
      "workflow get",
      "workflow wait",
      "workflow cancel",
      "workflow run",
      "workflow template instantiate",
    ].includes(command);
  if (needsProject && !project) throw new ConnectionError("project_required", 400);
  if (!needsProject && body.project_id) return invalid();
  if (body.input !== undefined) checkInlineInput(body.input, project);
  const inputJson = body.input === undefined ? undefined : JSON.stringify(body.input);
  if (
    inputJson &&
    Buffer.byteLength(inputJson) > (command === "node edit table" ? 262144 : 1048576)
  )
    invalid();
  if (
    command === "director push" &&
    (!inputJson ||
      !z.object({ projectId: z.literal(project), nodeId: text }).safeParse(body.input).success)
  )
    invalid();
  const scope = commandScope(cfg, keyId);
  const projectScope = project ? commandScope(cfg, keyId, project) : undefined;
  const id = (i = 0) => scopedId(scope, receipt ?? "", i);
  // Old quotes already include the fixed project in scope. New receipts remain
  // unique across canvases, but a quote may only be spent on its own canvas.
  const quoteScope = projectScope ?? scope;
  const quoteKey = (qid: string) => "dreamina.quote." + hash(quoteScope, qid);
  const db = connection.store;
  let estimate: z.infer<typeof quote> | undefined;
  if (command === "workflow run") {
    const saved = await db.get(quoteKey(String(options["quote-id"])));
    if (!saved || ceiling === undefined) return invalid();
    const entry = quote.extend({ expiresAt: z.int() }).parse(JSON.parse(saved));
    if (entry.expiresAt <= Date.now() || entry.quoteId !== options["quote-id"]) return invalid();
    estimate = entry;
    if (!estimate.canStart || estimate.totalMaxCredits > Number(ceiling)) invalid();
  }
  audit(command, write);
  await connection.verify(cfg, signal);
  if (!fixed && project) {
    await connection.requireProject(project, signal);
    await connection.verify(cfg, signal);
  }
  if (
    command === "workflow cancel" ||
    command === "workflow get" ||
    command === "workflow wait" ||
    (command === "workflow quote" && options.source === "retry")
  ) {
    const run = command === "workflow quote" ? options["run-id"] : args[0];
    if (typeof run !== "string" || run.startsWith("-")) return invalid();
    const result = await connection.cli(["workflow", "get", run], signal);
    if (!z.object({ targetProjectId: z.literal(project) }).safeParse(result).success)
      throw new ConnectionError("wrong_project", 403);
    if (command === "workflow get") return { data: sanitize(result) };
  }
  const projectFlag = project ? ["--project-id", project] : [];
  if (spec.project) flags.push(...projectFlag);
  if (command === "workflow template instantiate" && project)
    flags.push("--target-project-id", project);
  if (command === "resource download") flags.push("--url-only");
  if (command === "update") flags.push("--check");
  if (command === "director export") flags.push("--to-canvas");
  const ids: string[] = [];
  if (write) {
    if (spec.update) flags.push("--update-id", id());
    if (spec.request) flags.push("--request-id", id());
    if (command === "resource upload") flags.push("--resource-id", id());
    if (command === "canvas create") flags.push("--project-id", id());
    if (paid) {
      const items = options[command === "node translate video" ? "target-language" : "node-id"];
      const count = spec.submit === "string[]" && Array.isArray(items) ? items.length : 1;
      for (let i = 0; i < count; i++) {
        ids.push(id(i + 1));
        flags.push("--submit-id", id(i + 1));
      }
    }
  }
  let dir: string | undefined;
  const cli = (argv: string[], stdin?: string) =>
    connection.cli(argv, signal, options.wait || command.endsWith(" wait") ? 610000 : 90000, stdin);
  try {
    if (body.upload || needsArray || command === "director pull" || command === "director push") {
      dir = await mkdtemp(join(tmpdir(), "helm-canvas-"));
      const file = join(dir, body.upload ? "asset." + body.upload.extension : "input.json");
      if (body.upload)
        await writeFile(file, Buffer.from(body.upload.base64, "base64"), { mode: 0o600 });
      else if (inputJson) await writeFile(file, inputJson, { mode: 0o600 });
      if (command === "node edit table") flags.push("--ops", "@" + file);
      else flags.push(command === "director apply" ? "--input" : "--file", file);
    }
    const stdin = command.startsWith("workflow ") ? inputJson : undefined;
    if (stdin) flags.push(command === "workflow quote" ? "--combos-file" : "--variables-file", "-");
    if (write) {
      // Persist a nonsecret reservation before any write. Never resubmit an
      // uncertain request or store its prompt, approval token or result.
      const expiresAt = Date.now() + 7 * 86400000;
      // Before account-only bindings, the ledger was keyed by the fixed canvas.
      // Reject historical duplicates, then atomically claim the account-wide key.
      if (!receipt) return invalid();
      if (projectScope && (await db.get(commandKey(projectScope, receipt))))
        throw new ConnectionError("idempotency_conflict", 409);
      const record = commandKey(scope, receipt);
      if (!db.compareAndSet) throw new ConnectionError("registry_unavailable");
      if (
        !(await db.compareAndSet(
          record,
          null,
          JSON.stringify({ command, ids, expiresAt, projectScope }),
          expiresAt,
        ))
      )
        throw new ConnectionError("idempotency_conflict", 409);
    }
    if (command === "node run" || command === "node delete") {
      const nodes = z
        .array(text)
        .parse(options["node-id"])
        .flatMap((n) => ["--node-id", n]);
      if (command === "node run") {
        const result = await cli([
          "node",
          "confirm",
          ...projectFlag,
          ...nodes,
          "--credit-ceiling",
          String(ceiling),
        ]);
        flags.push("--credit-token", approval(result, "credit"));
      } else {
        const result = await cli([
          "node",
          "delete",
          "confirm",
          ...projectFlag,
          ...nodes,
          "--update-id",
          id(),
        ]);
        flags.push("--delete-token", approval(result, "delete"));
      }
    }
    if (estimate?.confirmationRequired) {
      const result = await cli([
        "workflow",
        "confirm",
        "--request-id",
        id(),
        "--quote-id",
        estimate.quoteId,
        "--max-credits",
        String(ceiling),
      ]);
      flags.push("--credit-confirmation-token", approval(result, "credit"));
    }
    const data = await cli([...command.split(" "), ...args, ...flags], stdin);
    if (command === "workflow quote") {
      const value = quote.parse(data);
      if (!db.compareAndSet) throw new ConnectionError("registry_unavailable");
      const expiresAt = Date.now() + 3600000;
      if (
        !(await db.compareAndSet(
          quoteKey(value.quoteId),
          null,
          JSON.stringify({ ...value, expiresAt }),
          expiresAt,
        ))
      )
        throw new ConnectionError("quote_conflict", 409);
    }
    if (command === "resource download") {
      const link = z
        .object({
          downloadUrl: z.url({ protocol: /^https$/ }).refine((v) => {
            const u = new URL(v);
            return !u.username && !u.password;
          }),
        })
        .parse(data);
      return { data: link };
    }
    if (command === "director pull" && dir) {
      const copy = JSON.parse(await readFile(join(dir, "input.json"), "utf8"));
      return { data: sanitize(copy) };
    }
    return { data: sanitize(data), ...(write ? { operation_id: id(), submit_ids: ids } : {}) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
