import { createHash } from "node:crypto";
import type {
  AudioTranscriptionRequest,
  AudioTranscriptionResult,
  MediaPricing,
  MediaSpendRecord,
} from "@helm/shared";
import type { BudgetStore } from "../store/ports.js";
import { windowMsFor } from "./gate.js";
import { SpeechAccountingError } from "./speech-accounting.js";
import type { BudgetCaps, BudgetConfig } from "./types.js";
/** Only complete mono PCM16 WAV has a locally verified duration in this adapter. */
export function pcmWavDurationSeconds(bytes: Uint8Array): number | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    b.length < 44 ||
    b.toString("ascii", 0, 4) !== "RIFF" ||
    b.toString("ascii", 8, 12) !== "WAVE" ||
    b.readUInt32LE(4) !== b.length - 8
  )
    return null;
  let byteRate: number | undefined,
    dataBytes = 0,
    fmtCount = 0;
  for (let offset = 12; offset < b.length; ) {
    if (offset + 8 > b.length) return null;
    const type = b.toString("ascii", offset, offset + 4),
      size = b.readUInt32LE(offset + 4),
      start = offset + 8;
    if (start + size > b.length) return null;
    if (type === "fmt ") {
      if (
        ++fmtCount !== 1 ||
        size < 16 ||
        b.readUInt16LE(start) !== 1 ||
        b.readUInt16LE(start + 2) !== 1 ||
        b.readUInt16LE(start + 12) !== 2 ||
        b.readUInt16LE(start + 14) !== 16
      )
        return null;
      const sampleRate = b.readUInt32LE(start + 4);
      byteRate = b.readUInt32LE(start + 8);
      if (sampleRate < 8000 || sampleRate > 48000 || byteRate !== sampleRate * 2) return null;
    }
    if (type === "data") {
      if (size % 2) return null;
      dataBytes += size;
    }
    offset = start + size + (size % 2);
    if (offset > b.length) return null;
  }
  return byteRate && dataBytes > 0 ? dataBytes / byteRate : null;
}
export function quoteTranscription(card: MediaPricing | undefined, seconds: number): number | null {
  return durationQuote(card, seconds, card?.billing?.roundingSeconds);
}

function durationQuote(
  card: MediaPricing | undefined,
  seconds: number,
  rounding: number | undefined,
): number | null {
  if (
    card?.rates.length !== 1 ||
    card.conditionalFees?.length ||
    !Number.isFinite(seconds) ||
    seconds < 0
  )
    return null;
  const rate = card.rates[0],
    fx = card.currency === "USD" ? 1 : card.billing?.usdPerCurrencyUnit;
  if (
    rate?.unit !== "second" ||
    rate.direction !== "input_audio" ||
    Object.keys(rate.conditions).length ||
    rate.freeQuantity ||
    !rounding ||
    !fx
  )
    return null;
  const quote = Math.ceil(seconds / rounding) * rounding * rate.price * fx;
  return Number.isFinite(quote) ? quote : null;
}
// Client handles and storage IDs use separate namespaces. A key can use a
// handle already chosen by another key without sharing its storage row.
export const transcriptionOperationIdPattern =
  /^asr_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function transcriptionOperationStoreId(id: string, keyId: string): string {
  return `transcription:${createHash("sha256")
    .update(JSON.stringify([keyId, id]))
    .digest("hex")}`;
}

// Bailian reports billable audio seconds directly. Admission still requires the
// account rounding rule when only a local file duration is available.
export function reportedTranscriptionCost(card: MediaPricing, seconds: number): number | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (card.billing?.roundingSeconds) return quoteTranscription(card, seconds);
  const rate = card.rates[0];
  const fx = card.currency === "USD" ? 1 : card.billing?.usdPerCurrencyUnit;
  if (
    !["qwen3-asr-flash", "fun-asr", "gpt-transcribe"].includes(card.providerModel) ||
    !fx ||
    card.rates.length !== 1 ||
    rate?.direction !== "input_audio" ||
    rate.unit !== "second" ||
    Object.keys(rate.conditions).length ||
    rate.freeQuantity ||
    card.conditionalFees?.length
  )
    return null;
  return seconds * rate.price * fx;
}
export function qwenAsrTokenCost(card: Omit<MediaPricing, "notes">, input: number, output: number) {
  if (
    !["qwen-audio-3.1-asr-flash", "qwen-audio-3.1-asr-flash-filetrans"].includes(card.providerModel)
  )
    return null;
  return speechTokenCost(card, input, output);
}
export function speechTokenCost(card: Omit<MediaPricing, "notes">, input: number, output: number) {
  if (card.conditionalFees?.length || card.rates.length !== 2) return null;
  const price = (direction: "input" | "output") =>
    card.rates.find(
      (rate) =>
        rate.direction === direction &&
        rate.unit === "million_tokens" &&
        !rate.freeQuantity &&
        Object.keys(rate.conditions).length === 0,
    )?.price;
  const a = price("input"),
    b = price("output");
  if (
    a === undefined ||
    b === undefined ||
    !Number.isSafeInteger(input) ||
    !Number.isSafeInteger(output) ||
    input < 0 ||
    output < 0
  )
    return null;
  const amount = (a * input + b * output) / 1_000_000;
  const fx = card.currency === "USD" ? 1 : card.billing?.usdPerCurrencyUnit;
  return {
    amount,
    currency: card.currency,
    cost_usd: fx === undefined ? null : amount * fx,
    basis: card.basis,
    verified_on: card.verifiedOn,
  };
}
interface TranscriptionReservation {
  id: string;
  keyId: string;
  alias: string;
  model: string;
  pricing?: MediaPricing;
  caps?: BudgetCaps;
}

