import {
  INBOUND_TEXT,
  SKIP_REASON_TEXT,
  THREAD_SOURCE_TEXT,
  WRITEBACK_TEXT,
} from "@helm/ui/memory";
import { describe, expect, it } from "vitest";
import {
  type Tr,
  memoryDeleteLabels,
  memoryFactDialogLabels,
  memorySummaryDialogLabels,
  memoryFactsLabels,
  memoryModeWords,
  memoryStatsLabels,
  memorySummaryLabels,
  memoryTraceLabels,
} from "./memory-labels.js";

// Every word of the memory screens is looked up through `tr`. These tests record the keys, so
// a string added to the builder without a translation in all seven locales fails here, and
// the English text the apps show cannot drift from the rules in @helm/ui (reasons, sources).
const LOCALES = ["en", "zh-hans", "zh-hant", "ja", "ko", "es", "pt"] as const;

async function dictionary(locale: string): Promise<Record<string, string>> {
  const modules = import.meta.glob("../locales/*.json", { import: "default" });
  const load = modules[`../locales/${locale}.json`];
  if (!load) throw new Error(`no locale ${locale}`);
  return (await load()) as Record<string, string>;
}

function recorded(): { tr: Tr; keys: Set<string> } {
  const keys = new Set<string>();
  return {
    keys,
    tr: (key) => {
      keys.add(key);
      return key;
    },
  };
}

describe("memory labels", () => {
  it("say the same English as the rules in @helm/ui", () => {
    const { tr } = recorded();
    const trace = memoryTraceLabels(tr);
    for (const [reason, text] of Object.entries(SKIP_REASON_TEXT)) {
      expect(trace.reasons[reason], reason).toBe(text);
    }
    for (const [source, text] of Object.entries(THREAD_SOURCE_TEXT)) {
      expect(trace.threadSources[source], source).toBe(text);
    }
    for (const [status, text] of Object.entries(INBOUND_TEXT)) {
      expect(trace.inbound[status], status).toBe(text);
    }
    for (const status of Object.keys(WRITEBACK_TEXT)) {
      expect(trace.writeback[status], status).toBeTruthy();
    }
  });

  it("name the three memory modes in plain words", () => {
    expect(memoryModeWords((key) => key)).toEqual({
      off: "Memory off",
      observe: "Record only",
      inject: "Record and use",
    });
  });

  it.each(LOCALES)(
    "have a translation in %s for every word",
    async (locale) => {
      const { tr, keys } = recorded();
      memoryStatsLabels(tr);
      memorySummaryLabels(tr);
      memoryFactsLabels(tr);
      memoryFactDialogLabels(tr);
      memoryDeleteLabels(tr);
      memorySummaryDialogLabels(tr);
      memoryTraceLabels(tr);
      const dict = await dictionary(locale);
      const missing = [...keys].filter((key) => !dict[key]);
      expect(missing).toEqual([]);
    },
  );
});
