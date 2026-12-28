import { parentPort } from "node:worker_threads";
import { splitSessionRequestJson } from "./session-delta.js";

if (!parentPort) throw new Error("Missing session worker port");
const port = parentPort;
port.on("message", (args: Parameters<typeof splitSessionRequestJson>) => {
  // Bad JSON must not kill the worker or leak request text into diagnostics.
  try {
    port.postMessage(splitSessionRequestJson(...args));
  } catch {
    port.postMessage(null);
  }
});
