import { createDreaminaClient } from "@helm/core";
import type { DreaminaConnection } from "./dreamina-connection.js";
import type { ResolveImageChain } from "./routes/image-chain.js";
import { nativeMediaProfile } from "./routes/native-media-profile.js";
import type { VideoCreateTarget, VideosRouteDeps } from "./routes/videos.js";

// Management bindings deliberately add only two media lanes. Read the encrypted
// binding again on each selected request, including after reload or disconnect.
export async function dreaminaImageChain(
  connection: DreaminaConnection,
): Promise<ReturnType<ResolveImageChain>> {
  const p = await connection.provider();
  const model = p?.models.find((m) => m.alias === "dreamina/image");
  if (!p || !model) return { ok: false, status: 503 };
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
        client: createDreaminaClient(p),
      },
    ],
  };
}
export async function dreaminaVideoTarget(
  connection: DreaminaConnection,
): Promise<VideoCreateTarget | null> {
  const p = await connection.provider();
  const model = p?.models.find((m) => m.alias === "dreamina/video");
  if (!p || !model) return null;
  const generate = createDreaminaClient(p).videoGeneration;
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
): ReturnType<VideosRouteDeps["resolver"]["poll"]> {
  const p = await connection.provider();
  if (!p) return null;
  const get = createDreaminaClient(p).videoRetrieve;
  if (!get) return null;
  return {
    nativeTask: nativeMediaProfile(p, "video"),
    retrieve: (id, signal) => get(id, { signal }),
  };
}
