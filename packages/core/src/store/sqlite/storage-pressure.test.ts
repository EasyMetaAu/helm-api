import { describe, expect, it } from "vitest";
import { createSqliteDb } from "./migrate.js";
import { diskPressure, readStorageStats } from "./storage-pressure.js";
import { SqliteTelemetryStore } from "./telemetry.js";

const GiB = 1024 ** 3;
describe("SQLite capture protection", () => {
  it("warns early, pauses below a reserve and avoids flapping", () => {
    expect(diskPressure(11 * GiB, 100 * GiB, false)).toBe("ok");
    expect(diskPressure(8 * GiB, 100 * GiB, false)).toBe("warning");
    expect(diskPressure(1 * GiB, 100 * GiB, false)).toBe("paused");
    expect(diskPressure(2.5 * GiB, 100 * GiB, true)).toBe("paused");
    expect(diskPressure(4 * GiB, 100 * GiB, true)).toBe("warning");
    expect(diskPressure(100 * GiB, 10000 * GiB, false)).toBe("ok");
  });
  const input = {
    requestId: "r",
    sessionRef: "s",
    accountId: "a",
    apiKeyId: "k",
    externalSessionId: "ext",
    source: "x-session-key",
    parentRequestId: null,
    retainCount: 0,
    requestDeltaJson: "[]",
    requestEnvelopeJson: '{"input":[]}',
    responseJson: null,
    fidelity: "semantic",
    createdAt: new Date(1),
  };
  it("rotates old history on concurrent append and preserves the newest response", async () => {
    const db = createSqliteDb(":memory:");
    try {
      const t = new SqliteTelemetryStore(db, undefined, undefined, 20);
      const writes = await Promise.allSettled([
        t.upsertSessionRevision(input),
        t.upsertSessionRevision({ ...input, requestId: "second" }),
      ]);
      expect(writes.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      expect(await t.getSessionByRef("s")).toMatchObject({ revisionCount: 1, storedBytes: 14 });
      expect((await t.listSessionRevisions("s")).map((r) => r.requestId)).toEqual(["second"]);
      expect(
        db.$sqlite
          .prepare("select count(*) from session_revision_body_chunks where request_id=?")
          .pluck()
          .get("r"),
      ).toBe(0);
      await t.upsertSessionRevision({
        ...input,
        requestId: "second",
        responseJson: '{"output":[]}',
      });
      expect((await t.listSessionRevisions("s"))[0]?.responseJson).toBe('{"output":[]}');
      expect((await t.getSessionByRef("s"))?.storedBytes).toEqual(27);
    } finally {
      db.$sqlite.close();
    }
  });
  it("preserves the entire required parent chain until an independent checkpoint arrives", async () => {
    const db = createSqliteDb(":memory:");
    try {
      const t = new SqliteTelemetryStore(db, undefined, undefined, 32);
      await t.upsertSessionRevision(input);
      await t.upsertSessionRevision({
        ...input,
        requestId: "child",
        parentRequestId: "r",
        requestEnvelopeJson: '{"input":[],"previous_response_id":"resp"}',
      });
      await t.upsertSessionRevision({
        ...input,
        requestId: "third",
        parentRequestId: "child",
        retainCount: 1,
      });
      expect((await t.listSessionRevisions("s")).map((r) => r.requestId)).toEqual([
        "r",
        "child",
        "third",
      ]);
      await t.upsertSessionRevision({ ...input, requestId: "checkpoint" });
      expect((await t.listSessionRevisions("s")).map((r) => r.requestId)).toEqual(["checkpoint"]);
      expect((await t.getSessionByRef("s"))?.storedBytes).toBe(14);
      expect(db.$sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      db.$sqlite.close();
    }
  });
  it("measures metadata without reading bodies and blocks new optional writes at the reserve", async () => {
    const db = createSqliteDb(":memory:");
    try {
      let pause = false;
      const t = new SqliteTelemetryStore(db, undefined, undefined, 1024, () => pause);
      await t.upsertSessionRevision(input);
      pause = true;
      await expect(t.upsertSessionRevision({ ...input, requestId: "new" })).rejects.toThrow("disk");
      const payload = {
        requestId: "payload",
        requestJson: "{}",
        responseJson: null,
        createdAt: new Date(),
      };
      await expect(t.insertPayload(payload)).rejects.toThrow("disk");
      await expect(t.insertPayloads([payload])).rejects.toThrow("disk");
      await expect(t.beginPayloadResponse(payload)).rejects.toThrow("disk");
      const stats = await readStorageStats(db.$sqlite, 2, 1024);
      expect(stats).toMatchObject({
        sessionCount: 1,
        sessionBytes: 14,
        largestSessionBytes: 14,
        expiredSessionBytes: 14,
      });
      expect(stats.databaseBytes).toBeGreaterThan(0);
      expect(JSON.stringify(stats)).not.toContain("requestId");
    } finally {
      db.$sqlite.close();
    }
  });
});

it("restores a fresh checkpoint without charging unrelated earlier segments to the recovery budget", async () => {
  const db = createSqliteDb(":memory:");
  try {
    const t = new SqliteTelemetryStore(db);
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
      requestId: "large",
      requestDeltaJson: JSON.stringify(["x".repeat(5000)]),
    });
    await t.upsertSessionRevision({ ...input, requestId: "latest" });
    const meta = await t.getSessionRevisionMeta("latest");
    expect(meta?.recoveryWireBytes).toBeLessThan(200);
    expect(meta?.recoveryAfterSequence).toBe(1);
    await t.upsertSessionRevision({ ...input, requestId: "child", parentRequestId: "latest" });
    const child = await t.getSessionRevisionMeta("child");
    expect(child?.recoveryAfterSequence).toBe(1);
    expect(child?.recoveryWireBytes).toBeLessThan(400);
    await t.upsertSessionRevision({ ...input, requestId: "branch", parentRequestId: "large" });
    const branch = await t.getSessionRevisionMeta("branch");
    expect(branch?.recoveryAfterSequence).toBeUndefined();
    expect(branch?.recoveryWireBytes).toBeGreaterThan(5000);
  } finally {
    db.$sqlite.close();
  }
});
