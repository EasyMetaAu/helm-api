import { type EvidenceHit, type EvidenceQuerySchema, findEvidence, openEvidence } from "@helm/core";
import { z } from "zod";
import type { MemoryToolContext } from "./tools.js";

const choice = z
  .object({ index: z.number().int().min(0).max(7), version: z.string(), at: z.string().nullable() })
  .strict();
const selection = z.object({ selected: z.array(choice).max(4) }).strict();
const rewrite = z.object({ terms: z.array(z.string().trim().min(2).max(40)).max(3) }).strict();
export type Assistant = (
  task: "rewrite" | "rank" | "resolve",
  query: string,
  hits: EvidenceHit[],
) => Promise<unknown>;

export async function searchEvidence(
  ctx: MemoryToolContext,
  args: z.infer<typeof EvidenceQuerySchema>,
) {
  const scope = { accountId: ctx.accountId, projectId: ctx.defaultProjectId! };
  if (args.strategy === "lexical" || args.source === "agentcrew")
    return findEvidence(ctx.store, scope, args, ctx.source);
  const degraded: string[] = [];
  const assisted = args.strategy === "assisted";
  if (assisted && !ctx.assist) degraded.push("model_not_authorized");
  const vector = async () => {
    if (args.source === "message" || !ctx.recall.enabled) return [];
    if (!ctx.embedder || !ctx.store.searchFacts) {
      degraded.push("no_vector");
      return [];
    }
    try {
      const [v] = await ctx.embedder.embed([args.query]);
      if (!v || v.length !== ctx.vectorDimensions || !v.every(Number.isFinite)) {
        degraded.push("vector_dimensions");
        return [];
      }
      if (!ctx.vectorModel) {
        degraded.push("no_vector");
        return [];
      }
      return await ctx.store.searchFacts({
        ...scope,
        queryText: "",
        embeddingModel: ctx.vectorModel,
        queryEmbedding: v,
        limit: 20,
        now: ctx.now(),
        scoreConfig: ctx.scoreConfig,
      });
    } catch {
      degraded.push("vector_unavailable");
      return [];
    }
  };
  const candidates = await vector();
  let local = await findEvidence(
    ctx.store,
    scope,
    { ...args, offset: 0, limit: 25, source: args.source },
    ctx.source,
    candidates,
  );
  const external = local.hits.filter((h) => h.ref.kind === "agentcrew");
  let hits = local.hits.filter((h) => h.ref.kind !== "agentcrew");
  const processor = ctx.assist;
  // No generated answer, no untrusted source material, and no model-specified
  // project, reference, SQL filter or date. Only known candidate positions.
  if (assisted && processor) {
    try {
      if (!hits.length && !external.length && args.source !== "message") {
        const expansion = rewrite.safeParse(await processor("rewrite", args.query, []));
        if (!expansion.success) degraded.push("invalid_rewrite");
        else if (expansion.data.terms.length) {
          local = await findEvidence(ctx.store, scope, {
            ...args,
            query: [args.query, ...expansion.data.terms].join(" "),
            source: "fact",
            limit: 8,
            offset: 0,
          });
          hits = local.hits;
        }
      }
      if (hits.length) {
        const pool = hits.slice(0, 8);
        const sources = new Set(
          pool
            .map((h) => h.original?.id ?? (h.ref.kind === "message" ? h.ref.id : undefined))
            .filter(Boolean),
        );
        const strong = (args.history && pool.some((h) => h.invalidAt)) || sources.size > 1;
        const result = selection.safeParse(
          await processor(strong ? "resolve" : "rank", args.query, pool),
        );
        const picked = result.success ? result.data.selected : [];
        if (
          !result.success ||
          new Set(picked.map((x) => x.index)).size !== picked.length ||
          picked.some((x) => {
            const h = pool[x.index];
            return !h || h.at !== x.at || h.ref.version !== x.version;
          })
        ) {
          degraded.push("invalid_selection");
          hits = [];
        } else hits = picked.map((x) => pool[x.index]!);
      }
    } catch {
      degraded.push("model_unavailable");
      hits = [];
    }
    // At most four selected references. Re-read after asynchronous inference so
    // corrections, expiry or revocation during the call cannot revive an excerpt.
    const verified = [];
    for (const h of hits) {
      const page = await openEvidence(ctx.store, scope, { ref: h.ref, limit: 240 });
      if (page) verified.push(h);
    }
    hits = verified;
  }
  if (ctx.valid && !(await ctx.valid()))
    return { hits: [], degraded: ["scope_changed"], next: null };
  // External results cannot be sent for model processing. Reauthorize them
  // after inference, including an otherwise valid cached search page.
  const remote =
    external.length && assisted
      ? await findEvidence(
          ctx.store,
          scope,
          { ...args, source: "agentcrew", limit: 25, offset: 0 },
          ctx.source,
        )
      : null;
  const all = [...hits, ...(remote?.hits ?? external)];
  const end = args.offset + args.limit;
  return {
    hits: all.slice(args.offset, end),
    next: end < all.length ? end : null,
    degraded: [...new Set([...local.degraded, ...degraded, ...(remote?.degraded ?? [])])],
  };
}
