import { parentPort, workerData } from "node:worker_threads";
import { openMaintenanceDb } from "./migrate.js";
import { SqliteTelemetryStore } from "./telemetry.js";
import type { ReadJob, ReadResult } from "./telemetry-reader.js";

if (!parentPort || typeof workerData !== "string")
  throw new Error("expected SQLite reporting worker");
const port = parentPort;
const db = openMaintenanceDb(workerData);
db.$sqlite.pragma("query_only = ON");
const store = new SqliteTelemetryStore(db);
port.on("close", () => db.$sqlite.close());
port.on("message", async (job: ReadJob) => {
  try {
    const value =
      job.kind === "page" ? await store.queryPage(...job.args) : await store.aggregate(...job.args);
    port.postMessage({ ok: true, value } satisfies ReadResult);
  } catch {
    port.postMessage({ ok: false } satisfies ReadResult);
  }
});
