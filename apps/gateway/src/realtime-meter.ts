import type { DecisionRecord, MediaPricing } from "@helm/shared";
import { z } from "zod";

const count = z.int().nonnegative();
const totals = z.object({ input_tokens: count, output_tokens: count });
const modalities = z.object({
  text_tokens: count,
  audio_tokens: count,
  image_tokens: count.default(0),
});
const bailian = totals.extend({
  input_tokens_details: modalities,
  output_tokens_details: modalities,
});
const openAI = totals.extend({
  input_token_details: modalities.extend({
    cached_tokens: count.default(0),
    cached_tokens_details: modalities.partial().optional(),
  }),
  output_token_details: modalities,
});

function turnAmount(card: MediaPricing, raw: unknown) {
  const isOpenAI = ["gpt-realtime", "gpt-realtime-1.5"].includes(card.providerModel);
  if (!isOpenAI && card.providerModel !== "qwen-audio-3.1-realtime-flash") return null;
  const parsed = (isOpenAI ? openAI : bailian).safeParse(raw);
  if (!parsed.success || card.conditionalFees?.length) return null;
  const data = parsed.data;
  const i = "input_token_details" in data ? data.input_token_details : data.input_tokens_details;
  const o = "output_token_details" in data ? data.output_token_details : data.output_tokens_details;
  const cached =
    "input_token_details" in data ? data.input_token_details.cached_tokens_details : undefined;
  const text = cached?.text_tokens ?? 0,
    audio = cached?.audio_tokens ?? 0,
    image = cached?.image_tokens ?? 0;
  if (
    i.text_tokens + i.audio_tokens + i.image_tokens !== data.input_tokens ||
    o.text_tokens + o.audio_tokens !== data.output_tokens ||
    o.image_tokens ||
    ("input_token_details" in data &&
      text + audio + image !== data.input_token_details.cached_tokens)
  )
    return null;
  const counts = {
    input_text: i.text_tokens - text,
    input_audio: i.audio_tokens - audio,
    input_image: i.image_tokens - image,
    cached_input_text: text,
    cached_input_audio: audio,
    cached_input_image: image,
    output_text: o.text_tokens,
    output_audio: o.audio_tokens,
  };
  let amount = 0;
  for (const [direction, tokens] of Object.entries(counts)) {
    if (!tokens) continue;
    const rates = card.rates.filter(
      (r) =>
        r.direction === direction &&
        r.unit === "million_tokens" &&
        !r.freeQuantity &&
        !Object.keys(r.conditions).length,
    );
    if (tokens < 0 || rates.length !== 1 || !rates[0]) return null;
    amount += rates[0].price * tokens;
  }
  return amount / 1e6;
}

// One accumulator per authenticated connection. Never retain raw events or text.
export function createRealtimeMeter(model: string, card: MediaPricing | undefined) {
  let amount: number | null = 0;
  let usage: (z.infer<typeof totals> & { total_tokens: number }) | null = null;
  return {
    observe(raw: unknown) {
      const turn = card?.providerModel === model ? turnAmount(card, raw) : null;
      amount = amount === null || turn === null ? null : amount + turn;
      const parsed = totals.safeParse(raw);
      if (!parsed.success) return;
      usage ??= { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
      usage.input_tokens += parsed.data.input_tokens;
      usage.output_tokens += parsed.data.output_tokens;
      usage.total_tokens = usage.input_tokens + usage.output_tokens;
    },
    result() {
      const fx = card?.currency === "USD" ? 1 : card?.billing?.usdPerCurrencyUnit;
      const mediaCost: DecisionRecord["media_cost"] | null =
        card && usage && amount !== null
          ? {
              currency: card.currency,
              amount,
              cost_usd: fx ? amount * fx : null,
              basis: card.basis,
              verified_on: card.verifiedOn,
            }
          : null;
      return { usage, mediaCost };
    },
  };
}
export type RealtimeTotals = ReturnType<ReturnType<typeof createRealtimeMeter>["result"]>;
