import type { MemoryFactInput } from "@helm/shared";
import { describe, expect, it } from "vitest";
import {
  buildReconciledFactBatch,
  factContentHash,
  normalizeSubjectKey,
} from "../memory/forgetting/facts.js";
import { PgMemoryStore } from "./postgres/memory-store.js";
import { createPgliteDb } from "./postgres/migrate.js";
import { SqliteMemoryStore } from "./sqlite/memory-store.js";
import { createSqliteDb } from "./sqlite/migrate.js";

const now = new Date("2026-12-22T00:00:00Z");
const accountId = "owner";
const projectId = "red";
const scope = { projectId };
const key = { accountId, projectId };
const moment = (day: number) => new Date(Date.UTC(2026, 10, day));
function decision(
  value: string,
  day: number,
  overrides: Partial<MemoryFactInput> = {},
): MemoryFactInput {
  return {
    ownerId: accountId,
    projectId,
    subjectKey: "退款",
    factText: value,
    contentHash: factContentHash(value),
    validFrom: moment(day),
    source: {
      kind: "saved",
      author: "user",
      eventId: "decision-" + day,
      at: moment(day).toISOString(),
    },
    ...overrides,
  };
}
it("保留中英文主题和长中文正文，丢弃编码块和非法时间", () => {
  expect(normalizeSubjectKey(" API 退款！")).toBe("api-退款");
  expect(normalizeSubjectKey("API 超时")).toBe("api-超时");
  expect(normalizeSubjectKey("退款")).toBe("退款");
  const sentence = "退款规则按2026-11-01版本生效。".repeat(20);
  const batch = buildReconciledFactBatch({
    extracted: [
      { subjectText: "退款", factText: sentence },
      { subjectText: "图", factText: "图片 data:image/png;base64," + "A".repeat(500) },
      { subjectText: "过期", factText: "30天", validFrom: new Date("invalid") },
    ],
    ownerId: accountId,
    scope,
    cap: 4,
    fallbackNow: now,
  });
  expect(batch.map((x) => x.factText)).toEqual([sentence]);
});
describe.each(["sqlite", "postgres"])("%s 证据版本", (dialect) => {
  it("按项目和来源幂等，改回原值生成新决定，迟到事件只进历史，冲突需确认", async () => {
    const store =
      dialect === "sqlite"
        ? new SqliteMemoryStore(createSqliteDb(":memory:"))
        : new PgMemoryStore(await createPgliteDb());
    const write = (...facts: MemoryFactInput[]) =>
      store.insertFactsReconciled({ accountId, scope: {}, now, facts });
    const a = decision("7天", 1);
    const b = decision("14天", 4);
    const c = decision("7天", 7);
    await write(a, b, c);
    await write(a, b);
    await write({ ...a, projectId: "blue" });
    expect(
      (await store.listActiveFacts({ ...key, projectId: "blue" })).map((x) => x.factText),
    ).toEqual(["7天"]);
    await write(decision("30天", 2));
    const history = (
      await store.listFacts({ ...key, status: "all", limit: 10, offset: 0 })
    ).rows.sort((x, y) => +x.validFrom - +y.validFrom);
    expect(history.map((x) => [x.factText, x.invalidAt])).toEqual([
      ["7天", moment(2)],
      ["30天", moment(4)],
      ["14天", moment(7)],
      ["7天", null],
    ]);
    expect(history[3]?.source).toEqual(c.source);
    await write(
      decision("60天", 8, {
        source: { kind: "inferred", author: "assistant", eventId: "guess", at: now.toISOString() },
      }),
    );
    expect((await store.listActiveFacts(key)).map((f) => f.factText)).toEqual(["7天"]);
    await write(
      decision("北京", 10, { subjectKey: "地点", cardinality: "many" }),
      decision("上海", 11, { subjectKey: "地点", cardinality: "many" }),
    );
    expect((await store.listActiveFacts(key)).map((f) => f.factText).sort()).toEqual(
      ["7天", "北京", "上海"].sort(),
    );
  });
  it("更正有版本检查，停用防止重新提取、同文换标题和复活，隔离账户", async () => {
    const store =
      dialect === "sqlite"
        ? new SqliteMemoryStore(createSqliteDb(":memory:"))
        : new PgMemoryStore(await createPgliteDb());
    const write = (...facts: MemoryFactInput[]) =>
      store.insertFactsReconciled({ accountId, scope, now, facts });
    const first = decision("7天", 1);
    const id = (await write(first)).insertedIds[0]!;
    const change = { accountId, id, patch: { factText: "14天", expectedRevision: 1 }, now };
    const corrected = await store.updateFact(change);
    expect(corrected?.revision).toBe(2);
    expect(
      await store.updateFact({ ...change, patch: { ...change.patch, factText: "30天" } }),
    ).toBeNull();
    expect(
      (await store.listFacts({ ...key, status: "all", limit: 10, offset: 0 })).rows,
    ).toContainEqual(expect.objectContaining({ factText: "7天", invalidAt: now }));
    expect(
      await store.setFactSuppressed({ ...key, id, disabled: true, now, accountId: "other" }),
    ).toBe(false);
    expect(await store.setFactSuppressed({ ...key, id, disabled: true, now })).toBe(true);
    expect(await store.setFactSuppressed({ ...key, id, disabled: true, now })).toBe(false);
    await write(decision("60天", 12), decision("7天", 13, { subjectKey: "其它主题" }));
    expect(await store.listActiveFacts(key)).toEqual([]);
    expect(await store.updateFact({ accountId, id, patch: { status: "active" }, now })).toBeNull();
    expect(await store.setFactSuppressed({ ...key, id, disabled: false, now })).toBe(true);
    expect((await store.listActiveFacts(key)).map((x) => x.factText)).toEqual(["14天"]);
    expect(await store.deleteFact({ accountId, id, now })).toBe(true);
    expect(await store.deleteFact({ accountId, id, now })).toBe(false);
  });
});
