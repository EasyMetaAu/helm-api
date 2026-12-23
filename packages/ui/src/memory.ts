// Plain-words rules shared by the admin and portal memory screens. Pure functions only: they
// return the ENGLISH text, which is also the i18n key. Each app translates it with its own
// `$t` (see the label builders in apps/*/src/lib/memory-labels.ts), so the strings below are
// mirrored there. An unknown value (a new gateway enum member) falls back to the raw value
// instead of blanking.

export type ImportanceLevel = 'low' | 'normal' | 'high';

/** The three numbers a level is saved as. Anything else keeps its original value until edited. */
export const IMPORTANCE_VALUES: Record<ImportanceLevel, number> = {
  low: 0.2,
  normal: 0.5,
  high: 0.8,
};

/** < 0.35 is low, up to 0.65 is normal, above is high (the nearest of 0.2 / 0.5 / 0.8). */
export function importanceLevel(value: number): ImportanceLevel {
  if (value < 0.35) return 'low';
  if (value <= 0.65) return 'normal';
  return 'high';
}

/** True when every row sits at the same level: a column that never differs carries nothing. */
export function hasUniformImportance(rows: ReadonlyArray<{ importance: number }>): boolean {
  const first = rows[0];
  if (first === undefined) return true;
  const level = importanceLevel(first.importance);
  return rows.every((row) => importanceLevel(row.importance) === level);
}

/** Why memory was not added to a request, as one sentence (every value the gateway emits). */
export const SKIP_REASON_TEXT: Record<string, string> = {
  disabled: 'Memory is not turned on for this key',
  observe_only: 'Record-only mode never adds facts to a request',
  no_thread: 'Helm could not tell which conversation this was',
  suppressed: 'The request asked not to use memory this time',
  inject_unavailable: 'Adding facts is not available right now',
  no_relevant_evidence: 'No saved fact matched this request',
  load_failed: 'Memory could not be read this time',
};

const HEADER = 'x-thread-id request header';
const AUTO = 'Detected automatically';
/** Where the conversation id of a request came from. */
export const THREAD_SOURCE_TEXT: Record<string, string> = {
  header: HEADER,
  'thread-id': HEADER,
  metadata_thread_id: AUTO,
  session_key: AUTO,
  'session-id': AUTO,
  prompt_cache_key: AUTO,
  metadata_user_id: AUTO,
  'metadata.user_id.session_id': AUTO,
};

/** What happened to the conversation text of a request. */
export const INBOUND_TEXT: Record<string, string> = {
  stored: 'Recorded',
  queued: 'Waiting to be recorded',
  skipped: 'Not recorded',
  failed: 'Could not be recorded',
};

/** What happened to the background tidy-up of a request. */
export const WRITEBACK_TEXT: Record<string, string> = {
  queued: 'Queued',
  skipped: 'Skipped',
  failed: 'Failed',
};

/** Text split on blank lines, so a long summary reads as paragraphs. */
export function memoryParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export type SummaryBlock = { type: 'paragraph'; text: string } | { type: 'list'; items: string[] };

const LIST_LINE = /^\s*(?:[-*•]|\d+[.)])\s+(.*\S)\s*$/;
// ICU breaks after "e.g. Foo": glue these back to the sentence they belong to.
const ABBREVIATION_END = /\b(?:e\.g|i\.e|vs|cf|Mr|Mrs|Ms|Dr|Prof)\.$/i;

/** One text split into sentences (language aware: 。 and . both end one; v0.1.2 does not). */
export function memorySentences(text: string, locale: string): string[] {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return [];
  const out: string[] = [];
  const parts = Array.from(
    new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(flat),
    (part) => part.segment.trim(),
  ).filter((part) => part !== '');
  for (const part of parts) {
    const last = out[out.length - 1];
    if (last !== undefined && ABBREVIATION_END.test(last)) out[out.length - 1] = `${last} ${part}`;
    else out.push(part);
  }
  return out;
}

/**
 * The summary text as what a person reads: the text's own blank-line paragraphs and list
 * lines are kept as they are; one plain block of three or more sentences becomes a list of
 * sentences (a wall of text is unreadable); one or two sentences stay a paragraph.
 */
export function memorySummaryBlocks(text: string, locale: string): SummaryBlock[] {
  const blocks: SummaryBlock[] = [];
  for (const paragraph of memoryParagraphs(text)) {
    let plain: string[] = [];
    let items: string[] = [];
    const flushPlain = (): void => {
      if (plain.length > 0) blocks.push({ type: 'paragraph', text: plain.join('\n') });
      plain = [];
    };
    const flushItems = (): void => {
      if (items.length > 0) blocks.push({ type: 'list', items });
      items = [];
    };
    for (const line of paragraph.split('\n')) {
      const marker = LIST_LINE.exec(line);
      if (marker?.[1]) {
        flushPlain();
        items.push(marker[1]);
      } else if (line.trim() !== '') {
        flushItems();
        plain.push(line.trim());
      }
    }
    flushPlain();
    flushItems();
  }
  const [only] = blocks;
  if (blocks.length === 1 && only?.type === 'paragraph') {
    const sentences = memorySentences(only.text, locale);
    if (sentences.length >= 3) return [{ type: 'list', items: sentences }];
  }
  return blocks;
}

/** The state of the background tidy-up: idle, working (n items), or stuck (n items). */
export function stuckOrBusy(queue: { pending: number; running: number; staleRunning: number }): {
  state: 'idle' | 'busy' | 'stuck';
  count: number;
} {
  if (queue.staleRunning > 0) return { state: 'stuck', count: queue.staleRunning };
  const open = queue.pending + queue.running;
  return open > 0 ? { state: 'busy', count: open } : { state: 'idle', count: 0 };
}
