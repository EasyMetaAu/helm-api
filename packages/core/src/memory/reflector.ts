import type { MemoryFactInput, Observation, Reflection, ReflectionScope } from "@helm/shared";
import type { MemoryFactReconcileResult, MemoryStore } from "../store/ports.js";
import { buildReconciledFactBatch } from "./forgetting/facts.js";
import { updateClaimedJobStatus } from "./job-lease.js";

// ponytail: skip oversized legacy scopes; replace with bounded incremental merging when required.
const MAX_REFLECTOR_OBSERVATIONS = 512;

// Background Reflector (docs/08 Phase 2 "observational-memory MVP"). This is an OFF-the-main-
// request-path job: a scheduler triggers it PERIODICALLY to merge a scope's many
// observations into ONE stable, slowly-changing, VERSIONED reflection — the
// cache-friendly "stable layer" the inject phase prefixes onto context. It never
// runs synchronously inside a request and must NEVER throw to a caller (fail-open,
// CLAUDE.md principle 3): failure is recorded on the job + logged. Framework-
// agnostic: the merger (LLM or stub), store, clock and cost sink are all
// dependency-injected; this module imports no web framework and never touches
// routing/lane state (memory is a MIDDLEWARE).

// A background job: a pointer to the scope whose observations should be merged.
// Scope is project / resource / thread (one or more levels, docs/08 storage
// model). Enqueued by the periodic scheduler, consumed asynchronously by a worker.
export interface ReflectorJob {
  jobId: string;
  leaseGeneration?: number;
  scope: ReflectionScope;
}

// docs/12 P6 — one discrete fact the extractor produced from a scope's
// observations (spec pass 2). The extractor returns RAW strings; the Reflector
// derives the DETERMINISTIC subject_key + content_hash itself (so the
// supersede/dedup keys never depend on the LLM — the open-question resolved as
// deterministic-from-tags/subject). Like `merge`/`summarize`, the real LLM behind
// this interface is still deferred (docs/08), so a deterministic stub is correct.
export interface ExtractedFact {
  source?: MemoryFactInput["source"];
  subjectText: string; // the topic; normalized into subject_key for same-subject supersede
  factText: string; // the atomic assertion; hashed for idempotent ingest
  // docs/12 (Codex review fix) — the time the fact BECAME TRUE, taken from the
  // SUPPORTING observation's observed_at, NOT the wall-clock processing time. The
  // supersede predicate is `valid_from < new.valid_from`, so stamping every fact
  // with `now` made same-run facts un-supersedable (all equal) and let a stale
  // observation processed late expire a genuinely newer fact. Optional for backward
  // compat: the Reflector falls back to `now` when an extractor omits it.
  validFrom?: Date;
  // Optional audit trail back to the source observation range.
  sourceObservationRange?: [string, string];
}

// docs/12 P6 — the consolidate-config subset the Reflector reads (structural, so
// reflector stays a leaf and never imports the config loader). z.infer of the P1
// `ForgettingSchema.consolidate` is assignable to this. Keys are snake_case to
// mirror the YAML / config shape exactly.
export interface ReflectorForgettingConfig {
  readonly enabled: boolean;
  readonly consolidate: {
    readonly trigger_tokens: number; // extract facts when active-obs token sum ≥ this
    readonly max_facts_per_subject: number; // hard cap per subject_key regardless of extractor output
  };
}

