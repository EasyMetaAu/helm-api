import { describe, expect, it } from "vitest";
import { PgMemoryStore } from "../store/postgres/memory-store.js";
import { createPgliteDb } from "../store/postgres/migrate.js";
import { SqliteMemoryStore } from "../store/sqlite/memory-store.js";
import { createSqliteDb } from "../store/sqlite/migrate.js";
import { findEvidence, openEvidence, queryTerms, shortTerm } from "./evidence.js";
import { factContentHash } from "./forgetting/facts.js";
import { assembleInjectedContext } from "./inject.js";
import { projectScopedThreadId } from "./thread-scope.js";

const accountId = "tenant",
  projectId = "p",
  scope = { accountId, projectId };
const now = new Date("2026-12-21T00:00:00Z");
const threadId = projectScopedThreadId(accountId, projectId, "one");
it("extracts exact identifiers, exclusions and CJK without equating unrelated numbers", () => {
  const terms = queryTerms("查退款 INV-381 v2.7.1，不要测试版");
  expect(terms.positive).toEqual(expect.arrayContaining(["退款", "inv-381", "v2.7.1"]));
  expect(terms.negative).toContain("测试版");
});
describe.each(["sqlite", "postgres"])("%s 跨客户端证据", (dialect) => {
  it("finds an old decision beyond the candidate cap and applies time before limiting", async () => {
    const store =
      dialect === "sqlite"
        ? new SqliteMemoryStore(createSqliteDb(":memory:"))
        : new PgMemoryStore(await createPgliteDb());
    const add = (facts: string[], time: Date) =>
      store.insertFactsReconciled({
        accountId,
        scope: { projectId },
        now: time,
        facts: facts.map((factText, i) => ({
          ownerId: accountId,
          projectId,
          subjectKey: "项" + i + "-" + time.getTime(),
          factText,
          validFrom: time,
          contentHash: factContentHash(factText),
        })),
      });
    const old = new Date(+now - 3600000);
    await add(["青梅发布色为紫色"], old);
    await add(
      Array.from({ length: 257 }, (_, i) => "库存编号 " + i),
      now,
    );
    const r = await findEvidence(store, scope, {
      source: "fact",
      query: "青梅",
      until: now.toISOString(),
    });
    expect(r.hits.map((h) => h.excerpt)).toEqual(["青梅发布色为紫色"]);
    const injected = await assembleInjectedContext(
      { scope, query: "青梅发布色", tokenBudget: 500, injectKnownFacts: true },
      {
        memoryStore: store,
        now: () => now,
        estimateTokens: (t) => t.length,
        log: () => {},
        enqueueObserverJob: async () => "unused",
        costSink: () => {},
      },
    );
    expect(injected.memoryBlock).toContain("紫色");
    expect(injected.memoryBlock).not.toContain("库存");
  }, 25000);
  it("searches two characters, opens scoped originals, rejects stale cursors and enforces expiry", async () => {
    const store =
      dialect === "sqlite"
        ? new SqliteMemoryStore(createSqliteDb(":memory:"), undefined, () => now)
        : new PgMemoryStore(await createPgliteDb(), undefined, () => now);
    await store.ensureThread({ id: threadId, ownerId: accountId, projectId });
    const content = "退款 INV-381 采用 v2.7.1，审批意见保留原文。".repeat(10);
    const id = await store.appendMessage({ threadId, role: "user", content, tokenEstimate: 100 });
    for (const query of ["退款", "INV-381", "v2.7.1", "退款 INV-381 采用 v2.7.1"]) {
      const r = await findEvidence(store, scope, { query, source: "message" });
      expect(r.hits[0]?.ref.id).toBe(id);
    }
    const found = await findEvidence(store, scope, { query: "退款" });
    const ref = found.hits[0]!.ref;
    const first = await openEvidence(store, scope, { ref, limit: 64 });
    expect(first?.text).toBe(content.slice(0, 64));
    expect(first?.next).toBe(64);
    expect((await openEvidence(store, scope, { ref, offset: 64, limit: 64 }))?.text).toBe(
      content.slice(64, 128),
    );
    for (const other of [
      { ...scope, accountId: "b" },
      { ...scope, projectId: "b" },
    ])
      expect(await openEvidence(store, other, { ref })).toBeNull();
    expect(await openEvidence(store, scope, { ref: { ...ref, version: "changed" } })).toBeNull();
    expect(
      await findEvidence(store, scope, { query: "退款", until: "2025-01-01T00:00:00Z" }),
    ).toMatchObject({ hits: [] });
    await expect(openEvidence(store, scope, { ref, offset: -1 })).rejects.toThrow();
    const hidden = Object.create(store);
    hidden.evidenceMessages = async () => [];
    expect(await openEvidence(hidden, scope, { ref })).toBeNull();
  });
});
it("finds the oldest relevant fact beyond 16, switches topic and abstains when no match", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"));
  const facts = Array.from({ length: 17 }, (_, i) => {
    const text = i === 0 ? "退款期限为七天" : i === 1 ? "周报请发在周一" : "库存编号 " + i;
    return {
      ownerId: accountId,
      projectId,
      subjectKey: text.slice(0, 2) + i,
      factText: text,
      validFrom: new Date(+now - 10000 + i),
      contentHash: factContentHash(text),
      pinned: i === 16,
    };
  });
  await store.insertFactsReconciled({ accountId, scope: { projectId }, now, facts });
  const assemble = (query: string) =>
    assembleInjectedContext(
      { scope, query, tokenBudget: 500, injectKnownFacts: true, maxFactsInjected: 3 },
      {
        memoryStore: store,
        now: () => now,
        estimateTokens: (t) => t.length,
        log: () => {},
        enqueueObserverJob: async () => "unused",
        costSink: () => {},
      },
    );
  const a = await assemble("我们上次定的退款期限是多少？");
  expect(a.memoryBlock).toContain("七天");
  expect(a.memoryBlock).not.toContain("库存");
  expect(a.metadata.evidence_refs).toHaveLength(1);
  const b = await assemble("什么时候发周报？");
  expect(b.memoryBlock).toContain("周一");
  expect(b.memoryBlock).not.toContain("退款");
  expect((await assemble("如何制作蛋糕？")).memoryBlock).toBeNull();
  const ref = a.metadata.evidence_refs![0]!;
  expect((await openEvidence(store, scope, { ref }))?.text).toBe("退款期限为七天");
  await store.setFactSuppressed({ ...scope, id: ref.id, disabled: true, now });
  expect(await openEvidence(store, scope, { ref })).toBeNull();
  expect((await assemble("退款")).memoryBlock).toBeNull();
});
it("does not inject a pinned decision solely for a generic answer-format word", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"));
  const text = "云岭验收项目的归档代号为 BIRCH-914";
  await store.insertFactsReconciled({
    accountId,
    scope: { projectId },
    now,
    facts: [
      {
        ownerId: accountId,
        projectId,
        subjectKey: "云岭验收归档代号",
        factText: text,
        validFrom: now,
        contentHash: factContentHash(text),
        pinned: true,
      },
    ],
  });
  const assemble = (query: string) =>
    assembleInjectedContext(
      { scope, query, tokenBudget: 500, injectKnownFacts: true },
      {
        memoryStore: store,
        now: () => now,
        estimateTokens: (t) => t.length,
        log: () => {},
        enqueueObserverJob: async () => "unused",
        costSink: () => {},
      },
    );
  expect((await assemble("云岭验收项目的归档代号是什么？只输出代号。")).memoryBlock).toContain(
    "BIRCH-914",
  );
  expect(
    (await assemble("竹叶清点的临时批次是什么？根据已知记录，只输出批次代号，无记录只回答未知。"))
      .memoryBlock,
  ).toBeNull();
  expect((await assemble("雪松项目的代号是什么？")).memoryBlock).toBeNull();
  expect((await assemble("云岭验收，排除归档项目")).memoryBlock).toContain("BIRCH-914");
  await store.ensureThread({ id: threadId, ownerId: accountId, projectId });
  await store.appendMessage({
    threadId,
    role: "user",
    content: "竹叶清点的临时批次是什么？只输出批次代号。",
    tokenEstimate: 20,
  });
  const found = await findEvidence(store, scope, { query: "云岭验收归档代号" });
  expect(found.hits.map((h) => h.ref.kind)).toEqual(["fact"]);
  expect((await findEvidence(store, scope, { query: "代号" })).hits).toHaveLength(2);
  expect((await findEvidence(store, scope, { query: "代号", source: "fact" })).hits).toHaveLength(
    1,
  );
});

