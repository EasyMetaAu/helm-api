import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

export function startModuleWorker(entry: URL, input?: unknown) {
  const source = entry.pathname.endsWith(".ts");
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
