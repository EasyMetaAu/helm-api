import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderConfig } from "@helm/shared";
import sharp from "sharp";
import { z } from "zod";
import type { ProviderCallOptions, ProviderClient } from "./openai.js";

const common = {
  model: z.string().min(1),
  // The canvas prompt language also supports references. Text-only calls cannot
  // import other projects' resources or reference existing nodes by interpolation.
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(8000)
    .refine((s) => !s.includes("{{") && !s.includes("\0")),
  credit_ceiling: z.int().nonnegative(),
  aspect_ratio: z.enum(["1:1", "16:9", "9:16", "3:4", "4:3", "2:3", "3:2", "21:9"]).optional(),
};
export const dreaminaImageRequest = z.strictObject({
  ...common,
  n: z.literal(1).optional(),
  size: z.enum(["1K", "2K", "4K"]).optional(),
  response_format: z.literal("url").optional(),
});
export const dreaminaVideoRequest = z.strictObject({
  ...common,
  first_frame_png_base64: z
    .base64()
    .max(8 * 1024 * 1024)
    .startsWith("iVBORw0KGgo")
    .optional(),
  duration: z.int().positive().max(60).optional(),
  resolution: z.enum(["480P", "720P", "1080P"]).optional(),
});
const space = z.object({
  userId: z.string(),
  kind: z.string().toLowerCase(),
  team: z.unknown().optional(),
});
const submitted = z.object({
  submission: z.object({ submitId: z.uuid(), state: z.string().toLowerCase() }),
});
const resourceId = z.union([z.uuid(), z.string().regex(/^resource_\d+(-\d+)?$/)]);
const operation = z.object({
  operationRef: z.uuid(),
  state: z.string().toLowerCase(),
  resources: z.array(
    z.object({
      resourceId,
      state: z.string().toLowerCase(),
      sourceProjectId: z.string().optional(),
    }),
  ),
});
const download = z.object({
  resourceId,
  downloadUrl: z.url({ protocol: /^https$/ }).refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password;
  }),
});
const envelope = z.object({
  schemaVersion: z.literal("2"),
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.number() }).optional(),
});

export class DreaminaError extends Error {
  constructor(
    readonly code:
      | "credit_approval_required"
      | "provider_unavailable"
      | "outcome_unknown"
      | "generation_failed"
      | "invalid_task_result"
      | "invalid_request"
      | "budget_exceeded"
      | "idempotency_conflict",
    readonly outcome: "unknown" | "not_sent" | "rejected" = "unknown",
  ) {
    super(code.replaceAll("_", " "));
  }
  get status() {
    if (this.code === "credit_approval_required") return 422;
    if (this.code === "budget_exceeded") return 429;
    if (this.code === "idempotency_conflict") return 409;
    if (this.code === "invalid_request") return 400;
    return this.code === "generation_failed" || this.code === "invalid_task_result" ? 502 : 503;
  }
}

export function validateDreaminaRequest(
  kind: "image" | "video",
  body: unknown,
  maxCredits: number,
) {
  const parsed = (kind === "image" ? dreaminaImageRequest : dreaminaVideoRequest).safeParse(body);
  if (!parsed.success || parsed.data.credit_ceiling > maxCredits)
    throw new DreaminaError("invalid_request", "not_sent");
  return parsed.data;
}

