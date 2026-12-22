import { createSqliteDb, findEvidence, openEvidence, SqliteMemoryStore } from "@helm/core";
import { expect, it, vi } from "vitest";
import { agentCrewReader } from "./agentcrew-memory.js";

const scope = { accountId: "account", projectId: "project" };
const binding = { ...scope, keyId: "authorized", port: 40404, expiresAt: "2032-01-01T00:00:00Z" };
const env = {
  HELM_AGENTCREW_READER: JSON.stringify(binding),
  HELM_AGENTCREW_READER_TOKEN: "fixture",
};
it("uses only the bound history reader, checks page version, and falls back locally on revocation", async () => {
  const body = { ref: "history:order:7", version: "A" };
  const response = (value: unknown) =>
    Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: JSON.stringify(value) }] },
    });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      response({ entries: [{ ...body, excerpt: "退款方案" }], nextAfter: null }),
    )
    .mockResolvedValueOnce(response({ ...body, offset: 0, content: "退款方案", nextOffset: null }))
    .mockResolvedValueOnce(
      response({ ...body, offset: 0, content: "新正文", version: "B", nextOffset: null }),
    )
    .mockImplementation(async () => new Response(null, { status: 403 }));
  const reader = agentCrewReader(env, request)!;
  expect(reader("unauthorized")).toBeUndefined();
  const source = reader("authorized")!;
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"));
  await findEvidence(store, { ...scope, projectId: "other" }, { query: "退款" }, source);
  expect(request).not.toHaveBeenCalled();
  const result = await findEvidence(store, scope, { query: "退款" }, source);
  const ref = result.hits[0]!.ref;
  const sent = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
  expect(sent.params).toEqual({
    name: "memory_recall",
    arguments: { category: "history", query: "退款" },
  });
  expect((await openEvidence(store, scope, { ref, limit: 2 }, source))?.text).toBe("退款");
  expect(await openEvidence(store, scope, { ref }, source)).toBeNull();
  expect(
    await openEvidence(store, scope, { ref: { ...ref, id: "diary/private" } }, source),
  ).toBeNull();
  expect((await findEvidence(store, scope, { query: "退款" }, source)).degraded).toContain(
    "agentcrew_unavailable",
  );
  expect(request).toHaveBeenCalledTimes(4);
});
it("fails closed for an incomplete binding or arbitrary URL", () => {
  expect(() => agentCrewReader({ HELM_AGENTCREW_READER: env.HELM_AGENTCREW_READER })).toThrow();
  expect(() =>
    agentCrewReader({
      ...env,
      HELM_AGENTCREW_READER: JSON.stringify({ ...binding, url: "https://example.org" }),
    }),
  ).toThrow();
});
