import { type EvidenceRef, EvidenceRefSchema, type Fact, type RawMessage } from "@helm/shared";
import { z } from "zod";
import type { EvidenceScope, MemoryStore } from "../store/ports.js";
import { isBlobText } from "./forgetting/facts.js";
import { sha256Hex } from "./message-hash.js";

export const EvidenceQuerySchema = z
  .object({
    strategy: z.enum(["lexical", "hybrid", "assisted"]).default("lexical"),
    query: z.string().trim().min(1).max(500),
    source: z.enum(["all", "fact", "message", "agentcrew"]).default("all"),
    history: z.boolean().default(false),
    since: z.iso.datetime().optional(),
    until: z.iso.datetime().optional(),
    limit: z.number().int().min(1).max(25).default(10),
    offset: z.number().int().min(0).max(1024).default(0),
  })
  .strict();
export const EvidenceOpenSchema = z
  .object({
    ref: EvidenceRefSchema,
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(2048).default(800),
  })
  .strict();
export interface EvidenceHit {
  ref: EvidenceRef;
  author: string;
  at: string | null;
  excerpt: string;
  invalidAt?: string | null;
  original?: EvidenceRef;
  url?: string;
}
export interface EvidenceSource {
  search(scope: EvidenceScope, query: z.infer<typeof EvidenceQuerySchema>): Promise<EvidenceHit[]>;
  open(
    scope: EvidenceScope,
    ref: EvidenceRef,
    offset: number,
    limit: number,
  ): Promise<{ text: string; next: number | null } | null>;
}
const ignored = new Set([
  "上次",
  "这个",
  "我们",
  "之前",
  "多少",
  "什么",
  "么时",
  "时候",
  "如何",
  "请问",
  "记得",
  "没有",
  "哪个",
  "可以",
  "一下",
  "the",
  "what",
  "and",
  "was",
  "this",
  "for",
]);
const aliases = [
  ["退款", "refund"],
  ["周报", "weekly report"],
  ["发票", "invoice"],
  ["发布", "release"],
  ["超时", "timeout"],
  ["部署", "deploy"],
];
// A shared bigram is useful for search but too weak for unsolicited recall.
// In short Chinese questions require the named topic and the requested field.
// Keep alternative fields separate so two different records can answer A 和 B.
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const filler = new Set(
  "请 请问 麻烦 帮 帮我 我 你 告诉 能 查 查找 查到 对应 目前 当前 现在 上次 之前 我们 约定 要用 采用 使用 每期 几点 最新 标准 多少 什么 最后 改到 哪个 什么时候 分别 的 了 吗 么 是 时候 在 用 哪 种 叫 哪里 记得 讨论".split(
    " ",
  ),
);
function questionAnchors(text: string) {
  const [firstSentence = ""] = text.split(/[？?。！!；;，,\n]/u, 1);
  const question = firstSentence.trim();
  if (question.length > 120 || !/\p{Script=Han}/u.test(question)) return [];
  function words(phrase: string) {
    const terms: string[] = [];
    let singles = "";
    for (const { segment } of segmenter.segment(phrase)) {
      const meaningful = /^\p{Script=Han}+$/u.test(segment) && !filler.has(segment);
      // ICU often splits uncommon names into individual characters.
      if (meaningful && segment.length === 1) {
        singles += segment;
        continue;
      }
      if (singles.length >= 2) terms.push(singles);
      singles = "";
      if (meaningful) terms.push(segment);
    }
    if (singles.length >= 2) terms.push(singles);
    return terms;
  }
  const fields = question
    .replace(/^(?:你还记得|还记得|写出|请问|能否|可以|查一下|我想知道)/u, "")
    .replace(/定下|归谁|多长|多久|怎么|如何/gu, " ")
    .split(/[和与及、]/u);
  const [first = ""] = fields;
  const prefix = fields.length > 1 ? first.lastIndexOf("的") + 1 : 0;
  const common = words(first.slice(0, prefix));
  return fields
    .map((f, i) => [...common, ...words(i === 0 ? f.slice(prefix) : f)])
    .filter((x) => x.length);
}
export function queryTerms(query: string, mode: "search" | "inject" = "search") {
  const negative: string[] = [];
  const clean = query
    .toLowerCase()
    .slice(0, 2000)
    .replace(/(?:不要|排除|不含|except\s+)([\p{L}\d._-]+)/gu, (_, term: string) => {
      negative.push(term);
      return " ";
    });
  // With a named topic, matching just a field like “代号” is insufficient.
  // A deliberate search for the field alone should still find literal hits.
  const named = clean.replace(/项目|代号|编号|记录/gu, " ");
  const specific = named.replaceAll("的", " ");
  const topic = mode === "search" && !specific.trim() ? clean : specific;
  const positive = new Set<string>();
  for (const word of topic.match(/[\p{Script=Han}]+|[a-z0-9]+(?:[-._/][a-z0-9]+)*/gu) ?? []) {
    if (ignored.has(word)) continue;
    if (/[\p{Script=Han}]/u.test(word)) {
      if (word.length > 1 && word.length <= 24) positive.add(word);
      for (let i = 1; i < word.length; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (!ignored.has(pair)) positive.add(pair);
      }
    } else if (word.length > 1 || /^\d$/.test(word)) positive.add(word);
  }
  for (const group of aliases)
    if (group.some((x) => positive.has(x))) for (const alias of group) positive.add(alias);
  return {
    positive: [...positive].slice(0, 48),
    negative,
    anchors: mode === "inject" ? questionAnchors(named) : [],
  };
}
function match(text: string, terms: ReturnType<typeof queryTerms>) {
  const normalized = text.toLowerCase();
  if (terms.negative.some((term) => normalized.includes(term))) return 0;
  if (
    terms.anchors.length &&
    !terms.anchors.some((group) =>
      group.every(
        (term) =>
          normalized.includes(term) ||
          aliases.some((pair) => pair.includes(term) && pair.some((x) => normalized.includes(x))),
      ),
    )
  )
    return 0;
  let score = 0;
  for (const term of terms.positive) {
    if (/\d/.test(term)) {
      const tokens = normalized.match(/[a-z0-9]+(?:[-._/][a-z0-9]+)*/g);
      if (!tokens?.includes(term)) return 0;
      score += 5;
    } else if (normalized.includes(term)) score += Math.min(5, term.length);
  }
  return score;
}
export function factRef(f: Fact): EvidenceRef {
  return { kind: "fact", id: f.id, version: String(f.revision ?? 1) };
}
export function messageRef(m: RawMessage): EvidenceRef {
  return { kind: "message", id: m.id, version: sha256Hex(m.content) };
}
function displayable(text: string) {
  return (
    !isBlobText(text) &&
    !/(?:bearer\s+\S+|(?:sk-|helm_live_)[\w-]{8,}|(?:password|api[_-]?key|密码)\s*[:=])/i.test(text)
  );
}
export function rankFacts(
  facts: Fact[],
  query: string | ReturnType<typeof queryTerms>,
  now: Date,
  history = false,
) {
  const terms = typeof query === "string" ? queryTerms(query) : query;
  return facts
    .flatMap((f) => {
      if (
        f.disabled ||
        f.status !== "active" ||
        (!history && (f.expiredAt || (f.invalidAt && f.invalidAt <= now) || f.validFrom > now)) ||
        !displayable(f.factText)
      )
        return [];
      const lexical = match(f.subjectKey + " " + f.factText, terms);
      if (!lexical) return [];
      const age = Math.max(0, +now - +(f.referencedAt ?? f.validFrom)) / 86400000;
      const score =
        lexical +
        (f.pinned ? 2 : 0) +
        0.5 ** (age / 30) * (f.importance + Math.min(1, Math.log1p(f.referenceCount) / 5));
      return [{ f, score }];
    })
    .sort(
      (a, b) =>
        b.score - a.score || +b.f.validFrom - +a.f.validFrom || a.f.id.localeCompare(b.f.id),
    )
    .map((x) => x.f);
}

