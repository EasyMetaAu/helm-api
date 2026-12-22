import { randomUUID } from "node:crypto";
import {
  buildReconciledFactBatch,
  clientThreadIdFromStorageId,
  type MemoryAdminStats,
  type MemoryAdminStatsScope,
  MemoryFactContentHashConflictError,
  projectScopedThreadId,
} from "@helm/core";
import {
  effectiveMemoryProjectId,
  type Fact,
  type FactListStatus,
  MemoryFactCreateSchema,
  MemoryFactPatchSchema,
  MemoryReflectionPatchSchema,
  type MemoryScopeSummary,
  type Reflection,
} from "@helm/shared";
import type { Context, Hono } from "hono";
import type { AppEnv } from "../../app.js";
import { type MemoryAdminStore, supportsMemoryAdmin } from "../mcp/tools.js";
import type { AdminApiDeps } from "./deps.js";

// /admin/api/memory — manage the long-tier memory (facts + reflections) the
// gateway accumulates (docs/13). Behind the admin basicAuth like every other
// /admin/api/* route. This is a MANAGEMENT surface: reads expose superseded /
// archived / pruned rows (status filter), edits recompute content_hash (409 on
// collision), deletes are SOFT. Pure HTTP↔domain glue (Principle 1): all IO is in
// deps.memoryStore. Returns 503 when no capable memory store is wired (fail-closed
// for the surface — distinct from the routing hot path, which never 5xx's).

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MEMORY_STATS_CACHE_TTL_MS = 10_000;
const FACT_STATUSES = new Set(["active", "superseded", "archived", "pruned", "all"]);
const REFLECTION_STATUSES = new Set(["active", "archived", "all"]);

// Resolve the capable store or send a 503. Hono pattern: returns the store, or a
// Response the handler returns directly.
function resolveStore(c: Context<AppEnv>, deps: AdminApiDeps): MemoryAdminStore | Response {
  const store = deps.memoryStore;
  if (store === undefined || !supportsMemoryAdmin(store)) {
    return c.json({ error: "memory store unavailable" }, 503);
  }
  return store;
}

function accountOf(c: Context<AppEnv>, deps: AdminApiDeps): string {
  return c.req.query("accountId") ?? deps.accountId;
}

function intParam(value: string | undefined, def: number, max: number): number {
  if (value === undefined) return def;
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || n < 0) return def;
  return Math.min(n, max);
}

function storageThreadId(
  accountId: string,
  projectId: string | undefined,
  threadId: string,
): string {
  // Client thread ids are opaque. Never infer a physical/legacy id from their
  // shape: values such as `acct:foo` or `v2:n:...` are valid client ids and must
  // remain distinct. Only trusted rows read from the Store are decoded below.
  return projectScopedThreadId(accountId, projectId ?? null, threadId);
}

function clientThreadId(threadId: string | null, accountId: string): string | null {
  return threadId === null ? null : clientThreadIdFromStorageId(threadId, accountId);
}

function factForAdmin(fact: Fact): Fact {
  return { ...fact, threadId: clientThreadId(fact.threadId, fact.ownerId) };
}

function reflectionForAdmin(reflection: Reflection, accountId: string): Reflection {
  return { ...reflection, threadId: clientThreadId(reflection.threadId, accountId) };
}

function scopeForAdmin(scope: MemoryScopeSummary): MemoryScopeSummary {
  return { ...scope, threadId: clientThreadId(scope.threadId, scope.accountId) };
}

// Build the in-account scope filter from query params (each present-only). The
// HTTP boundary accepts client ids; stores only receive project-aware physical
// ids. This is the inverse of the projections above.
function scopeFromQuery(
  c: Context<AppEnv>,
  accountId: string,
): {
  projectId?: string;
  resourceId?: string;
  threadId?: string;
} {
  const scope: { projectId?: string; resourceId?: string; threadId?: string } = {};
  const p = c.req.query("projectId");
  const r = c.req.query("resourceId");
  const t = c.req.query("threadId");
  if (p !== undefined && p !== "") scope.projectId = p;
  if (r !== undefined && r !== "") scope.resourceId = r;
  if (t !== undefined && t !== "") scope.threadId = storageThreadId(accountId, scope.projectId, t);
  return scope;
}

