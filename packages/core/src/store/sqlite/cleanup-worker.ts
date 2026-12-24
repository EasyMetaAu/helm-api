import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { RuntimeSettings } from "@helm/shared";
import type { CleanupTrigger, StoredCleanupReport } from "../../cleanup/run-pass.js";
import { toAbortError } from "./batched-prune.js";
import type { StorageStats } from "./storage-pressure.js";

export interface SqliteCleanupInput {
  databasePath: string;
  archiveDir: string;
  settings: RuntimeSettings;
  trigger: CleanupTrigger;
  runId: string;
}

export interface SessionPruneInput {
  databasePath: string;
  sessionRef: string;
  sessionLimitBytes?: number;
}

export interface StorageInput {
  databasePath: string;
  cutoff: number;
  sessionLimitBytes: number;
}

export interface CleanupWorkerOptions {
  signal?: AbortSignal;
  // Cooperative cancel grace window before falling back to worker.terminate().
  terminateGraceMs?: number;
}

export type CleanupWorkerControlMessage = { kind: "cancel" };

type Result = StoredCleanupReport | number | StorageStats;
type Log = (line: string, meta?: Record<string, unknown>) => void;
export type CleanupWorkerMessage =
  | { kind: "log"; line: string; meta?: Record<string, unknown> }
  | { kind: "aborted" }
  | { kind: "done"; result: Result };

const DEFAULT_TERMINATE_GRACE_MS = 5_000;

export async function runSqliteCleanupWorker(
  input: SqliteCleanupInput,
  log: Log,
  options?: CleanupWorkerOptions,
): Promise<StoredCleanupReport> {
  const result = await runWorker(input, log, options);
  if (typeof result === "number" || !("runId" in result))
    throw new Error("SQLite cleanup report missing");
  return result;
}

export async function recoverSqliteSessionPrune(
  input: SessionPruneInput,
  options?: CleanupWorkerOptions,
): Promise<number> {
  const result = await runWorker(input, undefined, options);
  if (typeof result !== "number") throw new Error("SQLite session prune result missing");
  return result;
}

export async function readSqliteStorage(
  input: StorageInput,
  options?: CleanupWorkerOptions,
): Promise<StorageStats> {
  const result = await runWorker(input, undefined, options);
  if (typeof result === "number" || !("sessionCount" in result))
    throw new Error("SQLite storage report missing");
  return result;
}
export function startSqliteWorker(
  name: "cleanup-entry" | "telemetry-reader-entry",
  input: unknown,
) {
  const source = import.meta.url.endsWith(".ts");
  const entry = new URL(`./${name}.${source ? "ts" : "js"}`, import.meta.url);
  // TSC emits a native ESM entry for production. Source runs use the workspace TS loader.
  return source
    ? new Worker(
        new URL(
          `data:text/javascript,${encodeURIComponent(
            `import api from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)}; api.register(); await import(${JSON.stringify(entry.href)});`,
          )}`,
        ),
        { workerData: input, execArgv: ["--conditions=development"] },
      )
    : new Worker(entry, { workerData: input });
}
function runWorker(
  input: SqliteCleanupInput | SessionPruneInput | StorageInput,
  log?: Log,
  options?: CleanupWorkerOptions,
): Promise<Result> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(toAbortError(signal, "SQLite cleanup aborted"));
  }
  const worker = startSqliteWorker("cleanup-entry", input);
  return new Promise((resolve, reject) => {
    let result: Result | undefined;
    let aborted = false;
    let settled = false;
    let terminateTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (terminateTimer !== undefined) {
        clearTimeout(terminateTimer);
        terminateTimer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const finishResolve = (value: Result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      aborted = true;
      try {
        worker.postMessage({ kind: "cancel" } satisfies CleanupWorkerControlMessage);
      } catch {
        // Worker may already be exiting.
      }
      const graceMs =
        options?.terminateGraceMs !== undefined && Number.isFinite(options.terminateGraceMs)
          ? Math.max(0, options.terminateGraceMs)
          : DEFAULT_TERMINATE_GRACE_MS;
      terminateTimer = setTimeout(() => {
        void worker.terminate();
      }, graceMs);
      terminateTimer.unref?.();
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    worker.on("message", (msg: CleanupWorkerMessage) => {
      if (msg.kind === "log") log?.(msg.line, msg.meta);
      else if (msg.kind === "aborted") aborted = true;
      else result = msg.result;
    });
    worker.once("error", (err) => {
      finishReject(aborted ? toAbortError(signal, "SQLite cleanup aborted") : err);
    });
    worker.once("exit", (code) => {
      if (aborted) {
        finishReject(toAbortError(signal, "SQLite cleanup aborted"));
      } else if (code === 0 && result !== undefined) {
        finishResolve(result);
      } else {
        finishReject(new Error(`SQLite cleanup worker exited without completing (code ${code})`));
      }
    });
  });
}
