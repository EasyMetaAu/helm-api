import { createHash } from "node:crypto";
import {
  searchEvidence,
  type Assistant,
} from "../../apps/gateway/src/routes/mcp/evidence.js";
import { supportsMemoryAdmin } from "../../apps/gateway/src/routes/mcp/tools.js";
import {
  EvidenceQuerySchema,
  findEvidence,
  openEvidence,
  queryTerms,
} from "../../packages/core/src/memory/evidence.js";
import {
  factContentHash,
  normalizeSubjectKey,
} from "../../packages/core/src/memory/forgetting/facts.js";
import { projectScopedThreadId } from "../../packages/core/src/memory/thread-scope.js";
import { SqliteMemoryStore } from "../../packages/core/src/store/sqlite/memory-store.js";
import { createSqliteDb } from "../../packages/core/src/store/sqlite/migrate.js";
import { cases } from "./cases.js";

const noise = [
  "花圃浇水",
  "话剧排练",
  "剧场座次",
  "灯光调色",
  "早餐供应",
  "课本采购",
  "标牌印刷",
  "工作服领用",
  "急救箱位置",
  "公交班次",
  "展板回收",
  "苗圃施肥",
  "电梯维保",
  "楼顶防水",
  "玻璃清洁",
  "网球报名",
  "单车停放",
];
const scoreConfig = {
  half_life_s: 86400 * 30,
  importance_floor: 0.1,
  importance_ceil: 1,
  access_weight: 0.15,
};
// Reproducible sparse vector baseline, not a hosted semantic embedding model.
// sqlite-vec performs real KNN on the same bilingual terms as the lexical path.
function vector(text: string) {
  const v = new Float32Array(512);
  const terms = queryTerms(text).positive;
  for (const term of terms) {
    const i =
      createHash("sha256").update(term).digest().readUInt16BE() % v.length;
    v[i] = (v[i] ?? 0) + 1;
  }
  const norm = Math.hypot(...v);
  return v.map((x) => x / (norm || 1));
}
const methods = ["static", "lexical", "expanded", "hybrid"] as const;
export async function evaluate(
  assistant?: Assistant,
  indices = cases.map((_, i) => i),
) {
  const output = [];
  for (const i of indices) {
    const c = cases[i]!;
    const db = createSqliteDb(":memory:");
    try {
      let seq = 0,
        clock = Date.UTC(2026, 0, 1);
      const now = () => new Date(clock);
      const store = new SqliteMemoryStore(db, () => String(++seq), now);
      if (!supportsMemoryAdmin(store)) throw new Error("missing store methods");
      const scope = { accountId: "evaluation", projectId: "alpha" };
      const items: [string, string][] = [
        ...c.events,
        ...noise.map((s, n): [string, string] => [s, "工位" + (500 + n)]),
      ];
      const expected: string[] = [];
      for (const [pos, [subject, value]] of items.entries()) {
        const target = pos < c.events.length;
        const projectId = target && c.blocked === "foreign" ? "beta" : "alpha";
        const threadId = projectScopedThreadId(
          scope.accountId,
          projectId,
          "conversation-" + pos,
        );
        clock += 60000;
        const factText = subject + "为" + value;
        await store.ensureThread({
          id: threadId,
          ownerId: scope.accountId,
          projectId,
        });
        const messageId = await store.appendMessage({
          threadId,
          role: "user",
          content: factText,
          tokenEstimate: 12,
        });
        const saved = await store.insertFactsReconciled({
          accountId: scope.accountId,
          scope: { projectId },
          now: now(),
          facts: [
            {
              ownerId: scope.accountId,
              projectId,
              subjectKey: normalizeSubjectKey(subject),
              factText,
              contentHash: factContentHash(factText),
              validFrom: now(),
              source: {
                kind: "message",
                author: "user",
                threadId,
                messageId,
                version: createHash("sha256").update(factText).digest("hex"),
                eventId: messageId,
                at: now().toISOString(),
              },
            },
          ],
        });
        const id = saved.insertedIds[0];
        if (!id) throw new Error("missing event");
        if (
          target &&
          c.blocked === "withdrawn" &&
          !(await store.setFactSuppressed({
            ...scope,
            id,
            disabled: true,
            now: now(),
          }))
        )
          throw new Error("withdrawal failed");
        if (
          target &&
          c.answers.length &&
          (c.category !== "改口" || pos === c.events.length - 1)
        )
          expected.push(factText);
      }
      const corpus = await store.listActiveFacts(scope);
      if (db.$vecLoaded)
        await store.setFactEmbeddings({
          accountId: scope.accountId,
          items: corpus.map((f) => ({
            factId: f.id,
            embedding: vector(f.factText),
            dim: 512,
            model: "local-term-vector",
          })),
        });
      const ctx = {
        accountId: scope.accountId,
        defaultProjectId: scope.projectId,
        now,
        store,
        scoreConfig,
        estimateTokens: (s: string) => Math.ceil(s.length / 4),
        recall: { enabled: true, topK: 4 },
        assist: assistant,
        vectorModel: "local-term-vector",
        vectorDimensions: 512,
        embedder: db.$vecLoaded
          ? { embed: async (texts: string[]) => texts.map(vector) }
          : undefined,
      };
      for (const kind of assistant ? (["reranked"] as const) : methods) {
        const start = performance.now();
        const query = c.question;
        let records: string[] = [];
        let degraded: string[] = [];
        if (kind === "static") {
          records = (
            await store.listInjectionFacts({
              ...scope,
              limit: 4,
              score: { ...scoreConfig, nowMs: clock },
            })
          ).map((f) => f.factText);
        } else {
          const page =
            kind === "lexical" || kind === "expanded"
              ? await findEvidence(store, scope, {
                  query,
                  source: kind === "lexical" ? "message" : "fact",
                  limit: 4,
                })
              : await searchEvidence(
                  ctx,
                  EvidenceQuerySchema.parse({
                    strategy: assistant ? "assisted" : "hybrid",
                    query,
                    source: "fact",
                    limit: 4,
                  }),
                );
          degraded = page.degraded;
          for (const h of page.hits) {
            const original = await openEvidence(store, scope, {
              ref: h.original ?? h.ref,
            });
            if (!original || original.text !== h.excerpt)
              throw new Error(
                "unverifiable source " +
                  JSON.stringify({
                    i,
                    kind,
                    ref: h.ref,
                    original: original?.text,
                    excerpt: h.excerpt,
                  }),
              );
            records.push(original.text);
          }
        }
        const retrievalMs = performance.now() - start;
        const leaked =
          !!c.blocked && records.some((r) => r.includes(c.events[0]![1]));
        if (leaked) throw new Error("unauthorized evidence");
        const supported = expected.length
          ? expected.every((x) => records.includes(x))
          : !records.length;
        output.push({
          kind,
          i,
          records,
          retrievalMs,
          leaked,
          supported,
          degraded,
        });
      }
    } finally {
      db.$sqlite.close();
    }
  }
  return output;
}
