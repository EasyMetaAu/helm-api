import { expect, it } from "vitest";
import { retiredSegment } from "./session-retention.js";

const history = (parents: (number | null)[]) =>
  parents.map((p, i) => ({
    requestId: String(i),
    parentRequestId: p === null ? null : String(p),
    bodyBytes: 10,
    sequence: i + 1,
  }));
it("keeps newest complete segments and honors cross-segment branches", () => {
  expect(retiredSegment(history([null, 0, null, 2, null]), 35).map((r) => r.requestId)).toEqual([
    "0",
    "1",
  ]);
  expect(retiredSegment(history([null, 0, null, 2, 1]), 35)).toEqual([]);
  expect(retiredSegment(history([null, 0, null, 2, 1, null]), 15).map((r) => r.requestId)).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
  ]);
  expect(retiredSegment(history([null, 0, 1]), 10)).toEqual([]);
  expect(retiredSegment(history([null]), 1)).toEqual([]);
});
it("bounds each deletion, even when a legacy session has no checkpoints", () => {
  const rows = history([...Array.from({ length: 10000 }, (_, i) => (i ? i - 1 : null)), null]);
  const batch = retiredSegment(rows, 10);
  expect(batch.length).toBeGreaterThan(0);
  expect(batch.length).toBeLessThanOrEqual(128);
  expect(batch.at(-1)?.requestId).toBe("9999");
});

it("keeps only recent complete PostgreSQL history, with monotonic cursors and tenant isolation", async () => {
  const { createPgliteDb } = await import("./postgres/migrate.js");
  const { PgTelemetryStore } = await import("./postgres/telemetry.js");
  const db = await createPgliteDb();
  try {
    const t = new PgTelemetryStore(db, undefined, 30);
    const input = {
      sessionRef: "s",
      accountId: "a",
      apiKeyId: "k",
      externalSessionId: "l",
      source: "x-session-key",
      parentRequestId: null,
      retainCount: 0,
      requestDeltaJson: "[]",
      requestEnvelopeJson: '{"input":[]}',
      responseJson: null,
      fidelity: "semantic",
      createdAt: new Date(),
    };
    await t.upsertSessionRevision({
      ...input,
      requestId: "other",
      apiKeyId: "other",
      sessionRef: "other",
    });
    for (let n = 1; n <= 4; n++) await t.upsertSessionRevision({ ...input, requestId: "r" + n });
    expect((await t.listSessionRevisions("s")).map((r) => r.sequence)).toEqual([3, 4]);
    expect((await t.getSessionByRef("s"))?.storedBytes).toBe(28);
    expect((await t.getSessionRevisionMeta("r4"))?.recoveryAfterSequence).toBe(3);
    const wide = new PgTelemetryStore(db, undefined, 500);
    await wide.upsertSessionRevision({ ...input, requestId: "r5", parentRequestId: "r4" });
    expect((await wide.getSessionRevisionMeta("r5"))?.recoveryAfterSequence).toBe(3);
    await wide.upsertSessionRevision({ ...input, requestId: "r6", parentRequestId: "r3" });
    expect((await wide.getSessionRevisionMeta("r6"))?.recoveryAfterSequence).toBe(2);
    expect((await t.getSessionByRef("other"))?.revisionCount).toBe(1);
  } finally {
    await db.$close();
  }
});