it("short-term gaps end with completion, expiry or the live window", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"), undefined, () => now);
  await store.ensureThread({ id: threadId, ownerId: accountId, projectId });
  const add = (content: string) =>
    store.appendMessage({ threadId, role: "user", content, tokenEstimate: 8 });
  await add("当前目标是核对清单");
  const scoped = { ...scope, threadId };
  expect((await shortTerm(store, scoped, now)).map((x) => x.content)).toEqual([
    "当前目标是核对清单",
  ]);
  expect(await shortTerm(store, { ...scope, threadId: "other" }, now)).toEqual([]);
  expect(await shortTerm(store, scoped, new Date(+now + 87000000))).toEqual([]);
  expect(await shortTerm(store, scoped, now, undefined, "任务已完成。现在只回答收到。")).toEqual(
    [],
  );
  await add("任务已完成");
  expect(await shortTerm(store, scoped, now)).toEqual([]);
});

it("does not automatically inject unrelated or unsupported summaries in evidence mode", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"));
  await store.upsertReflection({
    ...scope,
    reflectionText: "昨晚的周报旧版资料",
    version: 1,
    tokenEstimate: 10,
    updatedAt: now,
  });
  const r = await assembleInjectedContext(
    { scope, query: "退款期限", tokenBudget: 500, injectKnownFacts: true },
    {
      memoryStore: store,
      now: () => now,
      estimateTokens: (t) => t.length,
      log: () => {},
      enqueueObserverJob: async () => "unused",
      costSink: () => {},
    },
  );
  expect(r.memoryBlock).toBeNull();
});

