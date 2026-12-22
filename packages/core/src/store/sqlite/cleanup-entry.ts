import { parentPort, workerData } from "node:worker_threads";
import { LocalVolumeSink } from "../../cleanup/archive/local-volume-sink.js";
import { runCleanupPass } from "../../cleanup/run-pass.js";
import { pacedPrune } from "./batched-prune.js";
import type {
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
      result = await pacedPrune(() => telemetry.finishClaimedSessionPrune(input.sessionRef));
    } else {
      await pacedPrune(() => telemetry.trimSessionHistory(input.sessionRef));
      result = 0;
    }
  } else {
    result = await pacedPrune(() =>
      runCleanupPass({
        ...input,
        telemetry,
        memory: new SqliteMemoryStore(db),
        oauthUsage: new SqliteOAuthUsageStore(db),
        config: new SqliteConfigStore(db),
        archiveSink: new LocalVolumeSink(input.archiveDir),
        now: Date.now,
        log: (line, meta) =>
          send({ kind: "log", line, meta: meta as Record<string, unknown> | undefined }),
      }),
    );
  }
  send({ kind: "done", result });
} finally {
  db.$sqlite.close();
}