export interface ReflectorDeps {
  authorized?: (scope: ReflectionScope) => Promise<boolean>;
  memoryStore: MemoryStore;
  // Merge a scope's active observations (+ the existing reflection, so it can
  // EVOLVE rather than rewrite) into new reflection text. Injected so tests use a
  // deterministic stub and production uses an LLM. `now` lets the merge embed a
  // stable time anchor. Same input MUST yield the same text (stability).
  merge: (input: {
    observations: Observation[];
    previousReflection: Reflection | null;
    now: Date;
  }) => Promise<{ reflectionText: string; tokenEstimate: number }>;
  // Reflector tokens are a SEPARATE cost bucket (docs/08 "cost accounting"): they must
  // NOT be hidden inside actor/observer/provider execution cost.
  costSink: (bucket: "reflector", tokens: number) => void;
  // Injected clock — the new reflection's updated_at + the merge's time anchor
  // come from here.
  now: () => Date;
  log: (line: string, meta?: object) => void;
  // docs/12 P6 (OPTIONAL — gated + additive). Extract discrete facts from a
  // scope's observations (the Reflector's new sibling output). Injected exactly
  // like `merge`: a deterministic stub in tests, an LLM later (still deferred,
  // docs/08). Only invoked when `forgetting.enabled` AND the active-observation
  // token sum crosses `consolidate.trigger_tokens`; absent dep ⇒ no extraction
  // (opt-in). Fail-open: a throw here NEVER breaks the reflection write.
  extractFacts?: (input: {
    observations: Observation[];
    previousReflection: Reflection | null;
    now: Date;
  }) => Promise<ExtractedFact[]>;
  // docs/12 P6 (OPTIONAL). The forgetting config subset that gates extraction.
  // Absent ⇒ disabled (byte-identical to today — the gating lever). z.infer of
  // ForgettingSchema is assignable.
  forgetting?: ReflectorForgettingConfig;
  // OPTIONAL token estimator for the consolidate trigger (active-obs token sum).
  // Defaults to ~4 chars/token, matching the Observer's estimate (observer.ts).
  // Deterministic + pure; only consulted when extraction is gated on.
  estimateTokens?: (text: string) => number;
}

export interface ReflectorResult {
  reflectionId: string | null;
  version: number | null;
  changed: boolean;
}

// The reflection TARGET is the highest scope level inject actually READS BACK.
// inject loads reflections as getReflection({accountId, projectId}) and
// ({accountId, resourceId}) — EXACT matches where absent levels are NULL (the
// docs/08 assembly order has only those two reflection slots). A job scope may
// also carry a thread anchor: writing it verbatim would pin the reflection to
// the thread and make it permanently invisible to the next inject. project >
// resource; a scope with neither is rejected by runReflectorJob. EXPORTED so
// the worker promotes reflector jobs ALREADY at the target level (cross-thread
// promotions for the same project then dedupe to one queue row).
export function reflectionTargetScope(scope: ReflectionScope): ReflectionScope {
  if (scope.projectId !== undefined) {
    return { accountId: scope.accountId, projectId: scope.projectId };
  }
  if (scope.resourceId !== undefined) {
    return { accountId: scope.accountId, resourceId: scope.resourceId };
  }
  return scope;
}

