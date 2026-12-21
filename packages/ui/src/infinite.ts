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
  loadMore(): Promise<void>;
  /** Re-run the page that failed. */
  retry(): Promise<void>;
}

export function createPagedLoader<T>(opts: PagedLoaderOptions<T>): PagedLoader<T> {
  let state: PagedState<T> = { items: [], total: null, loading: false, error: false, done: false };
  let nextPage = 1;
  let generation = 0;
  let controller: AbortController | null = null;

  function set(patch: Partial<PagedState<T>>): void {
    state = { ...state, ...patch };
    opts.onChange?.(state);
  }

  async function run(): Promise<void> {
    const mine = generation;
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
      generation += 1;
      controller?.abort();
      nextPage = 1;
      state = { items: [], total: null, loading: false, error: false, done: false };
      return run();
    },
    loadMore() {
      if (state.loading || state.done || state.error) return Promise.resolve();
      return run();
    },
    retry() {
      if (state.loading || state.done || !state.error) return Promise.resolve();
      return run();
    },
  };
}
