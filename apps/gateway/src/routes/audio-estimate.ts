import { priceSpeech } from "@helm/core";
import type { AudioTranscriptionResult, MediaPricing } from "@helm/shared";

type Selection = { model: string; pricing?: MediaPricing };
// For completed requests only. These estimates must never release a reservation,
// settle an operation or be returned as upstream-reported usage.
export function voiceCharacters(text: string) {
  let count = 0;
  for (const ch of text) count += /\p{Script=Han}/u.test(ch) ? 2 : 1;
  return count;
}
export function estimateVoiceUsd({ model, pricing }: Selection, characters: number) {
  if (model !== "doubao-seed-tts-3.0" || pricing?.providerModel !== model || !characters)
    return null;
  return priceSpeech(pricing, { usage_characters: characters });
}

export function estimateRecordingUsd(
  { model, pricing }: Selection,
  usage: AudioTranscriptionResult["usage"],
) {
  if (
    !pricing ||
    model !== pricing.providerModel ||
    pricing.currency !== "USD" ||
    pricing.rates.length !== 1 ||
    pricing.conditionalFees?.length
  )
    return null;
  const rate = pricing.rates[0];
  if (
    rate?.unit !== "second" ||
    rate.direction !== "input_audio" ||
    rate.freeQuantity ||
    Object.keys(rate.conditions).length
  )
    return null;
  if (model === "whisperx" && rate.price === 0) return 0;
  if (model !== "nova-3" || usage?.type !== "duration") return null;
  return usage.seconds * (usage.channels ?? 1) * rate.price;
}
