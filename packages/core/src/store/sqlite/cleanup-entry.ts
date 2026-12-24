import { parentPort, workerData } from "node:worker_threads";
import { LocalVolumeSink } from "../../cleanup/archive/local-volume-sink.js";
import { runCleanupPass } from "../../cleanup/run-pass.js";
import { isAbortError, pacedPrune } from "./batched-prune.js";
import type {
  CleanupWorkerControlMessage,
  CleanupWorkerMessage,
  SessionPruneInput,
  SqliteCleanupInput,
  StorageInput,
} from "./cleanup-worker.js";
import { SqliteConfigStore } from "./config-store.js";
import { SqliteMemoryStore } from "./memory-store.js";
import { openMaintenanceDb } from "./migrate.js";
import { SqliteOAuthUsageStore } from "./oauth-usage.js";
import { readStorageStats } from "./storage-pressure.js";
import { SqliteTelemetryStore } from "./telemetry.js";

if (!parentPort) throw new Error("SQLite cleanup requires a worker");
const port = parentPort;
const send = (msg: CleanupWorkerMessage) => port.postMessage(msg);
const controller = new AbortController();
port.on("message", (msg: CleanupWorkerControlMessage) => {
  if (msg?.kind === "cancel") {
    controller.abort(new DOMException("SQLite cleanup aborted", "AbortError"));
  }
});

const input: SqliteCleanupInput | SessionPruneInput | StorageInput = workerData;
const db = openMaintenanceDb(input.databasePath);
try {
  const telemetry = new SqliteTelemetryStore(
    db,
    undefined,
    undefined,
    "sessionLimitBytes" in input ? input.sessionLimitBytes : undefined,
  );
  send({ kind: "log", line: "cleanup.worker.started" });
  let result: Extract<CleanupWorkerMessage, { kind: "done" }>["result"];
  if ("cutoff" in input) {
    db.$sqlite.pragma("query_only = ON");
    result = await readStorageStats(db.$sqlite, input.cutoff, input.sessionLimitBytes);
  } else if ("sessionRef" in input) {
    if (input.sessionLimitBytes === undefined) {
      result = await pacedPrune(() => telemetry.finishClaimedSessionPrune(input.sessionRef), {
        signal: controller.signal,
      });
    } else {
      await pacedPrune(() => telemetry.trimSessionHistory(input.sessionRef), {
        signal: controller.signal,
      });
      result = 0;
    }
  } else {
    result = await pacedPrune(
      () =>
        runCleanupPass({
          ...input,
          telemetry,
          memory: new SqliteMemoryStore(db),
          oauthUsage: new SqliteOAuthUsageStore(db),
          config: new SqliteConfigStore(db),
          archiveSink: new LocalVolumeSink(input.archiveDir),
          now: Date.now,
          signal: controller.signal,
          log: (line, meta) =>
            send({ kind: "log", line, meta: meta as Record<string, unknown> | undefined }),
        }),
      { signal: controller.signal },
    );
  }
  send({ kind: "done", result });
} catch (error) {
  if (controller.signal.aborted || isAbortError(error)) {
    send({ kind: "aborted" });
  } else {
    throw error;
  }
} finally {
  db.$sqlite.close();
  port.close();
}
