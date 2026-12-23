// Framework-free paging state for "load more as you scroll" lists. The caller supplies
// `fetchPage(page, pageSize, signal)` (numbered pages, like the gateway's list APIs) and
// renders `state`; `onChange` fires after every state change so a Svelte component can
// copy the snapshot into `$state`.
//
// Rules that keep a live list honest:
//  - Only one fetch runs at a time; `loadMore` while loading or finished is a no-op.
//  - After an error the loader stops by itself (a visible sentinel must not hammer a
//    failing endpoint); only `retry` resumes, from the page that failed.
//  - New rows arriving at the top shift later pages, so a row already shown is dropped
//    when the next page repeats it (`key`).
//  - `reset` supersedes whatever is in flight: its request is aborted and its late
//    response is ignored.

export interface PagedState<T> {
  items: T[];
  /** Server-reported size of the whole filtered list, or null before the first page. */
  total: number | null;
  loading: boolean;
  error: boolean;
  /** Every row is loaded; nothing more to fetch. */
  done: boolean;
}

export interface PagedLoaderOptions<T> {
  pageSize: number;
  fetchPage: (
    page: number,
    pageSize: number,
    signal: AbortSignal,
  ) => Promise<{ items: T[]; total: number }>;
  /** Identity of a row, used to drop repeats across pages. */
  key: (item: T) => string;
  onChange?: (state: PagedState<T>) => void;
}

export interface PagedLoader<T> {
  readonly state: PagedState<T>;
  /** Forget everything and load page 1. */
  reset(): Promise<void>;
  /** Refresh the same filters without publishing an intermediate loading state. */
  refresh(maxPageSize: number): Promise<void>;
  loadMore(): Promise<void>;
  /** Re-run the page that failed. */
  retry(): Promise<void>;
}

// Re-read the visible prefix in the fewest API pages the endpoint allows. Do not
// publish a partial result if a later page fails or a new filter takes over.
export async function readPageWindow<T>(
  size: number,
  maxPageSize: number,
  fetchPage: (page: number, pageSize: number) => Promise<{ items: T[]; total: number }>,
  key: (item: T) => string,
): Promise<{ items: T[]; total: number }> {
  const pageSize = Math.min(size, maxPageSize);
  const byId = new Map<string, T>();
  for (let page = 1; ; page++) {
    const { items, total } = await fetchPage(page, pageSize);
    for (const item of items) byId.set(key(item), item);
    if (items.length < pageSize || page * pageSize >= Math.min(total, size)) {
      return { items: Array.from(byId.values()).slice(0, size), total };
    }
  }
}

export function createPagedLoader<T>(opts: PagedLoaderOptions<T>): PagedLoader<T> {
  let state: PagedState<T> = { items: [], total: null, loading: false, error: false, done: false };
  let nextPage = 1;
  let generation = 0;
  let controller: AbortController | null = null;
  let failedRefresh: number | null = null;
  let refreshing = false;

  function set(patch: Partial<PagedState<T>>): void {
    state = { ...state, ...patch };
    opts.onChange?.(state);
  }

  async function refresh(maxPageSize: number): Promise<void> {
    if (state.loading || refreshing) return;
    const mine = ++generation;
    controller = new AbortController();
    const { signal } = controller;
    refreshing = true;
    try {
      const size = Math.max(1, nextPage - 1) * opts.pageSize;
      const { items, total } = await readPageWindow(
        size,
        maxPageSize,
        (page, limit) => {
          signal.throwIfAborted();
          return opts.fetchPage(page, limit, signal);
        },
        opts.key,
      );
      if (generation !== mine) return;
      nextPage = Math.ceil(items.length / opts.pageSize) + 1;
      failedRefresh = null;
      set({ items, total, error: false, done: items.length >= total });
    } catch {
      if (generation !== mine) return;
      failedRefresh = maxPageSize;
      set({ error: true });
    } finally {
      if (generation === mine) refreshing = false;
    }
  }

  async function run(): Promise<void> {
    // Scrolling and filter changes take priority over a background refresh.
    const mine = ++generation;
    controller?.abort();
    refreshing = false;
    failedRefresh = null;
    controller = new AbortController();
    set({ loading: true, error: false });
    try {
      const page = await opts.fetchPage(nextPage, opts.pageSize, controller.signal);
      if (mine !== generation) return;
      const seen = new Set(state.items.map(opts.key));
      const fresh = page.items.filter((item) => !seen.has(opts.key(item)));
      const items = [...state.items, ...fresh];
      nextPage += 1;
      set({
        items,
        total: page.total,
        loading: false,
        done: page.items.length === 0 || items.length >= page.total,
      });
    } catch {
      if (mine !== generation) return;
      set({ loading: false, error: true });
    }
  }

  return {
    get state() {
      return state;
    },
    reset() {
      nextPage = 1;
      state = { items: [], total: null, loading: false, error: false, done: false };
      return run();
    },
    refresh,
    loadMore() {
      if (state.loading || state.done || state.error) return Promise.resolve();
      return run();
    },
    retry() {
      if (failedRefresh !== null) return refresh(failedRefresh);
      if (state.loading || state.done || !state.error) return Promise.resolve();
      return run();
    },
  };
}
