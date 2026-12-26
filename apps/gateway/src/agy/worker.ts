import { rmSync } from "node:fs";
import { createAdaptorServer } from "@hono/node-server";
import { slot } from "./contract.js";
import { agyWorker } from "./worker-app.js";

process.umask(0o077);
const account = slot.parse(process.env.HELM_AGY_ACCOUNT);
const app = agyWorker({ account, home: "/home/helm", cli: "/usr/local/bin/agy" });
const path = "/run/agy/worker.sock";
rmSync(path, { force: true });
createAdaptorServer({ fetch: app.fetch }).listen(path);
