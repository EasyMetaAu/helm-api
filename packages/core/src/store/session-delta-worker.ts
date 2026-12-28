import type { Worker } from "node:worker_threads";
import { startModuleWorker } from "../runtime/module-worker.js";
import { type SessionRequestDelta, splitSessionRequestJson } from "./session-delta.js";

function start() {
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return startModuleWorker(new URL(`./session-delta-entry.${ext}`, import.meta.url));
}

// One caller: the serialized, byte-budgeted session write chain. Never
// keep a second backlog of request bodies in the worker's message port.
export function createSessionDeltaWorker(onFallback: () => void, open: () => Worker = start) {
  let worker: Worker | undefined;
  let closed = false;
  let completed = 0;
  let fallbacks = 0;
  let pending: ((value: SessionRequestDelta | null | undefined) => void) | undefined;
  function acquire() {
    if (worker) return worker;
    const current = open();
    worker = current;
    const lost = () => {
      if (worker !== current) return;
      worker = undefined;
      pending?.(undefined);
    };
    current.once("error", lost);
    current.once("exit", lost);
    current.on("message", (result: SessionRequestDelta | null) => {
      if (worker === current) pending?.(result);
    });
    return current;
  }

  return {
    async split(...args: Parameters<typeof splitSessionRequestJson>) {
      if (closed) throw new Error("Session worker closed");
      if (pending) throw new Error("Session worker busy");
      let result: SessionRequestDelta | null | undefined;
      try {
        const active = acquire();
        active.ref();
        result = await new Promise<SessionRequestDelta | null | undefined>((resolve) => {
          pending = resolve;
          active.postMessage(args);
        });
      } catch {
        // Worker startup or handoff failed. Only the pure computation can
        // be repeated; storage and upstream calls never cross this boundary.
        result = undefined;
      } finally {
        pending = undefined;
        worker?.unref();
      }
      if (closed) throw new Error("Session worker closed");
      if (result === null) throw new Error("Invalid session request");
      if (result === undefined) {
        fallbacks++;
        onFallback();
        return splitSessionRequestJson(...args);
      }
      completed++;
      return result;
    },
    stats: () => ({ session_worker_completed: completed, session_worker_fallbacks: fallbacks }),
    async close() {
      closed = true;
      const active = worker;
      worker = undefined;
      pending?.(undefined);
      await active?.terminate();
    },
  };
}