function statsScopeFromQuery(c: Context<AppEnv>, deps: AdminApiDeps): MemoryAdminStatsScope {
  const accountId = c.req.query("accountId");
  return {
    ...(accountId !== undefined && accountId !== "" ? { accountId } : {}),
    ...scopeFromQuery(c, accountId !== undefined && accountId !== "" ? accountId : deps.accountId),
  };
}

function memoryStatsCacheKey(scope: MemoryAdminStatsScope): string {
  return [
    scope.accountId ?? "",
    scope.projectId ?? "",
    scope.resourceId ?? "",
    scope.threadId ?? "",
  ].join("\u0000");
}

function statsJsonBody(stats: MemoryAdminStats): Record<string, unknown> {
  return JSON.parse(JSON.stringify(stats)) as Record<string, unknown>;
}

export function registerMemoryRoutes(app: Hono<AppEnv>, deps: AdminApiDeps): void {
  const estimateTokens = deps.estimateTokens ?? ((text: string) => Math.ceil(text.length / 4));
  const statsCache = new Map<string, { expiresAt: number; body: Record<string, unknown> }>();
  const clearStatsCache = () => statsCache.clear();

  // GET /memory/scopes — the "By Scope" tab: one row per (account,project,
  // resource,thread) group with fact/reflection counts + last-updated.
  app.get("/admin/api/memory/scopes", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const accountId = c.req.query("accountId") ?? undefined;
    const page = await store.listMemoryScopes({
      ...(accountId !== undefined ? { accountId } : {}),
      limit: intParam(c.req.query("limit"), DEFAULT_LIMIT, MAX_LIMIT),
      offset: intParam(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER),
    });
    return c.json({ ...page, rows: page.rows.map(scopeForAdmin) });
  });

  // GET /memory/stats — operational snapshot for the top status panels: queue
  // depth, stale running leases, raw/derived counts, and recent activity. Same
  // scope filters as the table reads; read-only and body-free.
  app.get("/admin/api/memory/stats", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    if (store.getMemoryAdminStats === undefined) {
      return c.json({ error: "memory stats unavailable" }, 503);
    }
    const scope = statsScopeFromQuery(c, deps);
    const key = memoryStatsCacheKey(scope);
    const nowMs = Date.now();
    for (const [cachedKey, entry] of statsCache) {
      if (entry.expiresAt <= nowMs) statsCache.delete(cachedKey);
    }
    const cached = statsCache.get(key);
    if (cached !== undefined && cached.expiresAt > nowMs) return c.json(cached.body);
    const stats = await store.getMemoryAdminStats({ ...scope, now: new Date() });
    const body = statsJsonBody(stats);
    // Decisions have no trusted project dimension. Never label the global sample
    // with a selected account, resource, thread, or project.
    if (Object.keys(scope).length === 0 && deps.telemetry?.queryRecent) {
      try {
        const recent = await deps.telemetry.queryRecent(100);
        const sample = {
          requests: recent.length,
          opportunities: 0,
          hydrated: 0,
          hydratedRequestUsd: null as number | null,
          queued: 0,
          stored: 0,
          failed: 0,
          tokens: 0,
          reasons: {} as Record<string, number>,
        };
        for (const { record } of recent) {
          const m = record.memory;
          if (!m) continue;
          if (m.mode === "inject") sample.opportunities++;
          if (m.memory_hydrated) {
            sample.hydrated++;
            const cost = record.cost_breakdown?.total_usd;
            if (cost != null) sample.hydratedRequestUsd = (sample.hydratedRequestUsd ?? 0) + cost;
          }
          if (m.inbound_status === "queued") sample.queued++;
          if (m.inbound_status === "stored") sample.stored++;
          if (m.inbound_status === "failed" || m.memory_writeback_status === "failed" || m.degraded)
            sample.failed++;
          sample.tokens += m.memory_tokens_injected;
          if (
            m.skip_reason &&
            [
              "load_failed",
              "no_thread",
              "suppressed",
              "no_relevant_evidence",
              "inject_unavailable",
              "disabled",
              "observe_only",
            ].includes(m.skip_reason)
          )
            sample.reasons[m.skip_reason] = (sample.reasons[m.skip_reason] ?? 0) + 1;
        }
        body.sample = sample;
      } catch {
        body.sampleUnavailable = true;
      }
    }
    statsCache.set(key, { expiresAt: nowMs + MEMORY_STATS_CACHE_TTL_MS, body });
    return c.json(body);
  });

  // GET /memory/by-key/:keyId — resolve a key to its memory scope (account +
  // EFFECTIVE project) for the "By Key" tab. The effective project mirrors the
  // request path: an explicit memory_project_id (shared pool) else the key's own
  // id (isolated by key), so this view lists exactly the facts that key reaches.
  // Admin surface is already privileged, so exposing the account here is fine.
  // 404 on unknown key.
  app.get("/admin/api/memory/by-key/:keyId", async (c) => {
    const keyId = c.req.param("keyId");
    const key = await deps.keyStore.getById(keyId);
    if (key === null) return c.json({ error: "key not found" }, 404);
    return c.json({
      key_id: key.key_id,
      accountId: key.account_id,
      projectId: effectiveMemoryProjectId(key),
    });
  });

  // GET /memory/facts — paginated, with status visibility (default 'all' so a
  // management view shows superseded/archived/pruned rows too).
  app.get("/admin/api/memory/facts", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const statusRaw = c.req.query("status") ?? "all";
    if (!FACT_STATUSES.has(statusRaw)) {
      return c.json({ error: `invalid status: ${statusRaw}` }, 400);
    }
    const subjectKey = c.req.query("subjectKey");
    const search = c.req.query("search");
    const accountId = accountOf(c, deps);
    const page = await store.listFacts({
      accountId,
      ...scopeFromQuery(c, accountId),
      status: statusRaw as FactListStatus,
      ...(subjectKey !== undefined && subjectKey !== "" ? { subjectKey } : {}),
      ...(search !== undefined && search !== "" ? { search } : {}),
      limit: intParam(c.req.query("limit"), DEFAULT_LIMIT, MAX_LIMIT),
      offset: intParam(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER),
    });
    return c.json({ ...page, rows: page.rows.map(factForAdmin) });
  });

  // POST /memory/facts — hand-add a fact (the operator authoring memory directly,
  // not the gateway learning it). Scope comes from the SAME query params as the GET
  // (project/resource/thread + accountId), the fact fields from the body. Mirrors the
  // MCP memory_add path: buildReconciledFactBatch derives subject_key + content_hash,
  // insertFactsReconciled dedups by (owner,content_hash) and supersedes the older
  // same-subject row. Returns the created Fact + the reconcile summary so the UI can
  // tell the operator whether it was new / deduped / superseded an older one.
  app.post("/admin/api/memory/facts", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const parsed = MemoryFactCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid fact", issues: parsed.error.issues }, 400);
    }
    const accountId = accountOf(c, deps);
    const scope = scopeFromQuery(c, accountId);
    const now = new Date();
    const facts = buildReconciledFactBatch({
      extracted: [
        {
          subjectText: parsed.data.subjectText,
          factText: parsed.data.factText,
          validFrom: now,
          source: {
            kind: "saved",
            author: "operator",
            at: now.toISOString(),
            eventId: randomUUID(),
          },
        },
      ],
      ownerId: accountId,
      scope,
      cap: 1,
      fallbackNow: now,
    });
    if (facts.length === 0) {
      return c.json({ error: "fact text/subject is empty after normalization" }, 400);
    }
    if (parsed.data.importance !== undefined && facts[0] !== undefined) {
      facts[0].importance = parsed.data.importance;
    }
    const res = (await store.insertFactsReconciled({ accountId, scope, facts, now })) ?? {
      insertedIds: [],
      supersededIds: [],
      resurrectedIds: [],
    };
    if (res.suppressed) return c.json({ error: "topic disabled" }, 409);
    if (res.pendingIds?.length) return c.json({ error: "pending review" }, 409);
    const resurrected = res.resurrectedIds ?? [];
    // The row we just wrote (a fresh insert OR a resurrected one) — return it so the UI
    // can show it without a second round-trip; null only on a pure dedup (no new row).
    const createdId = res.insertedIds[0] ?? resurrected[0] ?? null;
    const fact = createdId !== null ? await store.getFactById({ accountId, id: createdId }) : null;
    clearStatsCache();
    return c.json(
      {
        fact: fact === null ? null : factForAdmin(fact),
        added: res.insertedIds,
        resurrected,
        superseded: res.supersededIds,
        deduped: res.insertedIds.length === 0 && resurrected.length === 0,
      },
      201,
    );
  });

  // GET /memory/facts/:id
  app.get("/admin/api/memory/facts/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const accountId = accountOf(c, deps);
    const fact = await store.getFactById({ accountId, id: c.req.param("id") });
    return fact === null ? c.json({ error: "fact not found" }, 404) : c.json(factForAdmin(fact));
  });

  // PATCH /memory/facts/:id — edit (factText/importance/status/invalidAt). 409 on
  // a content_hash collision; 404 on unknown id.
  app.patch("/admin/api/memory/facts/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const parsed = MemoryFactPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid fact patch", issues: parsed.error.issues }, 400);
    }
    try {
      const updated = await store.updateFact({
        accountId: accountOf(c, deps),
        id: c.req.param("id"),
        patch: parsed.data,
        actor: "operator",
        now: new Date(),
      });
      if (!updated && parsed.data.expectedRevision !== undefined) {
        const current = await store.getFactById({
          accountId: accountOf(c, deps),
          id: c.req.param("id"),
        });
        if (current && current.revision !== parsed.data.expectedRevision)
          return c.json({ error: "Revision changed. Reload before editing." }, 409);
      }
      if (updated !== null) clearStatsCache();
      return updated === null
        ? c.json({ error: "fact not found" }, 404)
        : c.json(factForAdmin(updated));
    } catch (e) {
      if (e instanceof MemoryFactContentHashConflictError) {
        return c.json({ error: e.message }, 409);
      }
      throw e;
    }
  });

  // DELETE /memory/facts/:id — soft delete (status='pruned'). 404 if unknown or
  // already pruned.
  app.delete("/admin/api/memory/facts/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const id = c.req.param("id");
    const deleted = await store.deleteFact({ accountId: accountOf(c, deps), id, now: new Date() });
    if (deleted) clearStatsCache();
    return deleted ? c.json({ deleted: id }) : c.json({ error: "fact not found" }, 404);
  });

  // GET /memory/reflections — paginated; default latest active version per scope.
  app.get("/admin/api/memory/reflections", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const statusRaw = c.req.query("status") ?? "all";
    if (!REFLECTION_STATUSES.has(statusRaw)) {
      return c.json({ error: `invalid status: ${statusRaw}` }, 400);
    }
    const accountId = accountOf(c, deps);
    const page = await store.listReflections({
      accountId,
      ...scopeFromQuery(c, accountId),
      status: statusRaw as "active" | "archived" | "all",
      includeAllVersions: c.req.query("includeAllVersions") === "true",
      limit: intParam(c.req.query("limit"), DEFAULT_LIMIT, MAX_LIMIT),
      offset: intParam(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER),
    });
    return c.json({
      ...page,
      rows: page.rows.map((reflection) => reflectionForAdmin(reflection, accountId)),
    });
  });

  // GET /memory/reflections/:id
  app.get("/admin/api/memory/reflections/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const accountId = accountOf(c, deps);
    const r = await store.getReflectionById({
      accountId,
      id: c.req.param("id"),
    });
    return r === null
      ? c.json({ error: "reflection not found" }, 404)
      : c.json(reflectionForAdmin(r, accountId));
  });

  // PATCH /memory/reflections/:id — edit text in place (no version bump).
  app.patch("/admin/api/memory/reflections/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const parsed = MemoryReflectionPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid reflection patch", issues: parsed.error.issues }, 400);
    }
    const updated = await store.updateReflectionText({
      accountId: accountOf(c, deps),
      id: c.req.param("id"),
      reflectionText: parsed.data.reflectionText,
      tokenEstimate: estimateTokens(parsed.data.reflectionText),
      now: new Date(),
    });
    if (updated !== null) clearStatsCache();
    return updated === null
      ? c.json({ error: "reflection not found" }, 404)
      : c.json(reflectionForAdmin(updated, accountOf(c, deps)));
  });

  // DELETE /memory/reflections/:id — two-stage: an active row soft-deletes
  // (status='archived'); a second delete on an already-archived row hard-purges
  // it. 404 only when the id is genuinely unknown/cross-tenant.
  app.delete("/admin/api/memory/reflections/:id", async (c) => {
    const store = resolveStore(c, deps);
    if (store instanceof Response) return store;
    const id = c.req.param("id");
    const deleted = await store.deleteReflection({
      accountId: accountOf(c, deps),
      id,
      purge: c.req.query("purge") === "true",
    });
    if (deleted) clearStatsCache();
    return deleted ? c.json({ deleted: id }) : c.json({ error: "reflection not found" }, 404);
  });
}
