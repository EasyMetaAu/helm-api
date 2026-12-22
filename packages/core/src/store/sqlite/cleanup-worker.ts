import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { RuntimeSettings } from "@helm/shared";
import type { CleanupTrigger, StoredCleanupReport } from "../../cleanup/run-pass.js";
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
type Result = StoredCleanupReport | number | StorageStats;
type Log = (line: string, meta?: Record<string, unknown>) => void;
export type CleanupWorkerMessage =
  | { kind: "log"; line: string; meta?: Record<string, unknown> }
  | { kind: "done"; result: Result };

export async function runSqliteCleanupWorker(
  input: SqliteCleanupInput,
  log: Log,
): Promise<StoredCleanupReport> {
  const result = await runWorker(input, log);
  if (typeof result === "number" || !("runId" in result))
    throw new Error("SQLite cleanup report missing");
  return result;
}

export async function recoverSqliteSessionPrune(input: SessionPruneInput): Promise<number> {
  const result = await runWorker(input);
  if (typeof result !== "number") throw new Error("SQLite session prune result missing");
  return result;
}

export async function readSqliteStorage(input: StorageInput): Promise<StorageStats> {
  const result = await runWorker(input);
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
): Promise<Result> {
  const worker = startSqliteWorker("cleanup-entry", input);
  return new Promise((resolve, reject) => {
    let result: Result | undefined;
    worker.on("message", (msg: CleanupWorkerMessage) => {
      if (msg.kind === "log") log?.(msg.line, msg.meta);
      else result = msg.result;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0 && result !== undefined) resolve(result);
      else reject(new Error(`SQLite cleanup worker exited without completing (code ${code})`));
    });
  });
}
