import { describe, expect, it, vi } from 'vitest';
import { neighborRequestArgs } from './request-neighbors.js';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

describe('neighborRequestArgs', () => {
  it('replays every filter of the requests list and reads it from the first batch', () => {
    const args = neighborRequestArgs(
      {
        kind: 'requests',
        search: new URLSearchParams(
          'status=error&decided_by=eval&lane=premium&model=gpt&key_id=k1&session_ref=s1&range=all',
        ),
      },
      NOW,
    );
    // The list loads by scrolling: no page in its URL, the row is searched for from the top.
    expect(args.startPage).toBe(1);
    expect(args.query).toEqual({
      pageSize: 50,
      status: 'error',
      decidedBy: 'eval',
      lane: 'premium',
      model: 'gpt',
      keyId: 'k1',
      sessionRef: 's1',
      start: undefined,
      end: undefined,
    });
  });

  it('ignores page and pageSize on an old list link', () => {
    const args = neighborRequestArgs(
      { kind: 'requests', search: new URLSearchParams('status=error&page=3&pageSize=25') },
      NOW,
    );
    expect(args.startPage).toBe(1);
    expect(args.query.pageSize).toBe(50);
    expect(args.query.status).toBe('error');
    expect(args.query).not.toHaveProperty('page');
  });

  it('resolves the date window the same way the list does', () => {
    const week = neighborRequestArgs(
      { kind: 'requests', search: new URLSearchParams('range=7d') },
      NOW,
    );
    expect(week.query.start).toBe(NOW - 7 * 86_400_000);
    const custom = neighborRequestArgs(
      { kind: 'requests', search: new URLSearchParams('start=2026-12-01&end=2026-12-02') },
      NOW,
    );
    expect(custom.query.start).toBe(new Date('2026-12-01T00:00:00').getTime());
    expect(custom.query.end).toBe(new Date('2026-12-03T00:00:00').getTime());
    const defaults = neighborRequestArgs(
      { kind: 'requests', search: new URLSearchParams('') },
      NOW,
    );
    expect(defaults.startPage).toBe(1);
    expect(defaults.query.pageSize).toBe(50);
    const midnight = new Date(NOW);
    midnight.setHours(0, 0, 0, 0);
    expect(defaults.query.start).toBe(midnight.getTime());
  });

  it('uses the key detail list: this key only, 25 rows a page, its own window', () => {
    const args = neighborRequestArgs(
      { kind: 'key', keyId: 'k9', search: new URLSearchParams('range=all&page=2') },
      NOW,
    );
    expect(args.startPage).toBe(2);
    expect(args.query).toMatchObject({ keyId: 'k9', pageSize: 25, start: 0, end: NOW });
  });
});
