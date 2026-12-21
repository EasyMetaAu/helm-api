import { describe, expect, it, vi } from 'vitest';
import { createPagedLoader, type PagedState } from './infinite.js';

type Row = { id: string };
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(fetchPage: Parameters<typeof createPagedLoader<Row>>[0]['fetchPage']) {
  const states: PagedState<Row>[] = [];
  const loader = createPagedLoader<Row>({
    pageSize: 2,
    key: (r) => r.id,
    fetchPage,
    onChange: (s) => states.push(s),
  });
  return { loader, states };
}

describe('createPagedLoader', () => {
  it('loads page 1 on reset and reports the total', async () => {
    const fetchPage = vi.fn().mockResolvedValue({ items: rows('a', 'b'), total: 5 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    expect(fetchPage).toHaveBeenCalledWith(1, 2, expect.anything());
    expect(loader.state.items.map((r) => r.id)).toEqual(['a', 'b']);
    expect(loader.state.total).toBe(5);
    expect(loader.state.done).toBe(false);
    expect(loader.state.loading).toBe(false);
  });

  it('appends the next page on loadMore and ends once every row is loaded', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 3 })
      .mockResolvedValueOnce({ items: rows('c'), total: 3 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    expect(fetchPage).toHaveBeenLastCalledWith(2, 2, expect.anything());
    expect(loader.state.items.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(loader.state.done).toBe(true);
    await loader.loadMore();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('ends on an empty page even when the total over-reports', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 10 })
      .mockResolvedValueOnce({ items: [], total: 10 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    expect(loader.state.done).toBe(true);
  });

  it('does not start a second fetch while one is in flight', async () => {
    const first = deferred<{ items: Row[]; total: number }>();
    const fetchPage = vi.fn().mockReturnValueOnce(first.promise);
    const { loader } = setup(fetchPage);
    const pending = loader.reset();
    void loader.loadMore();
    void loader.loadMore();
    expect(fetchPage).toHaveBeenCalledTimes(1);
    first.resolve({ items: rows('a'), total: 1 });
    await pending;
  });

  it('keeps loaded rows on error, stops auto-loading, and resumes on retry', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 4 })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ items: rows('c', 'd'), total: 4 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    expect(loader.state.error).toBe(true);
    expect(loader.state.items).toHaveLength(2);
    // A sentinel firing again must NOT hammer a failing endpoint.
    await loader.loadMore();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    await loader.retry();
    expect(loader.state.error).toBe(false);
    expect(loader.state.items.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(fetchPage).toHaveBeenLastCalledWith(2, 2, expect.anything());
  });

  it('drops rows already shown when live data shifts a page boundary', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('b', 'c'), total: 4 })
      .mockResolvedValueOnce({ items: rows('c', 'd'), total: 4 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    expect(loader.state.items.map((r) => r.id)).toEqual(['b', 'c', 'd']);
  });

  it('ignores a response that belongs to a superseded reset', async () => {
    const slow = deferred<{ items: Row[]; total: number }>();
    const fetchPage = vi
      .fn()
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: rows('new'), total: 1 });
    const { loader } = setup(fetchPage);
    const stale = loader.reset();
    await loader.reset();
    slow.resolve({ items: rows('old'), total: 1 });
    await stale;
    expect(loader.state.items.map((r) => r.id)).toEqual(['new']);
  });

  it('aborts the in-flight request when reset supersedes it', async () => {
    let seen: AbortSignal | undefined;
    const fetchPage = vi
      .fn()
      .mockImplementationOnce((_p: number, _s: number, signal: AbortSignal) => {
        seen = signal;
        return new Promise(() => {});
      });
    fetchPage.mockResolvedValueOnce({ items: [], total: 0 });
    const { loader } = setup(fetchPage);
    void loader.reset();
    await loader.reset();
    expect(seen?.aborted).toBe(true);
  });
});
