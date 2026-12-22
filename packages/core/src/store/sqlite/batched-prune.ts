import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { setImmediate, setTimeout } from "node:timers/promises";

export const SQLITE_PRUNE_BATCH_SIZE = 10;

// Sleeping a worker does not release a transaction. Only call at the existing
// boundaries *after* a batch commits. Foreground capture keeps its own cadence.
const pacing = new AsyncLocalStorage<() => Promise<void>>();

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
) {
  let start = now();
  let nextProbe = start;
  return async () => {
    const at = now();
    const busy = at - start;
    if (busy < 4) return setImmediate();
    // SQLite's foreground busy handler sleeps between retries. setImmediate
    // alone can let a worker continually re-acquire the writer lock first.
    let delay = Math.min(1000, Math.ceil(busy * 3));
    if (at >= nextProbe) {
      nextProbe = at + 1000;
      if (pressure() >= 5) delay = 1000;
    }
    await sleep(delay);
    start = now();
  };
}

export function pacedPrune<T>(work: () => Promise<T>): Promise<T> {
  return pacing.run(createPrunePacer(), work);
}

export const yieldToEventLoop = (): Promise<void> => pacing.getStore()?.() ?? setImmediate();

export async function runBatchedPrune(
  deleteBatch: (limit: number) => number,
  yieldBatch: () => Promise<void> = yieldToEventLoop,
  batchSize: 1 | typeof SQLITE_PRUNE_BATCH_SIZE = SQLITE_PRUNE_BATCH_SIZE,
): Promise<number> {
  let deleted = 0;
  for (;;) {
    const changes = deleteBatch(batchSize);
    deleted += changes;
    if (changes < batchSize) return deleted;
    await yieldBatch();
  }
}
