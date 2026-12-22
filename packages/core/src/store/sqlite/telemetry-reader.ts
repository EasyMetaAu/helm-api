import type { Worker } from "node:worker_threads";
import type { TelemetryAggregate, TelemetryPage, TelemetryStore } from "../ports.js";
import { startSqliteWorker } from "./cleanup-worker.js";

type Read = Pick<TelemetryStore, "queryPage" | "aggregate">;
export type ReadJob =
  | { kind: "page"; args: Parameters<Read["queryPage"]> }
  | { kind: "aggregate"; args: Parameters<Read["aggregate"]> };
export type ReadResult = { ok: true; value: TelemetryPage | TelemetryAggregate } | { ok: false };

// One read-only connection, with bounded admission. A cold scan for the exact
// count in Admin or Portal must never block token streaming or /healthz.
export function createTelemetryReader(databasePath: string): Read & { close(): Promise<void> } {
  let worker: Worker | undefined;
  let closed = false;
  const pending: Array<{
    resolve: (value: TelemetryPage | TelemetryAggregate) => void;
    reject: (err: Error) => void;
  }> = [];
  function fail(active: Worker) {
    if (active !== worker) return;
    worker = undefined;
    for (const job of pending.splice(0)) job.reject(new Error("SQLite reporting worker stopped"));
  }
  function open() {
    const active = startSqliteWorker("telemetry-reader-entry", databasePath);
    active.on("message", (result: ReadResult) => {
      if (active !== worker) return;
      const job = pending.shift();
      if (result.ok) job?.resolve(result.value);
      else job?.reject(new Error("SQLite report query failed"));
      if (!pending.length) active.unref();
    });
    active.once("error", () => fail(active));
    active.once("exit", () => fail(active));
    return active;
  }
  async function send(job: ReadJob): Promise<TelemetryPage | TelemetryAggregate> {
    if (closed || pending.length >= 32) throw new Error("SQLite reporting unavailable");
    worker ??= open();
    const active = worker;
    active.ref();
    return new Promise((resolve, reject) => {
      try {
        active.postMessage(job);
        pending.push({ resolve, reject });
      } catch (err) {
        if (!pending.length) active.unref();
        reject(err);
      }
    });
  }
  return {
    queryPage: async (...args) => {
      const r = await send({ kind: "page", args });
      if (!("rows" in r)) throw new Error("expected page");
      return r;
    },
    aggregate: async (...args) => {
      const r = await send({ kind: "aggregate", args });
      if (!("totals" in r)) throw new Error("expected aggregate");
      return r;
    },
    close: async () => {
      closed = true;
      const active = worker;
      if (active) {
        fail(active);
        await active.terminate();
      }
    },
  };
}