// Take a scope's active observations + the current reflection, merge them, and —
// ONLY when the merged text actually changed — write a version+1 reflection. If
// the text is identical the version is NOT bumped and no row is written, keeping
// the injected prefix stable + cache-friendly (docs/08 "reflections should be stable and slow-changing").
// Reflector tokens are booked into the 'reflector' bucket. Success OR failure both
// update memory_jobs.status; failure is recorded + logged and NEVER thrown
// (fail-open — Reflector failure never affects any in-flight request).
export async function runReflectorJob(
  job: ReflectorJob,
  deps: ReflectorDeps,
): Promise<ReflectorResult> {
  try {
    if (job.scope.projectId === undefined && job.scope.resourceId === undefined) {
      throw new Error("reflector scope requires projectId or resourceId");
    }
    // BOTH reads happen at the TARGET level: the reflection slot the next inject
    // hydrates from, and the observations AGGREGATED ACROSS every thread of that
    // project/resource (the store joins threads by owner + scope id). Merging
    // only the promoting thread's observations would make the project reflection
    // last-writer-wins per thread.
    const target = reflectionTargetScope(job.scope);
    if (deps.authorized && !(await deps.authorized(target)))
      throw new Error("memory grant expired");
    const boundedRead = deps.memoryStore.listActiveObservationsBounded;
    const observationCount =
      deps.memoryStore.getObservationCount === undefined
        ? null
        : await deps.memoryStore.getObservationCount(target);
    if (
      boundedRead === undefined &&
      observationCount !== null &&
      observationCount > MAX_REFLECTOR_OBSERVATIONS
    ) {
      if (deps.memoryStore.commitReflectionJob !== undefined) {
        const committed = await deps.memoryStore.commitReflectionJob(job.jobId, {
          leaseGeneration: job.leaseGeneration ?? 0,
          target,
          reflection: { action: "unchanged" },
          facts: [],
          now: deps.now(),
        });
        if (committed === null) {
          deps.log("memory.reflector.stale", { scope: job.scope, target_scope: target });
          return { reflectionId: null, version: null, changed: false };
        }
      } else {
        await updateClaimedJobStatus(deps.memoryStore, job, "done");
      }
      deps.log("memory.reflector.history_skipped", {
        scope: job.scope,
        target_scope: target,
        max_observations: MAX_REFLECTOR_OBSERVATIONS,
      });
      return { reflectionId: null, version: null, changed: false };
    }
    // docs/12 (P5/P6 correctness) — the Reflector merges + extracts facts from
    // ACTIVE observations ONLY. `listObservations` returns every status (the
    // archived/pruned rows still serve as raw-coverage markers for inject/observer),
    // so a decayed (archived) or retention-tombstoned (pruned) observation would
    // otherwise leak back into a long-lived reflection or fact — "forgotten" memory
    // resurrecting through the back door. Filter here, unconditionally: with
    // forgetting OFF every row is `active` so this is a pure no-op (byte-identical
    // to today); with it ON, hidden rows stay hidden everywhere, not just in inject.
    const allObservations =
      boundedRead === undefined
        ? await deps.memoryStore.listObservations(target)
        : await boundedRead.call(deps.memoryStore, target, MAX_REFLECTOR_OBSERVATIONS);
    const observations = allObservations.filter(
      (o) => (o.status ?? "active") === "active" && (o.expiredAt ?? null) === null,
    );
    const previousReflection = await deps.memoryStore.getReflection(target);

    if (observations.length === 0) {
      // docs/12 (Codex review fix) — a scope whose ACTIVE observation set is now empty
      // has been fully FORGOTTEN (everything decayed/pruned). The previous reflection
      // is a derived cache of those gone observations, so keeping it would inject
      // forgotten content indefinitely. ARCHIVE it (soft-invalidate — getReflection
      // then returns null) instead of returning it unchanged. reflectionText's min(1)
      // forbids writing an "empty" reflection, so archival is the clear-out mechanism.
      // DOUBLE-gated (Codex review fix II): on `forgetting.enabled` — only the
      // forgetting machinery can empty a scope's active set, and with the flag OFF
      // an ordinary reflector job over a no-observation scope must keep its existing
      // reflection exactly as the base behaviour did (enabled:false = byte-identical)
      // — AND on the optional store method (absent ⇒ pre-phase store, legacy no-op).
      const shouldArchive = deps.forgetting?.enabled === true && previousReflection !== null;
      if (deps.memoryStore.commitReflectionJob !== undefined) {
        const committed = await deps.memoryStore.commitReflectionJob(job.jobId, {
          leaseGeneration: job.leaseGeneration ?? 0,
          target,
          reflection: { action: shouldArchive ? "archive" : "unchanged" },
          facts: [],
          now: deps.now(),
        });
        if (committed === null) {
          deps.log("memory.reflector.stale", { scope: job.scope, target_scope: target });
          return { reflectionId: null, version: null, changed: false };
        }
        if (shouldArchive) {
          deps.log("memory.reflector.archived_empty_scope", {
            scope: job.scope,
            target_scope: target,
            archived_reflection_id: previousReflection.id,
          });
          return { reflectionId: null, version: null, changed: true };
        }
        deps.log("memory.reflector.noop_no_observations", { scope: job.scope });
        return {
          reflectionId: previousReflection?.id ?? null,
          version: previousReflection?.version ?? null,
          changed: false,
        };
      }
      if (
        shouldArchive &&
        previousReflection !== null &&
        deps.memoryStore.archiveReflections !== undefined
      ) {
        await deps.memoryStore.archiveReflections(target);
        await updateClaimedJobStatus(deps.memoryStore, job, "done");
        deps.log("memory.reflector.archived_empty_scope", {
          scope: job.scope,
          target_scope: target,
          archived_reflection_id: previousReflection.id,
        });
        return { reflectionId: null, version: null, changed: true };
      }
      // No previous reflection (or no archive support) — nothing to merge or clear.
      await updateClaimedJobStatus(deps.memoryStore, job, "done");
      deps.log("memory.reflector.noop_no_observations", { scope: job.scope });
      return {
        reflectionId: previousReflection?.id ?? null,
        version: previousReflection?.version ?? null,
        changed: false,
      };
    }

    const now = deps.now();
    const { reflectionText, tokenEstimate } = await deps.merge({
      observations,
      // Forgetting rebuilds from the active bounded set only. Feeding the stale
      // reflection back into the model can resurrect archived content.
      previousReflection: deps.forgetting?.enabled === true ? null : previousReflection,
      now,
    });

    // Book Reflector tokens into their OWN bucket — never the provider/actor/
    // observer one (docs/08 cost accounting). We always do this when the merge
    // ran, since it consumed tokens even if the text turned out unchanged.
    deps.costSink("reflector", tokenEstimate);

    // Extract facts as DATA first. Production adapters publish this batch together
    // with the reflection + job completion in one fenced transaction below.
    if (deps.authorized && !(await deps.authorized(target)))
      throw new Error("memory grant expired");
    const facts = await extractFactBatch({ deps, target, observations, previousReflection, now });
    const unchanged =
      previousReflection !== null && previousReflection.reflectionText === reflectionText;
    const highWater = unchanged
      ? previousReflection.version
      : deps.memoryStore.getReflectionVersionHighWater !== undefined
        ? await deps.memoryStore.getReflectionVersionHighWater(target)
        : (previousReflection?.version ?? 0);
    const nextVersion = unchanged
      ? previousReflection.version
      : Math.max(highWater, previousReflection?.version ?? 0) + 1;

    if (deps.authorized && !(await deps.authorized(target)))
      throw new Error("memory grant expired");
    if (deps.memoryStore.commitReflectionJob !== undefined) {
      const committed = await deps.memoryStore.commitReflectionJob(job.jobId, {
        leaseGeneration: job.leaseGeneration ?? 0,
        target,
        reflection: unchanged
          ? { action: "unchanged" }
          : {
              action: "upsert",
              reflectionText,
              version: nextVersion,
              tokenEstimate,
              updatedAt: now,
            },
        facts,
        now,
      });
      if (committed === null) {
        deps.log("memory.reflector.stale", { scope: job.scope, target_scope: target });
        return { reflectionId: null, version: null, changed: false };
      }
      logFactCommit(deps, target, facts, committed.facts);
      if (unchanged) {
        deps.log("memory.reflector.unchanged", { scope: job.scope, version: nextVersion });
        return {
          reflectionId: previousReflection.id,
          version: nextVersion,
          changed: false,
        };
      }
      deps.log("memory.reflector.merged", {
        scope: job.scope,
        target_scope: target,
        reflection_id: committed.reflectionId,
        version: nextVersion,
        observation_count: observations.length,
      });
      return { reflectionId: committed.reflectionId, version: nextVersion, changed: true };
    }

    // Legacy fake/pre-phase stores retain the old two-call behavior. Real adapters
    // implement commitReflectionJob and never take this non-atomic fallback.
    await persistFactsLegacy(deps, target, facts, now);
    if (unchanged) {
      await updateClaimedJobStatus(deps.memoryStore, job, "done");
      deps.log("memory.reflector.unchanged", { scope: job.scope, version: nextVersion });
      return {
        reflectionId: previousReflection.id,
        version: nextVersion,
        changed: false,
      };
    }
    const reflectionId = await deps.memoryStore.upsertReflection({
      ...target,
      reflectionText,
      version: nextVersion,
      tokenEstimate,
      updatedAt: now,
    });
    await updateClaimedJobStatus(deps.memoryStore, job, "done");
    deps.log("memory.reflector.merged", {
      scope: job.scope,
      target_scope: target,
      reflection_id: reflectionId,
      version: nextVersion,
      observation_count: observations.length,
    });
    return { reflectionId, version: nextVersion, changed: true };
  } catch (err) {
    // fail-open: Reflector failure must never bubble to the request path. Record
    // it on the job + log; this runs off the main request path entirely.
    const message = err instanceof Error ? err.message : String(err);
    try {
      await updateClaimedJobStatus(deps.memoryStore, job, "failed", message);
    } catch (updateErr) {
      // Even the failure bookkeeping is best-effort — still never throw.
      deps.log("memory.reflector.job_update_failed", {
        scope: job.scope,
        error: updateErr instanceof Error ? updateErr.message : String(updateErr),
      });
    }
    deps.log("memory.reflector.failed", { scope: job.scope, error: message });
    return { reflectionId: null, version: null, changed: false };
  }
}

