import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { RuntimeSettings } from "@helm/shared";
import type { CleanupTrigger, StoredCleanupReport } from "../../cleanup/run-pass.js";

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
}

type Log = (line: string, meta?: Record<string, unknown>) => void;
export type CleanupWorkerMessage =
  | { kind: "log"; line: string; meta?: Record<string, unknown> }
  | { kind: "done"; result: StoredCleanupReport | number };

export async function runSqliteCleanupWorker(
  input: SqliteCleanupInput,
  log: Log,
): Promise<StoredCleanupReport> {
  const result = await runWorker(input, log);
  if (typeof result === "number") throw new Error("SQLite cleanup report missing");
  return result;
}

export async function recoverSqliteSessionPrune(input: SessionPruneInput): Promise<number> {
  const result = await runWorker(input);
  if (typeof result !== "number") throw new Error("SQLite session prune result missing");
  return result;
}

function runWorker(
  input: SqliteCleanupInput | SessionPruneInput,
  log?: Log,
): Promise<StoredCleanupReport | number> {
  const source = import.meta.url.endsWith(".ts");
  const entry = new URL(source ? "./cleanup-entry.ts" : "./cleanup-entry.js", import.meta.url);
  // TSC emits a native ESM entry for production. Source runs use the workspace TS loader.
  const worker = source
    ? new Worker(
        new URL(
          `data:text/javascript,${encodeURIComponent(
            `import api from ${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)}; api.register(); await import(${JSON.stringify(entry.href)});`,
          )}`,
        ),
        { workerData: input, execArgv: ["--conditions=development"] },
      )
    : new Worker(entry, { workerData: input });
  return new Promise((resolve, reject) => {
    let result: StoredCleanupReport | number | undefined;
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
