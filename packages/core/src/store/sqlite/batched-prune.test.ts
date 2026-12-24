import { describe, expect, it, vi } from "vitest";
import { runBatchedPrune, SQLITE_PRUNE_BATCH_SIZE } from "./batched-prune.js";

describe("runBatchedPrune", () => {
  it("keeps deleting in small batches and yields between full batches", async () => {
    const batches = [SQLITE_PRUNE_BATCH_SIZE, SQLITE_PRUNE_BATCH_SIZE, 3];
    const deleteBatch = vi.fn(() => batches.shift() ?? 0);
    const yieldToEventLoop = vi.fn(async () => {});

    await expect(runBatchedPrune(deleteBatch, yieldToEventLoop)).resolves.toBe(
      SQLITE_PRUNE_BATCH_SIZE * 2 + 3,
    );
    expect(deleteBatch).toHaveBeenCalledTimes(3);
    expect(deleteBatch).toHaveBeenNthCalledWith(1, SQLITE_PRUNE_BATCH_SIZE);
    expect(deleteBatch).toHaveBeenNthCalledWith(2, SQLITE_PRUNE_BATCH_SIZE);
    expect(deleteBatch).toHaveBeenNthCalledWith(3, SQLITE_PRUNE_BATCH_SIZE);
    expect(yieldToEventLoop).toHaveBeenCalledTimes(2);
  });
});

it("hands the write lock back between individual large bodies", async () => {
  const batches = [1, 1, 1, 0];
  const remove = vi.fn(() => batches.shift() ?? 0);
  const pause = vi.fn(async () => {});
  expect(await runBatchedPrune(remove, pause, 1)).toBe(3);
  expect(remove.mock.calls).toEqual([[1], [1], [1], [1]]);
  expect(pause).toHaveBeenCalledTimes(3);
});

it("paces cleanup outside transactions, discounts time asleep and defers under I/O pressure", async () => {
  const { createPrunePacer } = await import("./batched-prune.js");
  let time = 0;
  const waits: number[] = [];
  let pressure = 0;
  const pace = createPrunePacer(
    () => time,
    () => pressure,
    async (ms) => {
      waits.push(ms);
      time += ms;
    },
  );
  time += 1;
  await pace();
  expect(waits).toEqual([]);
  time += 4;
  await pace();
  expect(waits).toEqual([15]);
  await pace();
  expect(waits).toEqual([15]);
  time += 1002;
  pressure = 17;
  await pace();
  expect(waits.at(-1)).toBe(1000);
  pressure = 0;
  time += 20;
  await pace();
  expect(waits.at(-1)).toBe(60);
});

it("aborts paced prune promptly between batches and interrupts pending sleeps", async () => {
  const { createPrunePacer, pacedPrune } = await import("./batched-prune.js");
  const controller = new AbortController();
  let time = 0;
  const pace = createPrunePacer(
    () => time,
    () => 0,
    async () => new Promise<void>(() => {}),
    controller.signal,
  );
  time += 100;
  const pendingSleep = pace();
  controller.abort(new DOMException("shutting down", "AbortError"));
  await expect(pendingSleep).rejects.toMatchObject({ name: "AbortError" });

  const batchController = new AbortController();
  let runs = 0;
  await expect(
    pacedPrune(
      () =>
        runBatchedPrune(() => {
          runs += 1;
          if (runs === 2) batchController.abort();
          return SQLITE_PRUNE_BATCH_SIZE;
        }),
      { signal: batchController.signal },
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(runs).toBe(2);
});