// Default token estimate (~4 chars/token), matching the Observer's estimate
// (observer.ts estimateObserverTokens). Pure + deterministic.
function defaultEstimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// Build the optional fact batch without publishing it. Production stores commit
// these facts atomically with reflection output and job completion.
//
// Gates (ALL must hold, else a silent no-op):
//   - forgetting.enabled (the master lever — off ⇒ byte-identical to today);
//   - an extractFacts dep is wired (opt-in, additive — pre-phase callers omit it);
//   - the store implements insertFactsReconciled (optional on the port);
//   - the active-observation token sum ≥ consolidate.trigger_tokens (the
//     buffer-flush trigger — never per request).
//
// Determinism: the extractor returns RAW {subjectText, factText}; the Reflector
// derives subject_key + content_hash ITSELF via the pure helpers, so the
// supersede/dedup keys never depend on the LLM. Facts are capped at
// max_facts_per_subject PER subject_key (the spec's hard cap regardless of
// extractor output). The fact scope mirrors the reflection TARGET (project >
// resource > thread), and validFrom = now (the fact became known at this run).
async function extractFactBatch(args: {
  deps: ReflectorDeps;
  target: ReflectionScope;
  observations: Observation[];
  previousReflection: Reflection | null;
  now: Date;
}): Promise<MemoryFactInput[]> {
  const { deps, target, observations, previousReflection, now } = args;
  const { extractFacts, forgetting } = deps;
  // Gate 1–3: flag on, extractor wired, store capable.
  if (forgetting?.enabled !== true) return [];
  if (extractFacts === undefined) return [];
  if (
    deps.memoryStore.commitReflectionJob === undefined &&
    deps.memoryStore.insertFactsReconciled === undefined
  ) {
    return [];
  }

  try {
    // Gate 4: the buffer-flush token trigger — active-observation token sum.
    const estimate = deps.estimateTokens ?? defaultEstimateTokens;
    const tokenSum = observations.reduce((sum, o) => sum + estimate(o.observationText), 0);
    if (tokenSum < forgetting.consolidate.trigger_tokens) return [];

    const extracted = await extractFacts({ observations, previousReflection, now });
    if (extracted.length === 0) return [];

    // Normalize + cap + supersede-order via the shared deterministic builder (also
    // used by the Observer's raw-message eager path, so both derive subject_key +
    // content_hash identically). validFrom falls back to `now` for a stub that omits
    // it; subject/fact text that strips to nothing is dropped.
    const scope: { projectId?: string; resourceId?: string; threadId?: string } = {};
    if (target.projectId !== undefined) scope.projectId = target.projectId;
    if (target.resourceId !== undefined) scope.resourceId = target.resourceId;
    if (target.threadId !== undefined) scope.threadId = target.threadId;

    const facts = buildReconciledFactBatch({
      extracted,
      ownerId: target.accountId,
      scope,
      cap: forgetting.consolidate.max_facts_per_subject,
      fallbackNow: now,
    });
    return facts;
  } catch (err) {
    deps.log("memory.reflector.facts_failed", {
      target_scope: target,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

function logFactCommit(
  deps: ReflectorDeps,
  target: ReflectionScope,
  facts: MemoryFactInput[],
  reconciled: MemoryFactReconcileResult,
): void {
  if (facts.length === 0) return;
  deps.log("memory.reflector.facts_extracted", {
    target_scope: target,
    fact_count: facts.length,
    inserted: reconciled.insertedIds.length,
    resurrected: reconciled.resurrectedIds?.length ?? 0,
    superseded: reconciled.supersededIds.length,
  });
}

async function persistFactsLegacy(
  deps: ReflectorDeps,
  target: ReflectionScope,
  facts: MemoryFactInput[],
  now: Date,
): Promise<void> {
  if (facts.length === 0 || deps.memoryStore.insertFactsReconciled === undefined) return;
  const scope = {
    ...(target.projectId !== undefined ? { projectId: target.projectId } : {}),
    ...(target.resourceId !== undefined ? { resourceId: target.resourceId } : {}),
    ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
  };
  try {
    const reconciled = await deps.memoryStore.insertFactsReconciled({
      accountId: target.accountId,
      scope,
      facts,
      now,
    });
    logFactCommit(deps, target, facts, reconciled);
  } catch (err) {
    deps.log("memory.reflector.facts_failed", {
      target_scope: target,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
