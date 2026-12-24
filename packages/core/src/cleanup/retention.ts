import type { RuntimeSettings } from "@helm/shared";
import type { StoredCleanupReport } from "./run-pass.js";
import { type CleanupSchedulerDeps, startCleanupScheduler } from "./scheduler.js";

type Completion = Pick<StoredCleanupReport, "finishedAtMs" | "ok">;
type Schedule = Pick<RuntimeSettings, "cleanup_enabled" | "cleanup_interval_hours">;
const MINUTE = 60_000;
const BACKOFF = 15 * MINUTE;

export function retentionDueAt(last: Completion | null, settings: Schedule, now: number): number {
  if (!last || !Number.isSafeInteger(last.finishedAtMs) || last.finishedAtMs > now) return 0;
  return last.finishedAtMs + (last.ok ? settings.cleanup_interval_hours * 3_600_000 : BACKOFF);
}

// A minute is both the startup grace period and the retry cadence under pressure.
// The ledger is authoritative across restarts. Remember a completed run here too
// because the worker's report write is best effort.
export function startRetentionScheduler(deps: {
  settings: () => Schedule;
  last: () => Promise<Completion | null>;
  healthy: () => Promise<boolean>;
  serialize: (work: () => Promise<void>) => Promise<void>;
  run: () => Promise<Completion>;
  log?: CleanupSchedulerDeps["log"];
}) {
  let stopped = false;
  let local: Completion | null = null;
  let retryAt = 0;
  const enabled = () => !stopped && deps.settings().cleanup_enabled;
  const timer = startCleanupScheduler({
    intervalMs: MINUTE,
    log: deps.log,
    runTick: async () => {
      if (!enabled() || Date.now() < retryAt) return;
      await deps.serialize(async () => {
        if (!enabled()) return;
        try {
          const persisted = await deps.last();
          const now = Date.now();
          const due = () =>
            Math.max(
              retentionDueAt(local, deps.settings(), now),
              retentionDueAt(persisted, deps.settings(), now),
            );
          if (now < due() || !(await deps.healthy()) || !enabled() || Date.now() < due()) return;
          local = await deps.run();
        } catch (error) {
          if (stopped && error instanceof Error && error.name === "AbortError") return;
          retryAt = Date.now() + BACKOFF;
          throw error;
        }
      });
    },
  });
  return {
    stop() {
      stopped = true;
      timer.stop();
    },
  };
}
