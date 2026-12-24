import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRetentionScheduler } from "./retention.js";

describe("durable retention schedule", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const hour = 3600000;
  const setup = (age: number | null) => {
    let last = age === null ? null : { finishedAtMs: Date.now() - age, ok: true };
    const settings = { cleanup_enabled: true, cleanup_interval_hours: 6 };
    const healthy = vi.fn(async () => true);
    const run = vi.fn(async () => {
      last = { finishedAtMs: Date.now(), ok: true };
      return last;
    });
    const scheduler = startRetentionScheduler({
      settings: () => settings,
      last: async () => last,
      healthy,
      run,
      serialize: async (fn: () => Promise<void>) => fn(),
    });
    return {
      scheduler,
      run,
      healthy,
      settings,
      manual: () => {
        last = { finishedAtMs: Date.now(), ok: true };
      },
    };
  };
  it("catches up a missed run after startup, with a grace period", async () => {
    const { scheduler, run } = setup(36 * hour);
    await vi.advanceTimersByTimeAsync(59000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(6 * hour);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });
  it("honors manual completion, live interval and master switch without resetting the timer", async () => {
    const { scheduler, run, manual, settings } = setup(5 * hour);
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).not.toHaveBeenCalled();
    manual();
    settings.cleanup_interval_hours = 1;
    settings.cleanup_enabled = false;
    await vi.advanceTimersByTimeAsync(2 * hour);
    expect(run).not.toHaveBeenCalled();
    settings.cleanup_enabled = true;
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toHaveBeenCalledOnce();
    scheduler.stop();
  });
  it("rechecks pressure and disabled settings inside the queue, then backs off on thrown errors", async () => {
    const { scheduler, run, settings, healthy } = setup(null);
    healthy.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      settings.cleanup_enabled = false;
      return true;
    });
    await vi.advanceTimersByTimeAsync(120000);
    expect(run).not.toHaveBeenCalled();
    settings.cleanup_enabled = true;
    run.mockRejectedValueOnce(new Error("disk busy"));
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(14 * 60000);
    expect(run).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });
  it("does not repeat if persisting the report failed and halts queued work after stop", async () => {
    let release: () => void = () => {};
    const run = vi.fn(async () => ({ ok: true, finishedAtMs: Date.now() }));
    const h = startRetentionScheduler({
      settings: () => ({ cleanup_enabled: true, cleanup_interval_hours: 6 }),
      last: async () => null,
      healthy: async () => true,
      run,
      serialize: async (fn: () => Promise<void>) => {
        if (run.mock.calls.length)
          await new Promise<void>((r) => {
            release = r;
          });
        await fn();
      },
    });
    await vi.advanceTimersByTimeAsync(2 * hour);
    expect(run).toHaveBeenCalledOnce();
    h.stop();
    release();
    await vi.advanceTimersByTimeAsync(6 * hour);
    expect(run).toHaveBeenCalledOnce();
  });
  it("silently absorbs an aborted in-flight run after stop without logging failure", async () => {
    let rejectRun: (err: Error) => void = () => {};
    const log = vi.fn();
    const run = vi.fn(
      () =>
        new Promise<{ ok: boolean; finishedAtMs: number }>((_, reject) => {
          rejectRun = reject;
        }),
    );
    const h = startRetentionScheduler({
      settings: () => ({ cleanup_enabled: true, cleanup_interval_hours: 6 }),
      last: async () => null,
      healthy: async () => true,
      run,
      serialize: async (fn: () => Promise<void>) => fn(),
      log,
    });
    await vi.advanceTimersByTimeAsync(60000);
    expect(run).toHaveBeenCalledOnce();
    h.stop();
    rejectRun(new DOMException("gateway shutting down", "AbortError"));
    await Promise.resolve();
    await Promise.resolve();
    expect(log).not.toHaveBeenCalledWith(
      "warn",
      "cleanup.scheduler_tick_failed",
      expect.anything(),
    );
  });
});
