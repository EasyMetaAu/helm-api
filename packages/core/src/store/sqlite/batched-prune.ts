import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { setImmediate, setTimeout } from "node:timers/promises";

export const SQLITE_PRUNE_BATCH_SIZE = 10;

interface PruneContext {
  pace: () => Promise<void>;
  signal?: AbortSignal;
}

// Sleeping a worker does not release a transaction. Only call at the existing
// boundaries *after* a batch commits. Foreground capture keeps its own cadence.
const pacing = new AsyncLocalStorage<PruneContext>();

export function toAbortError(signal?: AbortSignal, fallback = "Operation aborted"): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new DOMException(typeof reason === "string" ? reason : fallback, "AbortError");
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw toAbortError(signal);
}

async function sleepWithAbort(
  ms: number,
  sleep: (ms: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  if (!signal) {
    await sleep(ms);
    return;
  }
  if (sleep === setTimeout) {
    await setTimeout(ms, undefined, { signal });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(toAbortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    sleep(ms).then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function ioPressure(): number {
  if (process.platform !== "linux") return 0;
  try {
    const text = readFileSync("/proc/pressure/io", "utf8");
    return Number(text.match(/^full\s+avg10=([0-9.]+)/m)?.[1] ?? 0);
  } catch {
    // PSI is optional. Time-based throttling is still active without it.
    return 0;
  }
}

export function createPrunePacer(
  now = () => performance.now(),
  pressure = ioPressure,
  sleep: (ms: number) => Promise<void> = setTimeout,
  signal?: AbortSignal,
) {
  let start = now();
  let nextProbe = start;
  return async () => {
    throwIfAborted(signal);
    const at = now();
    const busy = at - start;
    if (busy < 4) {
      await setImmediate(undefined, signal ? { signal } : undefined);
      throwIfAborted(signal);
      return;
    }
    // SQLite's foreground busy handler sleeps between retries. setImmediate
    // alone can let a worker continually re-acquire the writer lock first.
    let delay = Math.min(1000, Math.ceil(busy * 3));
    if (at >= nextProbe) {
      nextProbe = at + 1000;
      if (pressure() >= 5) delay = 1000;
    }
    await sleepWithAbort(delay, sleep, signal);
    throwIfAborted(signal);
    start = now();
  };
}

export function pacedPrune<T>(
  work: () => Promise<T>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  const signal = options?.signal;
  return pacing.run(
    { pace: createPrunePacer(undefined, undefined, undefined, signal), signal },
    work,
  );
}

export const yieldToEventLoop = (): Promise<void> => {
  const ctx = pacing.getStore();
  if (!ctx) return setImmediate();
  throwIfAborted(ctx.signal);
  return ctx.pace();
};

export async function runBatchedPrune(
  deleteBatch: (limit: number) => number,
  yieldBatch: () => Promise<void> = yieldToEventLoop,
  batchSize: 1 | typeof SQLITE_PRUNE_BATCH_SIZE = SQLITE_PRUNE_BATCH_SIZE,
): Promise<number> {
  let deleted = 0;
  for (;;) {
    throwIfAborted(pacing.getStore()?.signal);
    const changes = deleteBatch(batchSize);
    deleted += changes;
    if (changes < batchSize) return deleted;
    await yieldBatch();
  }
}
