import { EvidenceRefSchema, MemoryDecisionSchema } from '@helm/shared';
import { INBOUND_TEXT, SKIP_REASON_TEXT, THREAD_SOURCE_TEXT, WRITEBACK_TEXT } from '@helm/ui';
import { describe, expect, it } from 'vitest';
import {
  type Tr,
  memoryDeleteLabels,
  memoryFactDialogLabels,
  memoryFactsLabels,
  memoryModeWords,
  memoryStatsLabels,
  memorySummaryDialogLabels,
  memorySummaryLabels,
  memoryTraceLabels,
} from './memory-labels.js';

// Every word of the memory screens is looked up through `tr`. These tests record the keys, so
// a string added to the builder without a translation in all seven locales fails here, and
// the English text the apps show cannot drift from the rules in @helm/ui (reasons, sources).
const LOCALES = ['en', 'zh-hans', 'zh-hant', 'ja', 'ko', 'es', 'pt'] as const;

async function dictionary(locale: string): Promise<Record<string, string>> {
  const modules = import.meta.glob('../locales/*.json', { import: 'default' });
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

describe('memory labels', () => {
  it('say the same English as the rules in @helm/ui', () => {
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

  // The request detail prints the raw field of the decision record through these maps. A value
  // the server can send that has no label would show as the raw word, in English, in every
  // language. The lists are the gateway's: shared/decision/schema.ts (enums), routes/
  // memory-scope.ts (ResolvedThreadSource) and core/memory/inject.ts + routes/memory-scope.ts
  // (skip reasons).
  it('has a label for every value the server can send in the request detail block', () => {
    const { tr } = recorded();
    const trace = memoryTraceLabels(tr);
    const shape = MemoryDecisionSchema.shape;
    for (const status of shape.inbound_status.unwrap().options) {
      expect(trace.inbound[status], `inbound ${status}`).toBeTruthy();
    }
    for (const status of shape.memory_writeback_status.options) {
      expect(trace.writeback[status], `writeback ${status}`).toBeTruthy();
    }
    for (const mode of shape.mode.unwrap().options) {
      expect(trace.modes[mode], `mode ${mode}`).toBeTruthy();
    }
    for (const kind of EvidenceRefSchema.shape.kind.options) {
      expect(trace.evidenceKinds[kind], `evidence ${kind}`).toBeTruthy();
    }
    for (const source of [
      'header',
      'metadata_thread_id',
      'session_key',
      'thread-id',
      'session-id',
      'metadata.user_id.session_id',
    ]) {
      expect(trace.threadSources[source], `thread source ${source}`).toBeTruthy();
    }
    for (const reason of [
      'disabled',
      'no_thread',
      'observe_only',
      'inject_unavailable',
      'suppressed',
      'no_relevant_evidence',
      'load_failed',
    ]) {
      expect(trace.reasons[reason], `skip reason ${reason}`).toBeTruthy();
    }
  });

  it('call the middle importance "Normal" and speak of the subject, as the field is labelled', () => {
    const { tr } = recorded();
    const words = memoryFactsLabels(tr);
    expect(words.importanceWords.normal).toBe('Normal');
    expect(memoryFactDialogLabels(tr).importanceWords.normal).toBe('Normal');
    const dialog = memoryFactDialogLabels(tr);
    expect(dialog.subject).toBe('Subject');
    expect(dialog.subjectHelp).toBe(
      'A one-line subject. A newer fact on the same subject replaces this one.',
    );
    expect(dialog.subjectFixedHelp).toBe(
      'The subject decides whether a new fact replaces this one, so it cannot be changed.',
    );
  });

  it('name the three memory modes in plain words', () => {
    expect(memoryModeWords((key) => key)).toEqual({
      off: 'Memory off',
      observe: 'Record only',
      inject: 'Record and use',
    });
  });

  it.each(LOCALES)('have a translation in %s for every word', async (locale) => {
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
  });
});
