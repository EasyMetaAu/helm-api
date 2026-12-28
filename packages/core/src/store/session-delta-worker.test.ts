import { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { splitSessionRequestJson } from "./session-delta.js";
import { createSessionDeltaWorker } from "./session-delta-worker.js";

const request = JSON.stringify({ input: ["文🌐".repeat(100_000), "last"] });
const head = splitSessionRequestJson(JSON.stringify({ input: ["文🌐".repeat(100_000)] }));
describe("session delta worker", () => {
  it("reuses a worker, preserves digests and returns only the suffix", async () => {
    const log = vi.fn();
    const worker = createSessionDeltaWorker(log);
    try {
      expect(await worker.split(request, head)).toEqual(splitSessionRequestJson(request, head));
      expect(await worker.split(request)).toEqual(splitSessionRequestJson(request));
      expect(worker.stats()).toMatchObject({
        session_worker_completed: 2,
        session_worker_fallbacks: 0,
      });
      await expect(worker.split("not json")).rejects.toThrow();
      expect(log).not.toHaveBeenCalled();
    } finally {
      await worker.close();
    }
    await expect(worker.split(request)).rejects.toThrow(/closed/);
  });
  it("recovers an exited worker's pure computation without replaying storage", async () => {
    const log = vi.fn();
    const worker = createSessionDeltaWorker(
      log,
      () => new Worker("process.exit(1)", { eval: true }),
    );
    try {
      expect(await worker.split(request, head)).toEqual(splitSessionRequestJson(request, head));
      expect(log).toHaveBeenCalledOnce();
      expect(worker.stats()).toMatchObject({
        session_worker_completed: 0,
        session_worker_fallbacks: 1,
      });
    } finally {
      await worker.close();
    }
  });
  it("cancels outstanding computation on forced shutdown without inline replay", async () => {
    const worker = createSessionDeltaWorker(
      vi.fn(),
      () => new Worker("setInterval(()=>{},1000)", { eval: true }),
    );
    const result = expect(worker.split(request)).rejects.toThrow(/closed/);
    await worker.close();
    await result;
  });
});
