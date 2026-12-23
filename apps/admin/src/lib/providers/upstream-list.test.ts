import { describe, expect, it } from 'vitest';
import { splitIdleRows, upstreamColumnsInUse, type UpstreamListRow } from './upstream-list';

const row = (over: Partial<UpstreamListRow> & { id: string }): UpstreamListRow => ({
  statusGroup: 'ok',
  tokens: 0,
  requests: 0,
  costUsd: null,
  windows: 0,
  ...over,
});

describe('upstream usage list', () => {
  it('lists an account that has quota, usage or something to act on, and sets the rest aside', () => {
    const rows = [
      row({ id: 'idle' }),
      row({ id: 'quota', windows: 1 }),
      row({ id: 'tokens', tokens: 5 }),
      row({ id: 'calls', requests: 1 }),
      row({ id: 'cost', costUsd: 0.01 }),
      row({ id: 'reconnect', statusGroup: 'attention' }),
      row({ id: 'paused', statusGroup: 'paused' }),
    ];
    const { listed, idle } = splitIdleRows(rows, false);
    expect(listed.map((r) => r.id)).toEqual(['quota', 'tokens', 'calls', 'cost', 'reconnect']);
    expect(idle.map((r) => r.id)).toEqual(['idle', 'paused']);
  });

  it('lists every account when asked to, and still reports how many have no usage', () => {
    const rows = [row({ id: 'idle' }), row({ id: 'busy', tokens: 1 })];
    const { listed, idle } = splitIdleRows(rows, true);
    expect(listed.map((r) => r.id)).toEqual(['idle', 'busy']);
    expect(idle.map((r) => r.id)).toEqual(['idle']);
  });

  it('keeps an account that needs attention listed even with nothing to show', () => {
    const { listed, idle } = splitIdleRows([row({ id: 'bad', statusGroup: 'attention' })], false);
    expect(listed).toHaveLength(1);
    expect(idle).toHaveLength(0);
  });

  it('draws only the columns that have a value in some listed row', () => {
    expect(upstreamColumnsInUse([row({ id: 'a', windows: 1 })])).toEqual({
      usage: false,
      quota: true,
    });
    expect(upstreamColumnsInUse([row({ id: 'a', tokens: 3 })])).toEqual({
      usage: true,
      quota: false,
    });
    expect(upstreamColumnsInUse([row({ id: 'a', statusGroup: 'attention' })])).toEqual({
      usage: false,
      quota: false,
    });
  });
});
