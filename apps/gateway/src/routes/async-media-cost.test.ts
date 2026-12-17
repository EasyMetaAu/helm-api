import { loadRuntimeCatalog } from "@helm/core";
import type { MediaPricing } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { captureAsyncMediaBilling, priceAsyncMediaResult } from "./async-media-cost.js";

const card = (
  providerModel: string,
  rates: MediaPricing["rates"],
  currency: MediaPricing["currency"] = "CNY",
): MediaPricing => ({
  providerModel,
  rates,
  currency,
  region: "test",
  source: "https://example.test/pricing",
  basis: "official_list_price",
  verifiedOn: "2026-11-20",
  notes: [],
});

describe("asynchronous media prices", () => {
  it("prices Qwen ASR 3.1 by input and output tokens, never by duration", () => {
    const pricing = loadRuntimeCatalog({ configDir: "config" }).get(
      "bailian/qwen-audio-3.1-asr-flash-filetrans",
    )?.pricing.media;
    if (!pricing) throw new Error("Missing Qwen ASR pricing");
    const billing = { profile: "qwen-asr" as const, requestId: "req", pricing };
    expect(
      priceAsyncMediaResult(billing, { usage: { input_tokens: 1000, output_tokens: 100 } })?.cost
        .amount,
    ).toBeCloseTo(0.00107, 8);
    expect(priceAsyncMediaResult(billing, { usage: { duration: 60 } })).toBeNull();
  });
  const wan = card("wan3.0-video", [
    {
      direction: "input_and_output_video",
      unit: "second",
      price: 0.6,
      conditions: { outputResolution: "720P" },
      promotion: { multiplier: 0.7, effectivePrice: 0.42, endDate: null, status: "temporary" },
    },
  ]);
  it("uses actual Wan input + output duration and SR, with catalog list pricing", () => {
    const result = priceAsyncMediaResult(
      { requestId: "req", profile: "wan", hasInputVideo: true, pricing: wan },
      { usage: { SR: "720P", input_video_duration: 3, output_video_duration: 7 } },
    );
    expect(result?.cost).toEqual({
      currency: "CNY",
      amount: 6,
      cost_usd: null,
      basis: "official_list_price",
      verified_on: "2026-11-20",
    });
    expect(
      priceAsyncMediaResult(
        { requestId: "req", profile: "wan", hasInputVideo: false, pricing: wan },
        { usage: { SR: 720, output_video_duration: 7 } },
      )?.cost.amount,
    ).toBeCloseTo(4.2);
    expect(
      priceAsyncMediaResult(
        { requestId: "req", profile: "wan", hasInputVideo: true, pricing: wan },
        { usage: { SR: "720P", output_video_duration: 7 } },
      ),
    ).toBeNull();
  });

  it("prices MiniMax input, output and images once using actual resolution and free images", () => {
    const h3 = card(
      "MiniMax-H3",
      [
        {
          direction: "input_video",
          unit: "second",
          price: 0.08,
          conditions: { outputResolution: "768P" },
        },
        {
          direction: "output_video",
          unit: "second",
          price: 0.08,
          conditions: { outputResolution: "768P" },
        },
        { direction: "input_image", unit: "image", price: 0.04, freeQuantity: 5, conditions: {} },
        { direction: "input_audio", unit: "second", price: 0, conditions: {} },
      ],
      "USD",
    );
    const result = priceAsyncMediaResult(
      { requestId: "req", profile: "minimax", pricing: h3 },
      {
        task: {
          resolution: "768P",
          usage: { input_seconds: 2, output_seconds: 6, input_image_count: 7, total_seconds: 8 },
        },
      },
    );
    expect(result?.cost.cost_usd).toBeCloseTo(0.72);
  });

  it("prices Fun-ASR by provider duration and retains CNY without a configured FX rate", () => {
    const fun = card("fun-asr", [
      { direction: "input_audio", unit: "second", price: 0.00022, conditions: {} },
    ]);
    const result = priceAsyncMediaResult(
      { requestId: "req", profile: "fun-asr", pricing: fun },
      { usage: { duration: 15, channels: 2 } },
    );
    expect(result?.cost.amount).toBeCloseTo(0.0033);
    expect(result?.cost.cost_usd).toBeNull();
    expect(
      priceAsyncMediaResult(
        { requestId: "req", profile: "fun-asr", pricing: fun },
        { usage: { duration: 0 } },
      )?.cost.amount,
    ).toBe(0);
  });
});

it.each([false, true])("captures and settles Flash usage with input video=%s", (hasInputVideo) => {
  const pricing = loadRuntimeCatalog({ configDir: "config" }).get("ark/seedance-2.5-flash")?.pricing
    .media;
  const target = {
    providerType: "ark" as const,
    providerAlias: "ark/seedance-2.5-flash",
    providerName: "ark",
    providerModel: "doubao-seedance-2-5-flash-261115",
    providerAccount: null,
    client: { create: async () => ({}) },
  };
  const billing = captureAsyncMediaBilling(
    "video",
    target,
    {
      content: [{ type: hasInputVideo ? "video_url" : "text" }],
    },
    "flash-request",
    pricing,
  );
  expect(billing).toMatchObject({ profile: "seedance", hasInputVideo });
  if (!billing) throw new Error("missing Flash billing");
  for (const resolution of ["480p", "720p"]) {
    const result = priceAsyncMediaResult(billing, {
      resolution,
      usage: { completion_tokens: 100000 },
    });
    expect(result?.cost.amount).toBeCloseTo(hasInputVideo ? 2.8 : 4.6);
    expect(result?.cost.currency).toBe("CNY");
    expect(result?.cost.cost_usd).toBeGreaterThan(0);
  }
  expect(
    priceAsyncMediaResult(billing, { resolution: "1080p", usage: { completion_tokens: 100000 } }),
  ).toBeNull();
});

it("prices the served Wan model, billable file duration and successful Seed3D file", () => {
  const catalog = loadRuntimeCatalog({ configDir: "config" });
  const get = (alias: string) => {
    const card = catalog.get(alias)?.pricing.media;
    if (!card) throw Error(alias);
    return card;
  };
  const prime = {
    profile: "wan" as const,
    requestId: "id",
    hasInputVideo: false,
    pricing: get("bailian/wan3.0-video-prime"),
    standardPricing: get("bailian/wan3.0-video"),
  };
  const usage = { SR: 720, served_model: "wan3.0-video", output_video_duration: 10 };
  expect(priceAsyncMediaResult(prime, { usage })?.cost.amount).toBe(6);
  expect(priceAsyncMediaResult({ ...prime, standardPricing: undefined }, { usage })).toBeNull();
  expect(
    priceAsyncMediaResult(
      { profile: "fun-asr", requestId: "id", pricing: get("bailian/qwen3-asr-flash-filetrans") },
      { usage: { seconds: 10 } },
    )?.cost.amount,
  ).toBeCloseTo(0.0022);
  const d = { profile: "seed3d" as const, requestId: "id", pricing: get("ark/seed3d-2.0") };
  expect(
    priceAsyncMediaResult(d, {
      status: "succeeded",
      content: { file_url: "https://example.org/f.glb" },
    })?.cost.amount,
  ).toBe(2.4);
  expect(priceAsyncMediaResult(d, { status: "failed" })).toBeNull();
});