export interface TranscriptionAccounting {
  get(id: string, keyId: string): Promise<MediaSpendRecord | null>;
  reserve(
    input: TranscriptionReservation & {
      file?: File;
      request: AudioTranscriptionRequest;
    },
  ): Promise<MediaSpendRecord>;
  reserveAsync(
    input: TranscriptionReservation & { accountId: string; channelCount?: number },
  ): Promise<MediaSpendRecord>;
  asyncReceipt(id: string, keyId: string): Promise<MediaSpendRecord | null>;
  markAsyncOutcome(
    record: MediaSpendRecord,
    notSent: boolean,
    usage?: AudioTranscriptionResult["usage"],
  ): Promise<MediaSpendRecord | null>;
  release?(record: MediaSpendRecord): Promise<void>;
  settle(
    record: MediaSpendRecord,
    pricing: MediaPricing | undefined,
    result: Pick<AudioTranscriptionResult, "usage"> | undefined,
    notSent?: boolean,
  ): Promise<MediaSpendRecord | null>;
}
export function createTranscriptionAccounting(
  store: BudgetStore,
  config: BudgetConfig,
): TranscriptionAccounting {
  async function reserve(
    input: TranscriptionReservation,
    quote: number,
  ): Promise<MediaSpendRecord> {
    if (!store.reserveMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
    const record: MediaSpendRecord = {
      id: input.id,
      keyId: input.keyId,
      alias: input.alias,
      providerModel: input.model,
      state: "reserved",
      reservedUsd: quote,
      costUsd: null,
      capacity: input.caps?.spendUsd ?? null,
      windowMs: input.caps ? windowMsFor(input.caps, config) : config.defaultWindowSeconds * 1000,
      admittedAtMs: input.caps?.admittedAtMs ?? Date.now(),
      anchorMs: input.caps?.weeklyAnchor ? Date.parse(input.caps.weeklyAnchor) : null,
      usage: null,
    };
    if (!(await store.reserveMediaSpend(record)))
      throw new SpeechAccountingError("budget_exceeded");
    return record;
  }

  return {
    async get(id, keyId) {
      if (!store.getMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
      return store.getMediaSpend(id, keyId);
    },
    async release(record) {
      if (!store.settleMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
      const released = await store.settleMediaSpend(
        record.id,
        record.keyId,
        { costUsd: 0, usage: null, release: true },
        Date.now(),
      );
      if (!released) throw new SpeechAccountingError("media_accounting_unavailable");
    },
    async reserve(input) {
      const cap = input.caps?.spendUsd ?? null;
      let quote: number | null = null;
      if (cap !== null) {
        const request = input.request;
        if (
          request.diarize ||
          request.keywords?.length ||
          (request.languages?.length ?? 0) > 1 ||
          request.languages?.includes("multi")
        )
          throw new SpeechAccountingError("media_pricing_unavailable");
        const duration = input.file
          ? pcmWavDurationSeconds(new Uint8Array(await input.file.arrayBuffer()))
          : null;
        if (duration !== null && input.pricing?.providerModel === input.model) {
          const billing = input.pricing.billing;
          quote = durationQuote(
            input.pricing,
            duration,
            billing?.roundingSeconds ?? billing?.reservationRoundingSeconds,
          );
        }
        if (quote === null) throw new SpeechAccountingError("media_pricing_unavailable");
      }
      return reserve(input, quote ?? 0);
    },
    async reserveAsync(input) {
      const pricing = input.pricing;
      const ceiling = pricing?.billing?.asyncJobCeiling;
      const channelCount = input.channelCount ?? 0;
      if (
        !ceiling ||
        ceiling.accountId !== input.accountId ||
        pricing?.providerModel !== input.model ||
        !Number.isFinite(ceiling.costUsd) ||
        ceiling.costUsd <= 0 ||
        (ceiling.maxChannels !== undefined &&
          (!Number.isSafeInteger(channelCount) ||
            channelCount < 1 ||
            channelCount > ceiling.maxChannels))
      )
        throw new SpeechAccountingError("media_pricing_unavailable");
      // Recovery and release are part of the required ledger contract.
      if (!store.getMediaSpend || !store.settleMediaSpend)
        throw new SpeechAccountingError("media_accounting_unavailable");
      return reserve(input, ceiling.costUsd);
    },
    async asyncReceipt(id, keyId) {
      if (!store.getMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
      return store.getMediaSpend(id, keyId);
    },
    async markAsyncOutcome(record, notSent, usage) {
      if (!store.settleMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
      return store.settleMediaSpend(
        record.id,
        record.keyId,
        { costUsd: notSent ? 0 : null, usage: notSent ? null : (usage ?? null) },
        Date.now(),
      );
    },
    async settle(record, pricing, result, notSent = false) {
      if (!store.settleMediaSpend) throw new SpeechAccountingError("media_accounting_unavailable");
      const usage = result?.usage;
      let cost: number | null = null;
      if (pricing?.providerModel === record.providerModel) {
        if (usage?.type === "duration")
          cost = reportedTranscriptionCost(pricing, usage.seconds * (usage.channels ?? 1));
        if (usage?.type === "tokens")
          cost =
            qwenAsrTokenCost(pricing, usage.input_tokens, usage.output_tokens)?.cost_usd ?? null;
      }
      return store.settleMediaSpend(
        record.id,
        record.keyId,
        { costUsd: notSent ? 0 : cost, usage: usage ?? null },
        Date.now(),
      );
    },
  };
}
