import { describe, expect, it } from 'vitest';
import {
  IMPORTANCE_VALUES,
  INBOUND_TEXT,
  SKIP_REASON_TEXT,
  THREAD_SOURCE_TEXT,
  WRITEBACK_TEXT,
  hasUniformImportance,
  importanceLevel,
  memoryParagraphs,
  stuckOrBusy,
} from './memory.js';

describe('importanceLevel', () => {
  it('maps the stored 0-1 number to three words', () => {
    expect(importanceLevel(0)).toBe('low');
    expect(importanceLevel(0.2)).toBe('low');
    expect(importanceLevel(0.34)).toBe('low');
    expect(importanceLevel(0.35)).toBe('normal');
    expect(importanceLevel(0.5)).toBe('normal');
    expect(importanceLevel(0.65)).toBe('normal');
    expect(importanceLevel(0.66)).toBe('high');
    expect(importanceLevel(1)).toBe('high');
  });

  it('writes a level back as one of three fixed numbers', () => {
    expect(IMPORTANCE_VALUES).toEqual({ low: 0.2, normal: 0.5, high: 0.8 });
  });
});

describe('hasUniformImportance', () => {
  it('is true when every row has the same level, even if the numbers differ a little', () => {
    expect(hasUniformImportance([{ importance: 0.5 }, { importance: 0.6 }, { importance: 0.4 }])).toBe(
      true,
    );
  });
  it('is false as soon as two levels appear', () => {
    expect(hasUniformImportance([{ importance: 0.5 }, { importance: 0.9 }])).toBe(false);
  });
  it('is true for no rows (nothing to compare, so the column is not worth its room)', () => {
    expect(hasUniformImportance([])).toBe(true);
  });
});

describe('the English text the apps translate', () => {
  it('has a plain sentence for every skip reason the gateway emits, none of them a raw key', () => {
    expect(Object.keys(SKIP_REASON_TEXT).sort()).toEqual([
      'disabled',
      'inject_unavailable',
      'load_failed',
      'no_relevant_evidence',
      'no_thread',
      'observe_only',
      'suppressed',
    ]);
    for (const [reason, text] of Object.entries(SKIP_REASON_TEXT)) {
      expect(text, reason).not.toMatch(/_/);
      expect(text, reason).not.toBe(reason);
    }
    expect(SKIP_REASON_TEXT.disabled).toBe('Memory is not turned on for this key');
  });

  it('names where the conversation id came from, for every source the gateway emits', () => {
    expect(THREAD_SOURCE_TEXT.header).toBe('x-thread-id request header');
    expect(THREAD_SOURCE_TEXT['thread-id']).toBe('x-thread-id request header');
    for (const source of [
      'metadata_thread_id',
      'session_key',
      'session-id',
      'prompt_cache_key',
      'metadata_user_id',
      'metadata.user_id.session_id',
    ]) {
      expect(THREAD_SOURCE_TEXT[source], source).toBe('Detected automatically');
    }
  });

  it('words every recording and background-job status', () => {
    expect(Object.keys(INBOUND_TEXT).sort()).toEqual(['failed', 'queued', 'skipped', 'stored']);
    expect(Object.keys(WRITEBACK_TEXT).sort()).toEqual(['failed', 'queued', 'skipped']);
  });
});

describe('memoryParagraphs', () => {
  it('splits on blank lines and drops empty pieces', () => {
    expect(memoryParagraphs('One.\n\nTwo.\n\n\nThree.\n')).toEqual(['One.', 'Two.', 'Three.']);
    expect(memoryParagraphs('   ')).toEqual([]);
  });
});

describe('stuckOrBusy', () => {
  const queue = (o: Partial<{ pending: number; running: number; staleRunning: number }>) => ({
    pending: 0,
    running: 0,
    staleRunning: 0,
    ...o,
  });
  it('is idle when nothing is open', () => {
    expect(stuckOrBusy(queue({}))).toEqual({ state: 'idle', count: 0 });
  });
  it('counts pending and running as work in progress', () => {
    expect(stuckOrBusy(queue({ pending: 3, running: 1 }))).toEqual({ state: 'busy', count: 4 });
  });
  it('reports stale jobs as stuck, with the stuck count, ahead of busy', () => {
    expect(stuckOrBusy(queue({ pending: 3, running: 2, staleRunning: 2 }))).toEqual({
      state: 'stuck',
      count: 2,
    });
  });
});