const completion = /(?:任务已完成|目标已完成|已经解决|取消任务|done with|task completed)/i;

export async function shortTerm(
  store: MemoryStore,
  scope: EvidenceScope,
  now: Date,
  window?: Map<string, number>,
  query?: string,
) {
  if (!scope.threadId || !store.evidenceMessages || (query && completion.test(query))) return [];
  const rows = await store.evidenceMessages({ ...scope, limit: 12, since: +now - 86400000 });
  // Compaction is a hint, never an authority. Only recall a still-retained
  // user turn covered by an active observation, never its unverified prose.
  const recap =
    /(?:what did we discuss|recap our conversation|刚才聊|刚才讨论|回顾.{0,6}对话)/i.test(
      query ?? "",
    );
  const terms = queryTerms(query ?? "");
  const anchors = new Set<string>();
  if (query && rows.length && store.listInjectionObservationsPage) {
    const observations = await store.listInjectionObservationsPage({
      accountId: scope.accountId,
      threadId: scope.threadId,
      limit: 12,
      offset: 0,
      order: "newest",
    });
    for (const o of observations) {
      if ((o.status ?? "active") !== "active" || o.expiredAt || o.threadId !== scope.threadId)
        continue;
      for (const id of o.sourceMessageRange) anchors.add(id);
    }
  }
  const kept: RawMessage[] = [];
  const seen = new Set(window?.keys());
  for (const m of rows) {
    if (m.role !== "user") continue;
    if (completion.test(m.content)) break;
    const goal =
      m.content.length <= 512 &&
      /(?:当前目标|卡在|卡点|临时|本次仅|这次只|暂时|blocked by|current goal)/i.test(m.content);
    const quoted = anchors.has(m.id) && (recap || match(m.content.slice(0, 512), terms) >= 4);
    if ((!goal && !quoted) || !displayable(m.content)) continue;
    const hash = sha256Hex(m.content);
    if (seen.has(hash)) continue;
    seen.add(hash);
    kept.push(m);
    if (kept.length >= 3) break;
  }
  return kept.reverse();
}
export async function findEvidence(
  store: MemoryStore,
  scope: EvidenceScope,
  input: z.input<typeof EvidenceQuerySchema>,
  external?: EvidenceSource,
  semantic: Fact[] = [],
) {
  const args = EvidenceQuerySchema.parse(input);
  const since = args.since ? Date.parse(args.since) : undefined;
  const until = args.until ? Date.parse(args.until) : undefined;
  const terms = queryTerms(args.query);
  const matchesTime = (d: Date) =>
    (since === undefined || +d >= since) && (until === undefined || +d < until);
  const hits: EvidenceHit[] = [];
  const degraded: string[] = [];
  if ((args.source === "all" || args.source === "fact") && store.listFacts) {
    const now = new Date();
    const candidates = (
      await store.listFacts({
        ...scope,
        evidence: {
          terms: terms.positive,
          since,
          until,
          currentAt: args.history ? undefined : +now,
        },
        status: args.history ? "all" : "active",
        offset: 0,
        limit: 256,
      })
    ).rows;
    const allowed = (f: Fact) =>
      f.ownerId === scope.accountId &&
      f.projectId === scope.projectId &&
      (!scope.resourceId || f.resourceId === scope.resourceId) &&
      (!scope.threadId || f.threadId === scope.threadId) &&
      matchesTime(f.validFrom) &&
      !f.disabled &&
      f.status === "active" &&
      displayable(f.factText) &&
      (args.history || (!f.expiredAt && (!f.invalidAt || f.invalidAt > now) && f.validFrom <= now));
    const ranked = rankFacts(candidates.filter(allowed), args.query, now, args.history);
    const unique = new Map(ranked.map((f) => [f.id, f]));
    for (const f of semantic) {
      if (!allowed(f) || unique.has(f.id)) continue;
      const text = (f.subjectKey + " " + f.factText).toLowerCase();
      if (
        terms.negative.some((t) => text.includes(t)) ||
        terms.positive.some(
          (t) => /\d/.test(t) && !text.match(/[a-z0-9]+(?:[-._/][a-z0-9]+)*/g)?.includes(t),
        )
      )
        continue;
      unique.set(f.id, f);
    }
    for (const f of unique.values()) {
      hits.push({
        ref: factRef(f),
        author: f.source?.author ?? "unknown",
        at: f.validFrom.toISOString(),
        invalidAt: f.invalidAt?.toISOString() ?? null,
        excerpt: f.factText.slice(0, 240),
        ...(f.source?.messageId && f.source.version
          ? {
              original: {
                kind: "message" as const,
                id: f.source.messageId,
                version: f.source.version,
              },
            }
          : {}),
      });
    }
  }
  if ((args.source === "all" || args.source === "message") && store.evidenceMessages) {
    const rows = await store.evidenceMessages({ ...scope, since, until, limit: 256 });
    for (const m of rows) {
      if (
        !displayable(m.content) ||
        !match(m.content, terms) ||
        hits.some((h) => h.original?.id === m.id)
      )
        continue;
      const pos =
        terms.positive.map((t) => m.content.toLowerCase().indexOf(t)).find((i) => i >= 0) ?? 0;
      hits.push({
        ref: messageRef(m),
        author: m.role,
        at: m.createdAt.toISOString(),
        excerpt: m.content.slice(Math.max(0, pos - 64), pos + 176),
      });
    }
  }
  if (args.source === "all" || args.source === "agentcrew") {
    if (external) {
      try {
        hits.push(...(await external.search(scope, args)));
      } catch {
        degraded.push("agentcrew_unavailable");
      }
    } else if (args.source === "agentcrew") degraded.push("agentcrew_unavailable");
  }
  const end = args.offset + args.limit;
  return { hits: hits.slice(args.offset, end), next: hits.length > end ? end : null, degraded };
}
export async function openEvidence(
  store: MemoryStore,
  scope: EvidenceScope,
  input: z.input<typeof EvidenceOpenSchema>,
  external?: EvidenceSource,
) {
  const { ref, offset, limit } = EvidenceOpenSchema.parse(input);
  let text: string | null = null;
  if (ref.kind === "fact") {
    const f = await store.getFactById?.({ accountId: scope.accountId, id: ref.id });
    if (
      f &&
      f.ownerId === scope.accountId &&
      f.projectId === scope.projectId &&
      (!scope.resourceId || f.resourceId === scope.resourceId) &&
      (!scope.threadId || f.threadId === scope.threadId) &&
      !f.disabled &&
      f.status === "active" &&
      factRef(f).version === ref.version
    )
      text = f.factText;
  } else if (ref.kind === "message") {
    const [m] = (await store.evidenceMessages?.({ ...scope, id: ref.id, limit: 1 })) ?? [];
    if (m && m.id === ref.id && messageRef(m).version === ref.version) text = m.content;
  } else if (ref.kind === "agentcrew" && external) {
    try {
      const remote = await external.open(scope, ref, offset, limit);
      return remote && displayable(remote.text) ? { ...remote, ref } : null;
    } catch {
      return null;
    }
  }
  if (!text || !displayable(text) || offset >= text.length) return null;
  const end = Math.min(text.length, offset + limit);
  return { text: text.slice(offset, end), ref, next: end < text.length ? end : null };
}
