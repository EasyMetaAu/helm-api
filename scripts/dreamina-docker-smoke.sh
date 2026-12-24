#!/bin/sh
# Check the actual CLI from the same Node runtime and user as the gateway.
set -eu
image=${1:?usage: scripts/dreamina-docker-smoke.sh IMAGE}
docker run --rm --platform linux/amd64 -i --network none --entrypoint node "$image" --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync } from "node:fs";

assert.equal(process.getuid(), 10001);
assert.equal(process.arch, "x64");
accessSync("dist/index.js");
accessSync("/etc/ssl/certs/ca-certificates.crt");
assert.equal(process.env.HELM_DREAMINA_ENABLED, "1");
accessSync("apps/admin/build/index.html");
const {canvasCommands} = await import("./dist/dreamina-canvas.js");
assert.equal(canvasCommands.length, 75);
assert.equal(canvasCommands.some(c=>c.command==="auth desktop"),false);
function cli(...args) {
  const result = JSON.parse(execFileSync("dreamina-canvas", [...args, "--format", "json", "--non-interactive"], {
    encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"],
  }));
  assert.equal(result.schemaVersion, "2");
  assert.equal(result.ok, true);
  return result.data;
}

const info = cli("version");
assert.equal(info.version, "1.6.1");
assert.equal(info.distribution, "cn");
assert.equal(cli("auth", "status").loggedIn, false);
const download = cli("schema", "resource download").subcommands[0];
assert.ok(download.flags.some(f => f.name === "url-only"));
assert.ok(download.successData.fields.some(f => f.name === "downloadUrl"));

for (const [kind, mode, model] of [["image", "t2i", "seedream_5.5"], ["video", "t2v", "offline_placeholder"]]) {
  const project = randomUUID();
  const submit = randomUUID();
  const data = cli("node", "create", kind, "--dry-run", "--run", "--project-id", project,
    "--submit-id", submit, "--mode", mode, "--model", model, "--prompt", "A red square","--profile","helm","--credit-ceiling","0");
  assert.equal(data.dryRun, true);
  assert.deepEqual(data.sideEffects, []);
  assert.equal(data.plan.nodeType, kind);
  assert.equal(data.plan.project.value, project);
  assert.equal(data.plan.submission.identity.value, submit);
  assert.equal(data.plan.submission.creditCeiling,0);
  assert.deepEqual(data.plan.steps, ["save", "quote", "approve", "run"]);
  assert.ok(data.unverified.includes("model_specification"));
}
// Exercise the actual gateway provider factory with the shipped binary. A
// fresh offline container must stop at the account check, before any create.
const { buildProviderClients } = await import("./dist/server.js");
const { ProviderConfigSchema } = await import("@helm/shared");
const { readFileSync } = await import("node:fs");
const { parse } = await import("yaml");
const sample = parse(readFileSync("./config/dreamina.example.yaml", "utf8"));
const provider = ProviderConfigSchema.parse(sample.providers[0]);
const client = buildProviderClients([provider], "https://unused.example", 1000).get(provider.name);
assert.equal(client?.mediaOnly, true);
assert.equal(typeof client?.videoRetrieve, "function");
await assert.rejects(client.imageGeneration({
  model: provider.models[0].provider_model, prompt: "offline", credit_ceiling: 0
}, { providerRequestId: randomUUID() }), { code: "provider_unavailable", outcome: "not_sent" });
console.log("Helm + dreamina-canvas", info.version, process.arch, "offline checks passed");
JS
