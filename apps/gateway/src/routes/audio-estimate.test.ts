import { loadRuntimeCatalog } from "@helm/core";
import { MediaPricingSchema } from "@helm/shared";
import { expect, it } from "vitest";
import { estimateRecordingUsd, estimateVoiceUsd, voiceCharacters } from "./audio-estimate.js";

it("estimates completed Voice 3.0 synthesis without pretending a voice activation was billed", () => {
  const card = loadRuntimeCatalog({ configDir: "config" }).get("doubao-voice/seed-tts-3.0")?.pricing
    .media;
  if (!card) throw Error("missing Voice 3.0");
  const total = voiceCharacters("汉字") + voiceCharacters("A. 😀");
  expect(total).toBe(8);
  expect(estimateVoiceUsd({ model: card.providerModel, pricing: card }, total)).toBeCloseTo(
    ((8 * 1.5) / 1e4) * (card.billing?.usdPerCurrencyUnit ?? 0),
    12,
  );
  expect(estimateVoiceUsd({ model: "seed-tts-2.0", pricing: card }, total)).toBeNull();
});
it("estimates recording cost from observed channel seconds and preserves free local processing", () => {
  const pricing = MediaPricingSchema.parse({
    providerModel: "nova-3",
    currency: "USD",
    region: "global",
    basis: "official_list_price",
    verifiedOn: "2026-12-17",
    source: "https://deepgram.com/pricing",
    rates: [{ direction: "input_audio", unit: "second", price: 0.0043 / 60, conditions: {} }],
    notes: [],
  });
  const usage = { type: "duration" as const, seconds: 1.25, channels: 2 };
  expect(estimateRecordingUsd({ model: "nova-3", pricing }, usage)).toBeCloseTo(
    (2.5 * 0.0043) / 60,
    12,
  );
  expect(estimateRecordingUsd({ model: "nova-3", pricing }, undefined)).toBeNull();
  expect(estimateRecordingUsd({ model: "whisperx", pricing }, usage)).toBeNull();
  expect(
    estimateRecordingUsd(
      {
        model: "whisperx",
        pricing: {
          ...pricing,
          providerModel: "whisperx",
          rates: pricing.rates.map((r) => ({ ...r, price: 0 })),
        },
      },
      undefined,
    ),
  ).toBe(0);
});
