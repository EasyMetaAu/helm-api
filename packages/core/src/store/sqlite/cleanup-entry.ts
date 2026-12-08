import { parentPort, workerData } from "node:worker_threads";
import { LocalVolumeSink } from "../../cleanup/archive/local-volume-sink.js";
import { runCleanupPass } from "../../cleanup/run-pass.js";
import type {
  CleanupWorkerMessage,
  SessionPruneInput,
  SqliteCleanupInput,
} from "./cleanup-worker.js";
import { SqliteConfigStore } from "./config-store.js";
import { SqliteMemoryStore } from "./memory-store.js";
import { openMaintenanceDb } from "./migrate.js";
import { SqliteOAuthUsageStore } from "./oauth-usage.js";
import { SqliteTelemetryStore } from "./telemetry.js";

if (!parentPort) throw new Error("SQLite cleanup requires a worker");
const port = parentPort;
const send = (msg: CleanupWorkerMessage) => port.postMessage(msg);
const input: SqliteCleanupInput | SessionPruneInput = workerData;
const db = openMaintenanceDb(input.databasePath);
try {
  const telemetry = new SqliteTelemetryStore(db);
  send({ kind: "log", line: "cleanup.worker.started" });
  const result =
    "sessionRef" in input
      ? await telemetry.finishClaimedSessionPrune(input.sessionRef)
      : await runCleanupPass({
          ...input,
          telemetry,
          memory: new SqliteMemoryStore(db),
          oauthUsage: new SqliteOAuthUsageStore(db),
          config: new SqliteConfigStore(db),
          archiveSink: new LocalVolumeSink(input.archiveDir),
          now: Date.now,
          log: (line, meta) =>
            send({ kind: "log", line, meta: meta as Record<string, unknown> | undefined }),
        });
  send({ kind: "done", result });
} finally {
  db.$sqlite.close();
}
