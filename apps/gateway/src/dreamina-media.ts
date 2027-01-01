import { createDreaminaClient, dreaminaIdentity, type ResponsesRegistryRecord } from "@helm/core";
import { type ProviderConfig, ProviderConfigSchema } from "@helm/shared";
import { z } from "zod";
import { ConnectionError, type DreaminaConnection, dreaminaModel } from "./dreamina-connection.js";
import { isUnrestrictedRoot } from "./middleware/unrestricted-root.js";
import type { ResolveImageChain } from "./routes/image-chain.js";
import { decodeMediaTaskBinding } from "./routes/media-task-binding.js";
import type { MessagesIdentity } from "./routes/messages.js";
import { nativeMediaProfile } from "./routes/native-media-profile.js";
import { scopedOperationId } from "./routes/native-media-tasks.js";
import type { VideoCreateTarget, VideosRouteDeps } from "./routes/videos.js";

type AccountBinding = Extract<
  Awaited<ReturnType<DreaminaConnection["provider"]>>,
  { accountOnly: true }
>;
function projectProvider(
  account: AccountBinding,
  project: string,
  kind: "image" | "video",
  model: string,
) {
  return ProviderConfigSchema.parse({
    name: account.name,
    type: account.type,
    media_account_id: account.media_account_id,
    dreamina: {
      profile: account.dreamina.profile,
      project_id: project,
      max_credits: account.dreamina.max_credits ?? Number.MAX_SAFE_INTEGER,
    },
    models: [{ alias: `dreamina/${kind}`, provider_model: model }],
  });
}
export const dreaminaSelection = z.object({
  project_id: z.uuid().optional(),
  dreamina_model: dreaminaModel,
});
type PrepareCanvas = (signal?: AbortSignal) => Promise<void>;

// Called inside submit, after validation, idempotency and budget reservation.
// The CLI accepts a caller-generated UUID for retries after a lost create response.
function privateCanvas(connection: DreaminaConnection, project: string): PrepareCanvas {
  return async (signal) => {
    const marker = `dreamina.project.${project}`;
    if ((await connection.store.get(marker)) === "ready") return;
    const created = await connection.cli(
      ["canvas", "create", `Helm ${project.slice(0, 8)}`, "--project-id", project],
      signal,
    );
    z.object({ project: z.object({ projectId: z.literal(project) }) }).parse(created);
    await connection.store.set(marker, "ready");
  };
}

export async function selectDreaminaMedia(
  connection: DreaminaConnection,
  kind: "image" | "video",
  body: Record<string, unknown>,
  identity: MessagesIdentity,
  signal: AbortSignal,
): Promise<
  | {
      ok: true;
      provider: ProviderConfig;
      body: Record<string, unknown>;
      prepareCanvas?: PrepareCanvas;
    }
  | { ok: false; status: 400 | 403 | 503; code: string }
> {
  try {
    const p = await connection.provider();
    if (!p) return { ok: false, status: 503, code: "provider_unavailable" };
    if (!("accountOnly" in p)) return { ok: true, provider: p, body };
    if (body.project_id !== undefined && !isUnrestrictedRoot(identity))
      return { ok: false, status: 403, code: "unrestricted_root_required" };
    const lanes = identity.caps?.allowedLanes;
    if (lanes != null && !lanes.includes(`dreamina-${kind}`))
      return { ok: false, status: 403, code: "lane_not_allowed" };
    const parsed = dreaminaSelection.safeParse(body);
    if (!parsed.success) return { ok: false, status: 400, code: "dreamina_model_required" };
    const { project_id, dreamina_model } = parsed.data;
    await connection.verify(p, signal);
    if (project_id) await connection.requireProject(project_id, signal);
    if (!(await connection.models(kind, signal)).includes(dreamina_model))
      return { ok: false, status: 400, code: "invalid_dreamina_model" };
    const project =
      project_id ?? scopedOperationId("dreamina-project", dreaminaIdentity(p), identity);
    const { project_id: _project, dreamina_model: _model, ...payload } = body;
    return {
      ok: true,
      provider: projectProvider(p, project, kind, dreamina_model),
      prepareCanvas: project_id ? undefined : privateCanvas(connection, project),
      body: payload,
    };
  } catch (e) {
    if (e instanceof ConnectionError && e.status === 403)
      return { ok: false, status: 403, code: e.code };
    return { ok: false, status: 503, code: "provider_unavailable" };
  }
}

export function dreaminaImageChain(
  p: ProviderConfig,
  prepareCanvas?: PrepareCanvas,
): ReturnType<ResolveImageChain> {
  const model = p.models.find((m) => m.alias === "dreamina/image");
  if (!model) return { ok: false, status: 503 };
  return {
    ok: true,
    isLane: true,
    laneName: "dreamina-image",
    candidateChain: [model.alias],
    targets: [
      {
        alias: model.alias,
        providerModel: model.provider_model,
        kind: "openai",
        client: createDreaminaClient(p, prepareCanvas),
      },
    ],
  };
}
export function dreaminaVideoTarget(
  p: ProviderConfig,
  prepareCanvas?: PrepareCanvas,
): VideoCreateTarget | null {
  const model = p.models.find((m) => m.alias === "dreamina/video");
  if (!model) return null;
  const generate = createDreaminaClient(p, prepareCanvas).videoGeneration;
  if (!generate) return null;
  return {
    laneName: "dreamina-video",
    providerAlias: model.alias,
    providerModel: model.provider_model,
    providerName: p.name,
    providerAccount: p.media_account_id ?? null,
    nativeTask: nativeMediaProfile(p, "video"),
    client: {
      create: (body, signal, _, providerRequestId) => generate(body, { signal, providerRequestId }),
    },
  };
}
export async function dreaminaVideoPoll(
  connection: DreaminaConnection,
  record: ResponsesRegistryRecord,
): ReturnType<VideosRouteDeps["resolver"]["poll"]> {
  const current = await connection.provider();
  const saved = decodeMediaTaskBinding(record);
  if (!current || saved?.profile !== "dreamina") return null;
  let p: ProviderConfig;
  if ("accountOnly" in current) {
    if (!saved.dreaminaProjectId) return null;
    p = projectProvider(current, saved.dreaminaProjectId, "video", saved.providerModel);
  } else p = current;
  const get = createDreaminaClient(p).videoRetrieve;
  if (!get) return null;
  return {
    nativeTask: nativeMediaProfile(p, "video"),
    retrieve: (id, signal) => get(id, { signal }),
  };
}
