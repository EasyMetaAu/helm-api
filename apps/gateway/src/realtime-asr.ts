import type { MediaPricing } from "@helm/shared";
import { z } from "zod";
import type { RealtimeTotals } from "./realtime-meter.js";
export const ASR_MODEL = "qwen3-asr-flash-realtime";
const asr = z.strictObject({
  input_audio_format: z.literal("pcm"),
  sample_rate: z.literal(16000),
  input_audio_transcription: z.strictObject({ language: z.string().min(1).optional() }).optional(),
  turn_detection: z
    .strictObject({
      type: z.literal("server_vad"),
      threshold: z.number().min(-1).max(1).optional(),
      silence_duration_ms: z.int().min(200).max(6000).optional(),
    })
    .nullable(),
});
const client = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("session.update"),
    event_id: z.string().min(1),
    session: asr,
  }),
  z.strictObject({
    type: z.literal("input_audio_buffer.append"),
    event_id: z.string().min(1),
    audio: z.base64().min(4),
  }),
  z.strictObject({ type: z.literal("input_audio_buffer.commit"), event_id: z.string().min(1) }),
  z.strictObject({ type: z.literal("session.finish"), event_id: z.string().min(1) }),
]);
export function createRealtimeAsr(card?: MediaPricing) {
  let phase: "init" | "audio" | "committed" | "finishing" | "finished" = "init";
  let bytes = 0;
  let vad = false;
  return {
    observe(event: { type: string }, upstream: boolean) {
      if (upstream) {
        if (event.type.startsWith("response.")) return false;
        if (event.type === "session.finished") {
          if (phase !== "finishing") return false;
          phase = "finished";
        }
        return true;
      }
      const result = client.safeParse(event);
      if (!result.success) return false;
      const msg = result.data;
      switch (msg.type) {
        case "session.update":
          if (phase !== "init") return false;
          vad = msg.session.turn_detection !== null;
          phase = "audio";
          break;
        case "input_audio_buffer.append": {
          if (phase !== "audio") return false;
          const size = Buffer.byteLength(msg.audio, "base64");
          if (!size || size % 2) return false;
          bytes += size;
          break;
        }
        case "input_audio_buffer.commit":
          if (vad || phase !== "audio" || !bytes) return false;
          phase = "committed";
          break;
        case "session.finish":
          if (phase !== (vad ? "audio" : "committed")) return false;
          phase = "finishing";
          break;
      }
      return true;
    },
    result(): RealtimeTotals {
      const rate = card?.rates[0];
      if (
        phase !== "finished" ||
        card?.providerModel !== ASR_MODEL ||
        card.rates.length !== 1 ||
        rate?.unit !== "second" ||
        rate.direction !== "input_audio" ||
        Object.keys(rate.conditions).length ||
        rate.freeQuantity ||
        card.conditionalFees?.length
      )
        return { usage: null, mediaCost: null };
      const amount = (bytes / 32000) * rate.price;
      const fx = card.currency === "USD" ? 1 : card.billing?.usdPerCurrencyUnit;
      return {
        usage: null,
        mediaCost: {
          amount,
          currency: card.currency,
          cost_usd: fx ? fx * amount : null,
          basis: card.basis,
          verified_on: card.verifiedOn,
        },
      };
    },
  };
}