// Decode before reserving a paid operation. A PNG signature or metadata alone
// cannot distinguish a full frame from an interrupted upload.
export async function validateDreaminaVideo(body: Record<string, unknown>, maxCredits: number) {
  const input = validateDreaminaRequest("video", body, maxCredits);
  if ("first_frame_png_base64" in input && input.first_frame_png_base64) {
    const png = Buffer.from(input.first_frame_png_base64, "base64");
    if (!png.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex")))
      throw new DreaminaError("invalid_request", "not_sent");
    await sharp(png, { failOn: "warning", limitInputPixels: 16_000_000 })
      .resize(1, 1)
      .raw()
      .toBuffer();
  }
  return input;
}

export function dreaminaIdentity(
  p: Pick<ProviderConfig, "name" | "media_account_id"> & {
    dreamina?: { profile: string; project_id?: string };
  },
) {
  if (!p.dreamina || !p.media_account_id) throw new Error("missing Dreamina account configuration");
  return createHash("sha256")
    .update(JSON.stringify([p.name, p.media_account_id, p.dreamina.profile, p.dreamina.project_id]))
    .digest("hex");
}
export interface DreaminaBinding {
  identity: string;
  maxCredits: number;
  resumeImage(id: string, opts: ProviderCallOptions): Promise<Record<string, unknown>>;
}

// Keep prompts, raw diagnostics and credentials out of thrown errors. execFile
// includes the full argv in its native error message, so never attach it as cause.
function invoke(
  args: string[],
  signal: AbortSignal | undefined,
  timeout: number,
  stdin?: string,
): Promise<unknown> {
  const {
    PATH,
    HOME,
    LANG,
    XDG_CONFIG_HOME,
    XDG_DATA_HOME,
    XDG_STATE_HOME,
    XDG_CACHE_HOME,
    DREAMINA_CANVAS_STATE_DIR,
  } = process.env;
  return new Promise((resolve, reject) => {
    const child = execFile(
      "dreamina-canvas",
      args,
      {
        env: {
          PATH,
          HOME,
          LANG,
          XDG_CONFIG_HOME,
          XDG_DATA_HOME,
          XDG_STATE_HOME,
          XDG_CACHE_HOME,
          DREAMINA_CANVAS_STATE_DIR,
        },
        encoding: "utf8",
        signal,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 2 * 1024 * 1024,
        shell: false,
      },
      (err, stdout, stderr) => {
        try {
          const body = envelope.parse(JSON.parse(err ? stderr || stdout : stdout));
          if (!err && body.ok) return resolve(body.data);
          if (err?.code === 10 && !body.ok && body.error?.code === 40018)
            return reject(new DreaminaError("credit_approval_required", "rejected"));
        } catch {
          // Truncation, timeout or an unfamiliar envelope cannot establish rejection.
        }
        reject(new DreaminaError("outcome_unknown"));
      },
    );
    // Early CLI validation may close stdin before a JSON upload is consumed.
    child.stdin?.on("error", () => reject(new DreaminaError("outcome_unknown")));
    child.stdin?.end(stdin);
  });
}

/** Shared subprocess transport. Callers construct argv from validated operations only. */
export function dreaminaCli(profile: string) {
  return (args: string[], signal?: AbortSignal, timeout = 30000, stdin?: string) =>
    invoke(
      [...args, "--format", "json", "--non-interactive", "--profile", profile, "--region", "cn"],
      signal,
      timeout,
      stdin,
    );
}

export function createDreaminaClient(
  p: ProviderConfig,
  prepareCanvas?: (signal?: AbortSignal) => Promise<void>,
): ProviderClient {
  if (!p.dreamina || !p.media_account_id || p.type !== "dreamina")
    throw new Error("missing Dreamina configuration");
  const cfg = p.dreamina;
  const cli = dreaminaCli(cfg.profile);
  const project = ["--project-id", cfg.project_id];
  const run = (args: string[], opts: ProviderCallOptions, timeout = 30000) =>
    cli(args, opts.signal, timeout);
  async function checkAccount(opts: ProviderCallOptions) {
    try {
      const current = space.parse(await run(["space", "current"], opts));
      if (
        current.userId === p.media_account_id &&
        current.kind === "personal" &&
        current.team == null
      )
        return;
    } catch {
      // An unreadable login cannot authorize a write or release an artifact.
    }
    throw new DreaminaError("provider_unavailable", "not_sent");
  }
  async function uploadFrame(base64: string, opts: ProviderCallOptions) {
    const rid = randomUUID();
    const folder = await mkdtemp(join(tmpdir(), "helm-dreamina-"));
    try {
      const file = join(folder, "frame.png");
      await writeFile(file, Buffer.from(base64, "base64"), { mode: 0o600 });
      const uploaded = await run(
        ["resource", "upload", ...project, "--file", file, "--resource-id", rid],
        opts,
        90000,
      );
      z.object({
        resourceId: z.literal(rid),
        mediaType: z.string().toLowerCase().pipe(z.literal("image")),
        sourceProjectId: z.literal(cfg.project_id).optional(),
      }).parse(uploaded);
      return rid;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
  async function submit(
    kind: "image" | "video",
    body: Record<string, unknown>,
    opts: ProviderCallOptions,
  ) {
    const input = validateDreaminaRequest(kind, body, cfg.max_credits);
    const id = opts.providerRequestId;
    if (
      !id ||
      !z.uuid().safeParse(id).success ||
      !p.models.some((m) => m.provider_model === input.model)
    )
      throw new DreaminaError("invalid_request", "not_sent");
    await checkAccount(opts);
    let frame: string | undefined;
    try {
      if (prepareCanvas) {
        await prepareCanvas(opts.signal);
        await checkAccount(opts);
      }
      if ("first_frame_png_base64" in input && input.first_frame_png_base64) {
        frame = await uploadFrame(input.first_frame_png_base64, opts);
        await checkAccount(opts);
      }
    } catch {
      // No generation command has been sent, even if a canvas or upload now exists.
      throw new DreaminaError("provider_unavailable", "not_sent");
    }
    const args = [
      "node",
      "create",
      kind,
      ...project,
      "--mode",
      kind === "image" ? "t2i" : frame ? "first_last_frame" : "t2v",
      ...(frame ? ["--ref", `res:${frame}`] : []),
      "--model",
      input.model,
      "--count",
      "1",
      "--prompt",
      input.prompt,
      "--run",
      "--submit-id",
      id,
      "--credit-ceiling",
      String(input.credit_ceiling),
    ];
    if (input.aspect_ratio) args.push("--ratio", input.aspect_ratio);
    if ("size" in input && input.size) args.push("--resolution", input.size);
    if ("resolution" in input && input.resolution)
      args.push("--resolution", input.resolution.toLowerCase());
    if ("duration" in input && input.duration) args.push("--duration", String(input.duration));
    const result = submitted.safeParse(await run(args, opts, 90000));
    if (
      !result.success ||
      result.data.submission.submitId !== id ||
      result.data.submission.state !== "accepted"
    )
      throw new DreaminaError("outcome_unknown");
    return id;
  }
  async function readResult(id: string, opts: ProviderCallOptions, wait: boolean) {
    if (!z.uuid().safeParse(id).success) throw new DreaminaError("invalid_task_result");
    await checkAccount(opts);
    const ms = opts.imageRequestTimeoutMs ?? 600000;
    const data = operation.safeParse(
      await run(
        [
          "operation",
          wait ? "wait" : "status",
          id,
          ...project,
          ...(wait ? ["--timeout", `${ms}ms`] : []),
        ],
        opts,
        wait ? ms + 5000 : 30000,
      ),
    );
    if (!data.success || data.data.operationRef !== id)
      throw new DreaminaError("invalid_task_result");
    const { state, resources } = data.data;
    if (
      ["failed", "cancelled", "canceled"].includes(state) ||
      resources.some((r) => ["failed", "cancelled", "canceled"].includes(r.state))
    )
      return { status: "failed" } as const;
    if (["pending", "running", "queued", "processing"].includes(state))
      return { status: "in_progress" } as const;
    const [res] = resources;
    if (
      !["succeeded", "success"].includes(state) ||
      resources.length !== 1 ||
      !res ||
      !["succeeded", "success"].includes(res.state) ||
      (res.sourceProjectId && res.sourceProjectId !== cfg.project_id)
    )
      throw new DreaminaError("invalid_task_result");
    const link = download.safeParse(
      await run(["resource", "download", res.resourceId, ...project, "--url-only"], opts),
    );
    if (!link.success || link.data.resourceId !== res.resourceId)
      throw new DreaminaError("invalid_task_result");
    return { status: "done", url: link.data.downloadUrl } as const;
  }
  async function resumeImage(id: string, opts: ProviderCallOptions) {
    const result = await readResult(id, opts, true);
    if (result.status !== "done")
      throw new DreaminaError(result.status === "failed" ? "generation_failed" : "outcome_unknown");
    return { created: Math.floor(Date.now() / 1000), data: [{ url: result.url }] };
  }
  const noChat = (): never => {
    throw new Error("Dreamina requires a dedicated media endpoint");
  };
  return {
    mediaOnly: true,
    chatCompletion: noChat,
    chatCompletionStream: noChat,
    dreamina: { identity: dreaminaIdentity(p), maxCredits: cfg.max_credits, resumeImage },
    async imageGeneration(body, opts = {}) {
      return resumeImage(await submit("image", body, opts), opts);
    },
    async videoGeneration(body, opts = {}) {
      return { id: await submit("video", body, opts) };
    },
    async videoRetrieve(id, opts = {}) {
      const result = await readResult(id, opts, false);
      return result.status === "done"
        ? { status: "done", video: { url: result.url } }
        : { status: result.status };
    },
  };
}
