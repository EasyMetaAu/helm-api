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

  it('refreshes the loaded window in place, then continues at the next page', async () => {
    const slow = deferred<{ items: Row[]; total: number }>();
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 5 })
      .mockResolvedValueOnce({ items: rows('c', 'd'), total: 5 })
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: rows('d', 'e'), total: 6 });
    const { loader, states } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    const before = states.length;
    const pending = loader.refresh(4);
    expect(fetchPage).toHaveBeenLastCalledWith(1, 4, expect.anything());
    expect(states).toHaveLength(before);
    slow.resolve({ items: rows('new', 'a', 'b', 'c'), total: 6 });
    await pending;
    expect(states).toHaveLength(before + 1);
    expect(loader.state.items).toEqual(rows('new', 'a', 'b', 'c'));
    await loader.loadMore();
    expect(fetchPage).toHaveBeenLastCalledWith(3, 2, expect.anything());
    expect(loader.state.items).toEqual(rows('new', 'a', 'b', 'c', 'd', 'e'));
  });

  it('keeps the last result on refresh failure and retries even after the last page', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a'), total: 1 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [], total: 0 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.refresh(4);
    expect(loader.state).toMatchObject({ items: rows('a'), total: 1, error: true, loading: false });
    await loader.retry();
    expect(loader.state).toEqual({ items: [], total: 0, error: false, loading: false, done: true });
  });

  it('does not let a slow refresh replace a new filter or interrupt a first load', async () => {
    const slow = deferred<{ items: Row[]; total: number }>();
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('old'), total: 1 })
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: rows('filtered'), total: 1 });
    const { loader } = setup(fetchPage);
    const first = loader.reset();
    void loader.refresh(4);
    await first;
    const pending = loader.refresh(4);
    await loader.reset();
    slow.resolve({ items: rows('stale'), total: 1 });
    await pending;
    expect(loader.state.items).toEqual(rows('filtered'));
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it('keeps every page if a later refresh chunk fails and gives scrolling priority', async () => {
    const slow = deferred<{ items: Row[]; total: number }>();
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 6 })
      .mockResolvedValueOnce({ items: rows('c', 'd'), total: 6 })
      .mockResolvedValueOnce({ items: rows('new', 'a'), total: 7 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: rows('a', 'b'), total: 6 })
      .mockResolvedValueOnce({ items: rows('c', 'd'), total: 6 })
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ items: rows('e', 'f'), total: 6 });
    const { loader } = setup(fetchPage);
    await loader.reset();
    await loader.loadMore();
    await loader.refresh(2);
    expect(loader.state).toMatchObject({ error: true, total: 6, items: rows('a', 'b', 'c', 'd') });
    await loader.retry();
    expect(fetchPage).toHaveBeenLastCalledWith(2, 2, expect.anything());
    const pending = loader.refresh(2);
    await loader.loadMore();
    slow.resolve({ items: rows('stale'), total: 1 });
    await pending;
    expect(loader.state.items).toEqual(rows('a', 'b', 'c', 'd', 'e', 'f'));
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