it("withdrawing a topic blocks its source and copies but preserves unrelated originals", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"), undefined, () => now);
  await store.ensureThread({ id: threadId, ownerId: accountId, projectId });
  const text = "退款采用两周";
  const id = await store.appendMessage({ threadId, role: "user", content: text, tokenEstimate: 8 });
  await store.appendMessage({ threadId, role: "user", content: "核对周报安排", tokenEstimate: 8 });
  const r = await store.insertFactsReconciled({
    accountId,
    scope: { projectId },
    now,
    facts: [
      {
        ownerId: accountId,
        projectId,
        subjectKey: "退款",
        factText: text,
        validFrom: now,
        contentHash: factContentHash(text),
        source: {
          kind: "message",
          messageId: id,
          eventId: id,
          at: now.toISOString(),
          author: "user",
        },
      },
    ],
  });
  await store.setFactSuppressed({ ...scope, id: r.insertedIds[0]!, disabled: true, now });
  expect((await findEvidence(store, scope, { query: "退款" })).hits).toEqual([]);
  const other = (await findEvidence(store, scope, { query: "周报" })).hits;
  expect(other).toHaveLength(1);
  expect(await openEvidence(store, scope, { ref: other[0]!.ref })).toMatchObject({
    text: "核对周报安排",
  });
});

it("withdrawal also excludes differently phrased questions and echoed identifiers", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"), undefined, () => now);
  await store.ensureThread({ id: threadId, ownerId: accountId, projectId });
  const text = "云岭项目的发布口令代号为 TULIP-746";
  const result = await store.insertFactsReconciled({
    accountId,
    scope: { projectId },
    now,
    facts: [
      {
        ownerId: accountId,
        projectId,
        subjectKey: "云岭发布代号",
        factText: text,
        contentHash: factContentHash(text),
        validFrom: now,
      },
    ],
  });
  await store.appendMessage({
    threadId,
    role: "user",
    content: "云岭项目的发布口令代号是什么？",
    tokenEstimate: 10,
  });
  await store.appendMessage({
    threadId,
    role: "assistant",
    content: "答案为 TULIP-746",
    tokenEstimate: 8,
  });
  await store.appendMessage({
    threadId,
    role: "user",
    content: "云岭项目的运费已调整",
    tokenEstimate: 8,
  });
  const { ref } = (await findEvidence(store, scope, { query: "TULIP-746", source: "message" }))
    .hits[0]!;
  await store.setFactSuppressed({ ...scope, id: result.insertedIds[0]!, disabled: true, now });
  expect(await openEvidence(store, scope, { ref })).toBeNull();
  expect((await findEvidence(store, scope, { query: "发布口令", history: true })).hits).toEqual([]);
  expect((await findEvidence(store, scope, { query: "运费" })).hits).toHaveLength(1);
});

it("requires the requested subject and attribute for automatic recall, but keeps exploratory search", async () => {
  const store = new SqliteMemoryStore(createSqliteDb(":memory:"));
  const facts = [
    "北站寄存柜编号为 B63",
    "周报截止日期为周五",
    "门店夏季营业时间为八点",
    "铜锣活动参与人数为两百人",
    "西区停车场速度限制为每小时五公里",
    "网球报名为工位515",
    "东仓配送负责人为林秋",
    "东仓配送窗口为周三",
    "海棠方案主色色号为紫色",
    "北仓到货卸货口为东七门",
  ];
  await store.insertFactsReconciled({
    accountId,
    scope: { projectId },
    now,
    facts: facts.map((factText) => ({
      ownerId: accountId,
      projectId,
      subjectKey: factText.slice(0, factText.indexOf("为")),
      factText,
      validFrom: now,
      contentHash: factContentHash(factText),
      pinned: true,
    })),
  });
  const recall = async (query: string) =>
    (
      await assembleInjectedContext(
        { scope, query, injectKnownFacts: true, tokenBudget: 500 },
        {
          memoryStore: store,
          now: () => now,
          estimateTokens: (t) => t.length,
          log: () => {},
          enqueueObserverJob: async () => "unused",
          costSink: () => {},
        },
      )
    ).memoryBlock;
  for (const question of [
    "南站寄存柜的编号？",
    "能查到月报的截止日期吗？",
    "门店冬季营业时间？",
    "铜锣活动预算是多少？",
    "西区停车场高度限制？",
    "蓝莓培训的报名费？",
    "西仓配送负责人是谁？",
    "请告诉我东仓配送费用，直接回答。",
  ])
    expect.soft(await recall(question), question).toBeNull();
  expect(await recall("北站寄存柜的编号？")).toContain("B63");
  expect(await recall("海棠方案的主色用哪个色号？")).toContain("紫色");
  expect(await recall("北仓到货在哪个口卸货？")).toContain("东七门");
  expect(await recall("请问周报什么时候截止？")).toContain("周五");
  const combined = await recall("东仓配送的窗口和负责人分别是什么？");
  expect(combined).toContain("林秋");
  expect(combined).toContain("周三");
  expect((await findEvidence(store, scope, { query: "寄存柜", source: "fact" })).hits).toHaveLength(
    1,
  );
});
