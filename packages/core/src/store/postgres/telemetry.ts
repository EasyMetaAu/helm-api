import { randomUUID } from "node:crypto";
import { type DecisionRecord, DecisionRecordSchema } from "@helm/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { shapeTelemetryAggregate, shapeTelemetryKeyUsage } from "../aggregate-shape.js";
import { externalizeImages, type PayloadBlob, rehydrateImages } from "../payload-blobs.js";
import { decodePayloadTextChunks, iteratePayloadTextChunks } from "../payload-codec.js";
import { createPayloadResponseWriter } from "../payload-response.js";
import type {
  ApplyAsyncMediaCostInput,
  EncodedRequestPayloadPartRecord,
  InsertPayloadInput,
  InsertTelemetryInput,
  PayloadResponseWriter,
  RecentDecisionRecord,
  RequestPayload,
  RequestPayloadArchiveRow,
  RequestPayloadBlobRecord,
  RequestPayloadMeta,
  RequestPayloadPart,
  RequestPayloadPartRecord,
  RequestPayloadPartStream,
  SessionContinuationRecord,
  SessionEventHead,
  SessionRecord,
  SessionRevisionMetaRecord,
  SessionRevisionPage,
  SessionRevisionPageOptions,
  SessionRevisionRecord,
  TelemetryAggregate,
  TelemetryArchiveRow,
  TelemetryKeyUsage,
  TelemetryPage,
  TelemetryPageQuery,
  TelemetryStore,
  UpsertSessionRevisionInput,
} from "../ports.js";
import { PERSISTED_SESSION_MAX_REVISIONS } from "../ports.js";
import { selectStreamingSessionRevisions } from "../session-page.js";
import { recoveryWindow, retiredSegment } from "../session-retention.js";
import { likeContains } from "../sql-like.js";
import {
  denormalizedDecisionCost,
  validAsyncMediaCostWindow,
  withAsyncMediaCost,
} from "../telemetry-cost.js";
import { traceUsageProjection, traceUsageResults } from "../trace-usage.js";
import type { PgDb } from "./migrate.js";
import {
  payloadBlobs,
  requestPayloadBlobRefs,
  requestPayloadResponseChunks,
  requestPayloads,
  sessionHeadEventHashes,
  sessionRevisionBodyChunks,
  sessionRevisions,
  sessions,
  telemetry,
} from "./schema.js";

// Sentinel left in the slimmed text by externalizeImages; we scan for these to
// know which blobs a stored payload references, so we can pre-fetch them before
// the SYNCHRONOUS rehydrateImages walk (pg reads are async — rehydrate is not).
const BLOB_SHA_RE = /helm-blob:sha256:([0-9a-f]{64})/g;

// The write surface shared by the top-level PgDb handle and a transaction handle:
// both expose `insert(...)`. Typing writePayloadTx against this (not PgDb) lets it
// accept the `tx` drizzle hands the transaction callback (a PgTransaction, which
// lacks the PgDb `$close` lifecycle hook) without an unsound cast.
type PgWriter = Pick<PgDb, "insert" | "delete">;

type TelemetryRow = typeof telemetry.$inferSelect;
type SessionRevisionRow = typeof sessionRevisions.$inferSelect;
type SessionBodyChunkRow = typeof sessionRevisionBodyChunks.$inferSelect;
type SessionBodyChunkInsert = typeof sessionRevisionBodyChunks.$inferInsert;
type SessionBodyPart = "request_delta" | "request_envelope" | "response";
const SESSION_CHUNKS_PER_WRITE = 4;
const SESSION_PRUNE_MARKER = "__helm_pruning__";
const PG_PRUNE_BATCH_ROWS = 16;
const PG_RETENTION_PRUNE_BATCH_ROWS = 1_000;
const PG_PRUNE_TICK_ROWS = 128;
const ORPHAN_CHUNK_TTL_MS = 86_400_000;
const sessionRevisionWireBytes = sql<number>`
  octet_length(${sessionRevisions.sessionRef}) +
  octet_length(${sessionRevisions.requestId}) +
  octet_length(coalesce(${sessionRevisions.parentRequestId}, '')) +
  coalesce(
    ${sessionRevisions.bodyBytes},
    octet_length(${sessionRevisions.requestDeltaJson}) +
    octet_length(${sessionRevisions.requestEnvelopeJson}) +
    octet_length(coalesce(${sessionRevisions.responseJson}, ''))
  ) +
  octet_length(coalesce(${sessionRevisions.responseId}, '')) +
  octet_length(${sessionRevisions.fidelity}) + 64
`;

function resultRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

function* sessionBodyRows(
  input: UpsertSessionRevisionInput,
  parts: readonly SessionBodyPart[],
  generation: string,
): Generator<SessionBodyChunkInsert> {
  const text = {
    request_delta: input.requestDeltaJson,
    request_envelope: input.requestEnvelopeJson,
    response: input.responseJson,
  } as const;
  for (const part of parts) {
    const value = text[part];
    if (value === null) continue;
    for (const chunk of iteratePayloadTextChunks(value)) {
      yield {
        requestId: input.requestId,
        generation,
        part,
        chunkIndex: chunk.chunkIndex,
        codec: chunk.codec,
        rawBytes: chunk.rawBytes,
        bytes: chunk.bytes,
        createdAt: input.createdAt.getTime(),
      };
    }
  }
}

function decodeSessionRevisionRow(
  row: SessionRevisionRow,
  chunks: readonly SessionBodyChunkRow[] = [],
): SessionRevisionRecord {
  const { bodyBytes: _, requestBodyGeneration: __, responseBodyGeneration: ___, ...revision } = row;
  const body = (part: SessionBodyPart): string | null => {
    const selected = chunks
      .filter(
        (chunk) =>
          chunk.part === part &&
          chunk.generation ===
            (part === "response" ? row.responseBodyGeneration : row.requestBodyGeneration),
      )
      .sort((left, right) => left.chunkIndex - right.chunkIndex);
    return selected.length === 0 ? null : decodePayloadTextChunks(selected);
  };
  const chunkedDelta = body("request_delta");
  const chunkedEnvelope = body("request_envelope");
  const chunkedResponse = body("response");
  return {
    ...revision,
    requestDeltaJson:
      row.requestBodyGeneration === null ? row.requestDeltaJson : (chunkedDelta ?? ""),
    requestEnvelopeJson:
      row.requestBodyGeneration === null ? row.requestEnvelopeJson : (chunkedEnvelope ?? ""),
    responseJson: row.responseBodyGeneration === null ? row.responseJson : chunkedResponse,
    createdAt: new Date(row.createdAt),
  };
}

function boundedSessionPageLimit(options: SessionRevisionPageOptions): number {
  if (!Number.isSafeInteger(options.limit) || options.limit <= 0)
    throw new Error("session revision page limit must be a positive integer");
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0)
    throw new Error("session revision page maxBytes must be a non-negative integer");
  if (
    options.afterSequence !== undefined &&
    (!Number.isSafeInteger(options.afterSequence) || options.afterSequence < 0)
  )
    throw new Error("session revision page cursor must be a non-negative integer");
  return Math.min(options.limit, 500);
}

// Postgres adapter for the TelemetryStore port — the supabase implementation.
// Same contract as SqliteTelemetryStore, but async and storing the redacted
// DecisionRecord as native jsonb. Denormalizes final_status/cost for querying.
// Stores api_key_id (key_id) only — never hash/plaintext. createdAt is epoch ms
// (bigint) so the half-open window comparison matches the sqlite adapter exactly.
export class PgTelemetryStore implements TelemetryStore {
  constructor(
    private readonly db: PgDb,
    private readonly genId: () => string = randomUUID,
    readonly sessionCaptureLimitBytes = 1024 ** 3,
  ) {}

  private async stageSessionBodyChunks(
    input: UpsertSessionRevisionInput,
    parts: readonly SessionBodyPart[],
  ): Promise<string> {
    const generation = this.genId();
    const batch: SessionBodyChunkInsert[] = [];
    for (const row of sessionBodyRows(input, parts, generation)) {
      batch.push(row);
      if (batch.length < SESSION_CHUNKS_PER_WRITE) continue;
      await this.db.insert(sessionRevisionBodyChunks).values(batch).onConflictDoNothing();
      batch.length = 0;
    }
    if (batch.length > 0)
      await this.db.insert(sessionRevisionBodyChunks).values(batch).onConflictDoNothing();
    return generation;
  }

  private async chunksByRevisions(
    rows: readonly SessionRevisionRow[],
  ): Promise<Map<string, SessionBodyChunkRow[]>> {
    const grouped = new Map<string, SessionBodyChunkRow[]>();
    const requestIds = rows.map((row) => row.requestId);
    const generations = rows.flatMap((row) =>
      [row.requestBodyGeneration, row.responseBodyGeneration].filter(
        (generation): generation is string => generation !== null,
      ),
    );
    if (requestIds.length === 0 || generations.length === 0) return grouped;
    const chunks = await this.db
      .select()
      .from(sessionRevisionBodyChunks)
      .where(
        and(
          inArray(sessionRevisionBodyChunks.requestId, requestIds),
          inArray(sessionRevisionBodyChunks.generation, generations),
        ),
      )
      .orderBy(
        asc(sessionRevisionBodyChunks.requestId),
        asc(sessionRevisionBodyChunks.part),
        asc(sessionRevisionBodyChunks.chunkIndex),
      );
    for (const row of chunks) {
      const existing = grouped.get(row.requestId) ?? [];
      existing.push(row);
      grouped.set(row.requestId, existing);
    }
    return grouped;
  }

  // Build one telemetry row (fresh id + denormalized status/cost). Shared by the
  // single and batch inserts so they can never drift. jsonb stored natively.
  private toRow(input: InsertTelemetryInput): typeof telemetry.$inferInsert {
    const usage = input.decision.usage;
    return {
      id: this.genId(),
      requestId: input.decision.request_id,
      apiKeyId: input.apiKeyId,
      decisionJson: input.decision,
      clientKind: input.decision.client_kind ?? null,
      finalStatus: input.decision.final.status,
      // Keep SQL aggregates aligned with DecisionRecord's canonical eval+completion total.
      costUsd: denormalizedDecisionCost(input.decision),
      // Denormalized dashboard fields for cheap aggregation. NULL when the
      // gateway never stamped a field (forward-only / legacy rows).
      latencyTotalMs: input.decision.latency_total_ms,
      promptTokens: usage?.prompt_tokens ?? null,
      completionTokens: usage?.completion_tokens ?? null,
      cachedTokens: usage?.cached_tokens ?? null,
      cacheCreationTokens: usage?.cache_creation_tokens ?? null,
      servedModel: input.decision.final.provider_model ?? null,
      // Served-stream generation window (pg migration v24, true-TPS denominator).
      // NULL for non-streaming / un-stamped rows — they never count toward the rate.
      generationMs: input.decision.generation_ms ?? null,
      createdAt: input.createdAt.getTime(),
    };
  }

  async insert(input: InsertTelemetryInput): Promise<{ id: string }> {
    const row = this.toRow(input);
    await this.db.insert(telemetry).values(row);
    return { id: row.id };
  }

  // Batch insert (perf): ONE multi-row statement. Postgres is async/non-blocking,
  // so the win is one round-trip + one txn instead of N. Empty array is a no-op.
  async applyAsyncMediaCost(input: ApplyAsyncMediaCostInput): Promise<boolean> {
    if (!validAsyncMediaCostWindow(input)) return false;
    const owned = and(
      eq(telemetry.requestId, input.requestId),
      eq(telemetry.apiKeyId, input.keyId),
      gte(telemetry.createdAt, input.taskCreatedAt),
      lte(telemetry.createdAt, input.observedAt),
    );
    const [row] = await this.db
      .select({ decisionJson: telemetry.decisionJson })
      .from(telemetry)
      .where(owned)
      .limit(1);
    if (!row) return false;
    const updated = withAsyncMediaCost(DecisionRecordSchema.parse(row.decisionJson), input);
    if (!updated) return false;
    const result = await this.db
      .update(telemetry)
      .set({
        decisionJson: updated,
        costUsd: denormalizedDecisionCost(updated),
        ...(input.completionTokens === undefined
          ? {}
          : { completionTokens: input.completionTokens }),
      })
      .where(and(owned, eq(telemetry.decisionJson, row.decisionJson)))
      .returning();
    return result.length === 1;
  }

  async insertMany(inputs: InsertTelemetryInput[]): Promise<void> {
    if (inputs.length === 0) return;
    await this.db.insert(telemetry).values(inputs.map((input) => this.toRow(input)));
  }

  async upsertSessionRevision(input: UpsertSessionRevisionInput): Promise<void> {
    const at = input.createdAt.getTime();
    const storedBytes = Buffer.byteLength(
      input.requestDeltaJson + input.requestEnvelopeJson + (input.responseJson ?? ""),
      "utf8",
    );
    let resumedAfterPrune = false;
    let rotate = false;
    for (;;) {
      const existingSession = await this.db
        .select({ headRequestId: sessions.headRequestId })
        .from(sessions)
        .where(eq(sessions.sessionRef, input.sessionRef))
        .limit(1);
      if (existingSession[0]?.headRequestId === SESSION_PRUNE_MARKER) {
        await this.finishClaimedSessionPrune(input.sessionRef, Number.MAX_SAFE_INTEGER);
        resumedAfterPrune = true;
        continue;
      }
      const before = await this.db
        .select({
          sessionRef: sessionRevisions.sessionRef,
          responseBodyStored: sql<boolean>`${sessionRevisions.responseJson} IS NOT NULL`,
        })
        .from(sessionRevisions)
        .where(eq(sessionRevisions.requestId, input.requestId))
        .limit(1);
      if (before[0]?.sessionRef !== undefined && before[0].sessionRef !== input.sessionRef)
        throw new Error("request session mismatch");
      if (before[0]?.responseBodyStored || (before[0] && input.responseJson === null)) return;
      const generation = await this.stageSessionBodyChunks(
        input,
        before[0]
          ? ["response"]
          : input.responseJson === null
            ? ["request_delta", "request_envelope"]
            : ["request_delta", "request_envelope", "response"],
      );
      const admitted = await this.db.transaction(async (tx) => {
        await tx
          .insert(sessions)
          .values({
            sessionRef: input.sessionRef,
            accountId: input.accountId,
            apiKeyId: input.apiKeyId,
            source: input.source,
            externalSessionId: input.externalSessionId,
            createdAt: at,
            lastSeenAt: at,
          })
          .onConflictDoNothing();
        const lockedSession = (
          await tx
            .select({
              revisionCount: sessions.revisionCount,
              storedBytes: sessions.storedBytes,
              headRequestId: sessions.headRequestId,
            })
            .from(sessions)
            .where(eq(sessions.sessionRef, input.sessionRef))
            .limit(1)
            .for("update")
        )[0];
        if (!lockedSession) throw new Error("session row missing after insert");
        if (lockedSession.headRequestId === SESSION_PRUNE_MARKER) return false;

        const existing = await tx
          .select({
            requestId: sessionRevisions.requestId,
            sessionRef: sessionRevisions.sessionRef,
            responseBodyStored: sql<boolean>`${sessionRevisions.responseJson} IS NOT NULL`,
          })
          .from(sessionRevisions)
          .where(eq(sessionRevisions.requestId, input.requestId))
          .limit(1);
        if (existing.length > 0) {
          if (existing[0]?.sessionRef !== input.sessionRef)
            throw new Error("request session mismatch");
          const responseBytes =
            input.responseJson !== null && !existing[0]?.responseBodyStored
              ? Buffer.byteLength(input.responseJson, "utf8")
              : 0;
          if (responseBytes === 0) return true;
          rotate = lockedSession.storedBytes + responseBytes > this.sessionCaptureLimitBytes;
          await tx
            .update(sessions)
            .set({
              storedBytes: sql`${sessions.storedBytes} + ${responseBytes}`,
              lastSeenAt: sql`GREATEST(${sessions.lastSeenAt}, ${at})`,
            })
            .where(eq(sessions.sessionRef, input.sessionRef));
          await tx
            .update(sessionRevisions)
            .set({
              responseId: input.responseId ?? null,
              responseJson: "",
              bodyBytes: sql`coalesce(${sessionRevisions.bodyBytes} + ${responseBytes},${storedBytes})`,
              responseBodyGeneration: generation,
              fidelity: input.fidelity,
            })
            .where(eq(sessionRevisions.requestId, input.requestId));
          return true;
        }

        rotate =
          lockedSession.storedBytes + storedBytes > this.sessionCaptureLimitBytes ||
          lockedSession.revisionCount >= PERSISTED_SESSION_MAX_REVISIONS;
        const parentRequestId = resumedAfterPrune ? null : input.parentRequestId;
        if (parentRequestId !== null) {
          const parent = await tx
            .select({ sessionRef: sessionRevisions.sessionRef })
            .from(sessionRevisions)
            .where(eq(sessionRevisions.requestId, parentRequestId))
            .limit(1);
          if (!parent[0] || parent[0].sessionRef !== input.sessionRef)
            throw new Error("session parent mismatch");
        }
        const [tail] = await tx
          .select({ sequence: sessionRevisions.sequence })
          .from(sessionRevisions)
          .where(eq(sessionRevisions.sessionRef, input.sessionRef))
          .orderBy(desc(sessionRevisions.sequence))
          .limit(1);
        const sequence = (tail?.sequence ?? 0) + 1;
        await tx
          .update(sessions)
          .set({
            headRequestId: input.requestId,
            revisionCount: sql`${sessions.revisionCount} + 1`,
            storedBytes: sql`${sessions.storedBytes} + ${storedBytes}`,
            lastSeenAt: sql`GREATEST(${sessions.lastSeenAt}, ${at})`,
          })
          .where(eq(sessions.sessionRef, input.sessionRef));
        await tx.insert(sessionRevisions).values({
          requestId: input.requestId,
          sessionRef: input.sessionRef,
          sequence,
          parentRequestId,
          retainCount: input.retainCount,
          requestDeltaJson: "",
          requestEnvelopeJson: "",
          bodyBytes: storedBytes,
          requestBodyGeneration: generation,
          responseBodyGeneration: input.responseJson === null ? null : generation,
          responseId: input.responseId ?? null,
          responseJson: input.responseJson === null ? null : "",
          fidelity: input.fidelity,
          createdAt: at,
        });
        if (input.eventHead) {
          await tx
            .insert(sessionHeadEventHashes)
            .values({
              sessionRef: input.sessionRef,
              requestId: input.requestId,
              ...input.eventHead,
            })
            .onConflictDoUpdate({
              target: sessionHeadEventHashes.sessionRef,
              set: { requestId: input.requestId, ...input.eventHead },
            });
        } else {
          await tx
            .delete(sessionHeadEventHashes)
            .where(eq(sessionHeadEventHashes.sessionRef, input.sessionRef));
        }
        return true;
      });
      if (admitted) {
        if (rotate) await this.trimSessionHistory(input.sessionRef);
        return;
      }
      await this.finishClaimedSessionPrune(input.sessionRef, Number.MAX_SAFE_INTEGER);
      resumedAfterPrune = true;
    }
  }

  private async trimSessionHistory(ref: string): Promise<void> {
    for (;;) {
      const discard = await this.db.transaction(async (tx) => {
        const [current] = await tx
          .select({
            count: sessions.revisionCount,
            bytes: sessions.storedBytes,
            head: sessions.headRequestId,
          })
          .from(sessions)
          .where(eq(sessions.sessionRef, ref))
          .for("update");
        if (
          !current ||
          current.head === SESSION_PRUNE_MARKER ||
          (current.count <= PERSISTED_SESSION_MAX_REVISIONS &&
            current.bytes <= this.sessionCaptureLimitBytes)
        )
          return [];
        const rows = await tx
          .select({
            requestId: sessionRevisions.requestId,
            parentRequestId: sessionRevisions.parentRequestId,
            bodyBytes: sessionRevisions.bodyBytes,
            request: sessionRevisions.requestBodyGeneration,
            response: sessionRevisions.responseBodyGeneration,
          })
          .from(sessionRevisions)
          .where(eq(sessionRevisions.sessionRef, ref))
          .orderBy(asc(sessionRevisions.sequence));
        if (rows.at(-1)?.requestId !== current.head) return [];
        const retired = retiredSegment(rows, this.sessionCaptureLimitBytes);
        if (!retired.length) return [];
        const bytes = retired.reduce((n, r) => n + (r.bodyBytes ?? 0), 0);
        await tx.delete(sessionRevisions).where(
          and(
            eq(sessionRevisions.sessionRef, ref),
            inArray(
              sessionRevisions.requestId,
              retired.map((r) => r.requestId),
            ),
          ),
        );
        await tx
          .update(sessions)
          .set({
            revisionCount: current.count - retired.length,
            storedBytes: Math.max(0, current.bytes - bytes),
          })
          .where(eq(sessions.sessionRef, ref));
        return retired;
      });
      if (!discard.length) return;
      for (const row of discard) {
        const generations = [row.request, row.response].filter((g): g is string => g !== null);
        if (generations.length)
          await this.db
            .delete(sessionRevisionBodyChunks)
            .where(
              and(
                eq(sessionRevisionBodyChunks.requestId, row.requestId),
                inArray(sessionRevisionBodyChunks.generation, generations),
              ),
            );
      }
    }
  }

  async findSessionRefsForKey(keyId: string, session: string): Promise<string[]> {
    if (!keyId) throw new Error("session lookup requires key scope");
    // Separate indexed equality probes avoid a tenant-wide OR scan.
    const direct = await this.db
      .select({ ref: sessions.sessionRef })
      .from(sessions)
      .where(and(eq(sessions.apiKeyId, keyId), eq(sessions.sessionRef, session)))
      .limit(1);
    const labels = await this.db
      .select({ ref: sessions.sessionRef })
      .from(sessions)
      .where(and(eq(sessions.apiKeyId, keyId), eq(sessions.externalSessionId, session)))
      .limit(257);
    return [...new Set([...direct, ...labels].map((r) => r.ref))].slice(0, 257);
  }

  async hasPayloadBlobReference(requestId: string, sha256: string): Promise<boolean> {
    const rows = await this.db
      .select({ sha256: requestPayloadBlobRefs.sha256 })
      .from(requestPayloadBlobRefs)
      .where(
        and(
          eq(requestPayloadBlobRefs.requestId, requestId),
          eq(requestPayloadBlobRefs.sha256, sha256),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async getSessionByRef(sessionRef: string): Promise<SessionRecord | null> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.sessionRef, sessionRef))
      .limit(1);
    const row = rows[0];
    const heads = row
      ? await this.db
          .select()
          .from(sessionHeadEventHashes)
          .where(eq(sessionHeadEventHashes.sessionRef, sessionRef))
          .limit(1)
      : [];
    const head = heads[0];
    return row
      ? {
          sessionRef: row.sessionRef,
          accountId: row.accountId,
          apiKeyId: row.apiKeyId,
          source: row.source,
          externalSessionId: row.externalSessionId,
          createdAt: new Date(row.createdAt),
          lastSeenAt: new Date(row.lastSeenAt),
          headRequestId: row.headRequestId,
          revisionCount: row.revisionCount,
          storedBytes: row.storedBytes,
          eventHead:
            head && head.requestId === row.headRequestId
              ? {
                  requestId: head.requestId,
                  eventKey: head.eventKey as SessionEventHead["eventKey"],
                  eventCount: head.eventCount,
                  eventHash: head.eventHash,
                }
              : null,
        }
      : null;
  }

  async listSessionsByRefs(sessionRefs: readonly string[]): Promise<SessionRecord[]> {
    if (sessionRefs.length === 0) return [];
    const rows = await this.db
      .select()
      .from(sessions)
      .where(inArray(sessions.sessionRef, [...sessionRefs]));
    return rows.map((row) => ({
      sessionRef: row.sessionRef,
      accountId: row.accountId,
      apiKeyId: row.apiKeyId,
      source: row.source,
      externalSessionId: row.externalSessionId,
      createdAt: new Date(row.createdAt),
      lastSeenAt: new Date(row.lastSeenAt),
      headRequestId: row.headRequestId,
      revisionCount: row.revisionCount,
      storedBytes: row.storedBytes,
      eventHead: null,
    }));
  }

  async listSessionRevisions(sessionRef: string): Promise<SessionRevisionRecord[]> {
    const rows = await this.db
      .select()
      .from(sessionRevisions)
      .where(eq(sessionRevisions.sessionRef, sessionRef))
      .orderBy(asc(sessionRevisions.sequence));
    const chunks = await this.chunksByRevisions(rows);
    return rows.map((row) => decodeSessionRevisionRow(row, chunks.get(row.requestId)));
  }

  async listSessionRevisionsPage(
    sessionRef: string,
    options: SessionRevisionPageOptions,
  ): Promise<SessionRevisionPage> {
    const limit = boundedSessionPageLimit(options);
    const afterSequence = options.afterSequence ?? 0;
    const metadata = await this.db
      .select({ sequence: sessionRevisions.sequence, bytes: sessionRevisionWireBytes })
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, sessionRef),
          gt(sessionRevisions.sequence, afterSequence),
        ),
      )
      .orderBy(asc(sessionRevisions.sequence))
      .limit(limit + 1);
    const selected: number[] = [];
    let usedBytes = 0;
    for (const row of metadata.slice(0, limit)) {
      const bytes = Number(row.bytes);
      if (!Number.isSafeInteger(bytes) || bytes < 0 || usedBytes + bytes > options.maxBytes) {
        return { revisions: [], nextSequence: null, limited: true };
      }
      selected.push(row.sequence);
      usedBytes += bytes;
    }
    if (selected.length === 0) return { revisions: [], nextSequence: null, limited: false };
    const rows = await this.db
      .select()
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, sessionRef),
          inArray(sessionRevisions.sequence, selected),
        ),
      )
      .orderBy(asc(sessionRevisions.sequence));
    const chunks = await this.chunksByRevisions(rows);
    return {
      revisions: rows.map((row) => decodeSessionRevisionRow(row, chunks.get(row.requestId))),
      nextSequence: metadata.length > selected.length ? (selected.at(-1) ?? null) : null,
      limited: false,
    };
  }

  // Streaming variant for client-side rebuild: soft byte ceiling, always ≥1 row per
  // page, cursor always advances. See the port doc for why this differs from the
  // all-or-nothing listSessionRevisionsPage.
  async streamSessionRevisionsPage(
    sessionRef: string,
    options: SessionRevisionPageOptions,
  ): Promise<SessionRevisionPage> {
    const limit = boundedSessionPageLimit(options);
    const afterSequence = options.afterSequence ?? 0;
    const metadata = await this.db
      .select({ sequence: sessionRevisions.sequence, bytes: sessionRevisionWireBytes })
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, sessionRef),
          gt(sessionRevisions.sequence, afterSequence),
        ),
      )
      .orderBy(asc(sessionRevisions.sequence))
      .limit(limit + 1);
    const selected = selectStreamingSessionRevisions(metadata, limit, options.maxBytes);
    if (selected.length === 0) return { revisions: [], nextSequence: null, limited: false };
    const rows = await this.db
      .select()
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, sessionRef),
          inArray(sessionRevisions.sequence, selected),
        ),
      )
      .orderBy(asc(sessionRevisions.sequence));
    const chunks = await this.chunksByRevisions(rows);
    const lastSelected = selected.at(-1) ?? null;
    const hasMore = metadata.some((row) => row.sequence > (lastSelected ?? 0));
    return {
      revisions: rows.map((row) => decodeSessionRevisionRow(row, chunks.get(row.requestId))),
      nextSequence: hasMore ? lastSelected : null,
      limited: false,
    };
  }

  async findSessionRequestIdByResponseId(
    sessionRef: string,
    responseId: string,
  ): Promise<SessionContinuationRecord | null> {
    const rows = await this.db
      .select({
        requestId: sessionRevisions.requestId,
        responseBodyStored: sql<boolean>`${sessionRevisions.responseJson} IS NOT NULL`,
      })
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, sessionRef),
          eq(sessionRevisions.responseId, responseId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ?? null;
  }

  async getSessionRevisionMeta(requestId: string): Promise<SessionRevisionMetaRecord | null> {
    const rows = await this.db
      .select({
        requestId: sessionRevisions.requestId,
        sessionRef: sessionRevisions.sessionRef,
        responseBodyStored: sql<boolean>`${sessionRevisions.responseJson} IS NOT NULL`,
        sequence: sessionRevisions.sequence,
        parentRequestId: sessionRevisions.parentRequestId,
        fidelity: sessionRevisions.fidelity,
        createdAt: sessionRevisions.createdAt,
      })
      .from(sessionRevisions)
      .where(eq(sessionRevisions.requestId, requestId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const previous =
      row.parentRequestId === null
        ? []
        : await this.db
            .select({
              requestId: sessionRevisions.requestId,
              parentRequestId: sessionRevisions.parentRequestId,
              sequence: sessionRevisions.sequence,
            })
            .from(sessionRevisions)
            .where(
              and(
                eq(sessionRevisions.sessionRef, row.sessionRef),
                lt(sessionRevisions.sequence, row.sequence),
              ),
            )
            .orderBy(desc(sessionRevisions.sequence))
            .limit(127);
    const window = recoveryWindow(row, previous);
    const after = window.recoveryAfterSequence ?? 0;
    const recoveryRows = await this.db
      .select({
        bytes: sql<number>`sum(${sessionRevisionWireBytes})`,
        maxBytes: sql<number>`max(${sessionRevisionWireBytes})`,
      })
      .from(sessionRevisions)
      .where(
        and(
          eq(sessionRevisions.sessionRef, row.sessionRef),
          lte(sessionRevisions.sequence, row.sequence),
          gt(sessionRevisions.sequence, after),
        ),
      );
    const recoveryWireBytes = Number(recoveryRows[0]?.bytes);
    const maxRevisionWireBytes = Number(recoveryRows[0]?.maxBytes);
    return {
      requestId: row.requestId,
      sessionRef: row.sessionRef,
      responseBodyStored: row.responseBodyStored,
      ...window,
      recoveryWireBytes:
        Number.isSafeInteger(recoveryWireBytes) && recoveryWireBytes >= 0
          ? recoveryWireBytes
          : null,
      maxRevisionWireBytes:
        Number.isSafeInteger(maxRevisionWireBytes) && maxRevisionWireBytes >= 0
          ? maxRevisionWireBytes
          : null,
      fidelity: row.fidelity,
      createdAt: new Date(row.createdAt),
    };
  }

  private async finishClaimedSessionPrune(
    sessionRef: string,
    maxRows: number,
  ): Promise<{ workRows: number; deletedSession: number }> {
    let workRows = 0;
    while (workRows < maxRows) {
      const limit = Math.min(PG_PRUNE_BATCH_ROWS, maxRows - workRows);
      const deletedChunks = resultRows(
        await this.db.execute(sql`
          WITH doomed AS (
            SELECT chunks.ctid
            FROM session_revision_body_chunks AS chunks
            JOIN session_revisions AS revisions ON revisions.request_id = chunks.request_id
            WHERE revisions.session_ref = ${sessionRef}
            ORDER BY revisions.sequence, chunks.part, chunks.chunk_index
            LIMIT ${limit}
            FOR UPDATE OF chunks SKIP LOCKED
          )
          DELETE FROM session_revision_body_chunks AS chunks
          USING doomed WHERE chunks.ctid = doomed.ctid
          RETURNING 1
        `),
      ).length;
      workRows += deletedChunks;
      if (deletedChunks === limit) continue;
      const remaining = Math.min(PG_PRUNE_BATCH_ROWS, maxRows - workRows);
      if (remaining <= 0) break;
      const deletedRevisions = resultRows(
        await this.db.execute(sql`
          WITH doomed AS (
            SELECT revisions.request_id
            FROM session_revisions AS revisions
            WHERE revisions.session_ref = ${sessionRef}
              AND NOT EXISTS (
                SELECT 1 FROM session_revision_body_chunks AS chunks
                WHERE chunks.request_id = revisions.request_id
              )
            ORDER BY revisions.sequence, revisions.request_id
            LIMIT ${remaining}
            FOR UPDATE OF revisions SKIP LOCKED
          )
          DELETE FROM session_revisions AS revisions
          USING doomed WHERE revisions.request_id = doomed.request_id
          RETURNING 1
        `),
      ).length;
      workRows += deletedRevisions;
      if (deletedChunks === 0 && deletedRevisions === 0) break;
    }
    if (workRows >= maxRows) return { workRows, deletedSession: 0 };
    const deletedSession = resultRows(
      await this.db.execute(sql`
        DELETE FROM sessions
        WHERE session_ref = ${sessionRef}
          AND head_request_id = ${SESSION_PRUNE_MARKER}
          AND NOT EXISTS (
            SELECT 1 FROM session_revisions
            WHERE session_revisions.session_ref = sessions.session_ref
          )
        RETURNING 1
      `),
    ).length;
    return { workRows, deletedSession };
  }

  async pruneInactiveSessions(olderThanMs: number): Promise<number> {
    let budget = PG_PRUNE_TICK_ROWS;
    let deletedSessions = 0;
    while (budget > 0) {
      const sessionRef = await this.db.transaction(async (tx) => {
        const candidates = await tx.execute(sql`
          SELECT session_ref
          FROM sessions
          WHERE last_seen_at < ${olderThanMs}
          ORDER BY CASE WHEN head_request_id = ${SESSION_PRUNE_MARKER} THEN 0 ELSE 1 END,
                   last_seen_at, session_ref
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        `);
        const candidate = resultRows<{ session_ref: string }>(candidates)[0]?.session_ref;
        if (!candidate) return null;
        await tx.execute(sql`
          UPDATE sessions SET head_request_id = ${SESSION_PRUNE_MARKER}
          WHERE session_ref = ${candidate} AND last_seen_at < ${olderThanMs}
        `);
        return candidate;
      });
      if (!sessionRef) break;
      const result = await this.finishClaimedSessionPrune(sessionRef, budget);
      budget -= result.workRows;
      deletedSessions += result.deletedSession;
      if (result.workRows === 0 && result.deletedSession === 0) break;
    }
    if (budget > 0) {
      const limit = Math.min(PG_PRUNE_BATCH_ROWS, budget);
      await this.db.execute(sql`
        WITH doomed AS (
          SELECT chunks.ctid
          FROM session_revision_body_chunks AS chunks
          WHERE chunks.created_at < ${Date.now() - ORPHAN_CHUNK_TTL_MS}
            AND NOT EXISTS (
              SELECT 1 FROM session_revisions AS revisions
              WHERE revisions.request_id = chunks.request_id
                AND (
                  (chunks.part = 'response' AND revisions.response_body_generation = chunks.generation)
                  OR
                  (chunks.part <> 'response' AND revisions.request_body_generation = chunks.generation)
                )
            )
          ORDER BY chunks.created_at, chunks.request_id, chunks.generation,
                   chunks.part, chunks.chunk_index
          LIMIT ${limit}
          FOR UPDATE OF chunks SKIP LOCKED
        )
        DELETE FROM session_revision_body_chunks AS chunks
        USING doomed WHERE chunks.ctid = doomed.ctid
      `);
    }
    return deletedSessions;
  }

  async queryRecent(limit: number): Promise<RecentDecisionRecord[]> {
    const rows = await this.db
      .select()
      .from(telemetry)
      .orderBy(desc(telemetry.createdAt))
      .limit(limit);
    // createdAt is stored as epoch ms (bigint) here — wrap it back to a Date so
    // the port contract matches the sqlite adapter exactly.
    return rows.map((r) => ({ record: this.toDecision(r), createdAt: new Date(r.createdAt) }));
  }

  // Filtered + paginated Debug list. `final_status` is the denormalized column;
  // `decided_by`/`lane`/`model` are read from native jsonb via the ->/->> path
  // operators. createdAt is epoch-ms bigint, so the window compares ms numbers
  // directly (matching the sqlite adapter's [startMs, endMs) semantics). Same WHERE
  // drives the page and the total so "Page X of Y" stays consistent.
  async queryPage(query: TelemetryPageQuery): Promise<TelemetryPage> {
    const where = this.pageWhere(query);
    const rows = await this.db
      .select()
      .from(telemetry)
      .where(where)
      .orderBy(desc(telemetry.createdAt))
      .limit(query.limit)
      .offset(query.offset);
    const totalRows = await this.db.select({ value: count() }).from(telemetry).where(where);
    return {
      rows: rows.map((r) => ({
        record: this.toDecision(r),
        createdAt: new Date(r.createdAt),
        apiKeyId: r.apiKeyId,
      })),
      total: totalRows[0]?.value ?? 0,
    };
  }

  // Shared WHERE for queryPage (rows + count). Undefined filters dropped; empty →
  // and() === undefined (no filter). ILIKE patterns are escaped (sql-like) so a
  // user-typed `%`/`_` is literal, not a wildcard.
  private pageWhere(query: TelemetryPageQuery): SQL | undefined {
    const conds: SQL[] = [];
    if (query.startMs !== undefined) conds.push(gte(telemetry.createdAt, query.startMs));
    if (query.endMs !== undefined) conds.push(lt(telemetry.createdAt, query.endMs));
    if (query.status !== undefined) conds.push(eq(telemetry.finalStatus, query.status));
    if (query.apiKeyId !== undefined) conds.push(eq(telemetry.apiKeyId, query.apiKeyId));
    if (query.sessionRef !== undefined)
      conds.push(sql`${telemetry.decisionJson} -> 'session' ->> 'ref' = ${query.sessionRef}`);
    if (query.traceId !== undefined)
      conds.push(sql`${telemetry.decisionJson} ->> 'trace_id' = ${query.traceId}`);
    if (query.sessionRefs !== undefined)
      conds.push(
        inArray(sql`${telemetry.decisionJson} -> 'session' ->> 'ref'`, [...query.sessionRefs]),
      );
    // lane + decided_by hit the migration-v29 STORED generated columns (indexed)
    // instead of a jsonb extract — an index seek, no per-row jsonb scan.
    if (query.decidedBy !== undefined) conds.push(sql`decided_by = ${query.decidedBy}`);
    if (query.lane !== undefined) conds.push(sql`lane = ${query.lane}`);
    // Broad operator search: requested model, served alias, or selected
    // lane/channel. `model_search` is a generated lowercase concat indexed by the
    // admin migrations, so wide windows scan a small index value instead of
    // parsing decision_json for every candidate row.
    if (query.model !== undefined) {
      const pat = likeContains(query.model.toLowerCase());
      conds.push(sql`model_search LIKE ${pat} ESCAPE '\\'`);
    }
    return and(...conds);
  }

  async getByRequestId(requestId: string): Promise<DecisionRecord | null> {
    const rows = await this.db
      .select()
      .from(telemetry)
      .where(eq(telemetry.requestId, requestId))
      .limit(1);
    const row = rows[0];
    return row ? this.toDecision(row) : null;
  }

  // Narrow single-column lookup of the recorded key_id (replay identity rebuild).
  // Selects only api_key_id so it never deserializes the decision blob.
  async getApiKeyId(requestId: string): Promise<string | null> {
    const rows = await this.db
      .select({ apiKeyId: telemetry.apiKeyId })
      .from(telemetry)
      .where(eq(telemetry.requestId, requestId))
      .limit(1);
    return rows[0]?.apiKeyId ?? null;
  }

  // Narrow single-column lookup of the recorded createdAt (detail header time).
  // Selects only created_at so it never deserializes the decision blob.
  async getCreatedAt(requestId: string): Promise<Date | null> {
    const rows = await this.db
      .select({ createdAt: telemetry.createdAt })
      .from(telemetry)
      .where(eq(telemetry.requestId, requestId))
      .limit(1);
    // createdAt is stored as epoch ms (bigint) here — wrap it back to a Date so
    // the port contract is identical across adapters.
    const ms = rows[0]?.createdAt;
    return ms === undefined ? null : new Date(ms);
  }

  async aggregateByTrace(
    keyId: string,
    traceIds: readonly string[],
    startMs: number,
    endMs: number,
  ) {
    const trace = sql<string>`(${telemetry.decisionJson} ->> 'trace_id')`;
    const rows = await this.db.transaction(async (tx) => {
      // Use the shortest round-trip text even on connections configured for
      // legacy float formatting. SET LOCAL expires with this read transaction.
      await tx.execute(sql`SET LOCAL extra_float_digits = 3`);
      return tx
        .select(
          traceUsageProjection(
            trace,
            sql`decision_json -> 'usage' ->> 'billed_cost_usd'`,
            sql<string | null>`sum(cost_usd::text::numeric)::text`,
          ),
        )
        .from(telemetry)
        .where(
          and(
            eq(telemetry.apiKeyId, keyId),
            inArray(trace, [...traceIds]),
            gte(telemetry.createdAt, startMs),
            lt(telemetry.createdAt, endMs),
          ),
        )
        .groupBy(trace);
    });
    return traceUsageResults(traceIds, rows);
  }

  // POST-MVP Agentic Signals (docs/02): records whose createdAt is in
  // [startMs, endMs). Half-open so adjacent windows never overlap → re-collects
  // stay idempotent. createdAt stored as epoch ms (bigint) → compare ms directly.
  async queryWindow(startMs: number, endMs: number): Promise<DecisionRecord[]> {
    const rows = await this.db
      .select()
      .from(telemetry)
      .where(and(gte(telemetry.createdAt, startMs), lt(telemetry.createdAt, endMs)))
      .orderBy(asc(telemetry.createdAt));
    return rows.map((r) => this.toDecision(r));
  }

  async countWindow(startMs: number, endMs: number): Promise<number> {
    const rows = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(telemetry)
      .where(and(gte(telemetry.createdAt, startMs), lt(telemetry.createdAt, endMs)));
    return Number(rows[0]?.n ?? 0);
  }

  // Dashboard token-accounting aggregate — pg mirror of the sqlite adapter. Same
  // three SUM/COUNT/GROUP BY queries and the SAME integer-division bucketing (the
  // window size + tz offset are inlined via sql.raw so pg does bigint INTEGER
  // division, matching sqlite exactly — contract-tested). `tzOffsetMinutes` shifts
  // the floor into the client's LOCAL day/hour (shift-floor-unshift; dividend stays
  // positive so truncation == floor). createdAt is epoch-ms bigint (compared as
  // numbers, like queryWindow). avg latency reads the jsonb decision via ->> + cast.
  // pg SUM()/bucket exprs return bigint as STRING; the shared shaper coerces with
  // Number() and owns the (dialect-independent) ordering. Read-only.
  async aggregate(
    startMs: number,
    endMs: number,
    bucket: "hour" | "day",
    tzOffsetMinutes = 0,
    keyId?: string,
  ): Promise<TelemetryAggregate> {
    // Optional per-key scope (detail page): the same window WHERE, plus an
    // api_key_id equality when keyId is given. `and()` drops the undefined arm, so
    // the global dashboard path is byte-identical to before.
    const where = and(
      gte(telemetry.createdAt, startMs),
      lt(telemetry.createdAt, endMs),
      keyId !== undefined ? eq(telemetry.apiKeyId, keyId) : undefined,
    );
    const bucketMs = sql.raw(String(bucket === "hour" ? 3_600_000 : 86_400_000));
    const offset = sql.raw(`(${tzOffsetMinutes * 60_000})`);
    const bucketStart = sql<number>`((${telemetry.createdAt} + ${offset}) / ${bucketMs}) * ${bucketMs} - ${offset}`;

    const totalsRows = await this.db
      .select({
        requests: count(),
        okCount: sql<number>`SUM(CASE WHEN ${telemetry.finalStatus} = 'ok' THEN 1 ELSE 0 END)`,
        errorCount: sql<number>`SUM(CASE WHEN ${telemetry.finalStatus} = 'error' THEN 1 ELSE 0 END)`,
        totalCostUsd: sql<number | null>`SUM(${telemetry.costUsd})`,
        promptTokens: sql<number>`COALESCE(SUM(${telemetry.promptTokens}), 0)`,
        completionTokens: sql<number>`COALESCE(SUM(${telemetry.completionTokens}), 0)`,
        cachedTokens: sql<number>`COALESCE(SUM(${telemetry.cachedTokens}), 0)`,
        cacheCreationTokens: sql<number>`COALESCE(SUM(${telemetry.cacheCreationTokens}), 0)`,
        avgLatencyMs: sql<number | null>`AVG(${telemetry.latencyTotalMs})`,
        // True-TPS aggregate ratio inputs (mirror of the sqlite adapter). The CASE
        // restricts BOTH sums to streaming rows with a measured window so the rate is
        // never diluted by a non-streaming completion; the shaper divides them.
        tpsCompletionTokens: sql<number>`COALESCE(SUM(CASE WHEN ${telemetry.generationMs} > 0 THEN ${telemetry.completionTokens} ELSE 0 END), 0)`,
        tpsGenerationMs: sql<number>`COALESCE(SUM(CASE WHEN ${telemetry.generationMs} > 0 THEN ${telemetry.generationMs} ELSE 0 END), 0)`,
      })
      .from(telemetry)
      .where(where);

    const series = await this.db
      .select({
        bucketStartMs: bucketStart,
        requests: count(),
        promptTokens: sql<number>`COALESCE(SUM(${telemetry.promptTokens}), 0)`,
        completionTokens: sql<number>`COALESCE(SUM(${telemetry.completionTokens}), 0)`,
        cachedTokens: sql<number>`COALESCE(SUM(${telemetry.cachedTokens}), 0)`,
        cacheCreationTokens: sql<number>`COALESCE(SUM(${telemetry.cacheCreationTokens}), 0)`,
        totalCostUsd: sql<number | null>`SUM(${telemetry.costUsd})`,
      })
      .from(telemetry)
      .where(where)
      .groupBy(bucketStart);

    const byModel = await this.db
      .select({
        servedModel: telemetry.servedModel,
        requests: count(),
        promptTokens: sql<number>`COALESCE(SUM(${telemetry.promptTokens}), 0)`,
        completionTokens: sql<number>`COALESCE(SUM(${telemetry.completionTokens}), 0)`,
        totalTokens: sql<number>`COALESCE(SUM(${telemetry.promptTokens}), 0) + COALESCE(SUM(${telemetry.completionTokens}), 0)`,
        totalCostUsd: sql<number | null>`SUM(${telemetry.costUsd})`,
      })
      .from(telemetry)
      .where(where)
      .groupBy(telemetry.servedModel);

    return shapeTelemetryAggregate(totalsRows[0], series, byModel);
  }

  // Per-key usage rollup — pg mirror of the sqlite adapter. ONE GROUP BY api_key_id
  // over the denormalized columns; pg returns COUNT/SUM as STRINGS, so the shared
  // shaper coerces with Number() and owns the (requests desc) ordering. createdAt is
  // epoch-ms bigint, compared as numbers (matching the window semantics elsewhere).
  async usageByKey(startMs: number, endMs: number): Promise<TelemetryKeyUsage[]> {
    const rows = await this.db
      .select({
        apiKeyId: telemetry.apiKeyId,
        requests: count(),
        errorCount: sql<number>`SUM(CASE WHEN ${telemetry.finalStatus} = 'error' THEN 1 ELSE 0 END)`,
        totalCostUsd: sql<number | null>`SUM(${telemetry.costUsd})`,
        totalTokens: sql<number>`COALESCE(SUM(${telemetry.promptTokens}), 0) + COALESCE(SUM(${telemetry.completionTokens}), 0)`,
      })
      .from(telemetry)
      .where(and(gte(telemetry.createdAt, startMs), lt(telemetry.createdAt, endMs)))
      .groupBy(telemetry.apiKeyId);
    return shapeTelemetryKeyUsage(rows);
  }

  // ── Full-payload capture (verbatim client request + assembled response) ──────
  //
  // The base64 images Claude Code re-sends every turn were the bulk of the prod DB.
  // externalizeImages pulls each one into a content-addressed payload_blobs row
  // (deduped by sha256, deduped AGAIN across the three columns of a single row),
  // leaving only a sentinel in the stored text. getPayload reverses it, so the
  // admin view and the replay path (both read through getPayload) see the exact
  // original body. UNLIKE the sqlite adapter we do NOT gzip the slimmed text — pg's
  // TOAST auto-compresses large text values, so a manual gzip would be redundant
  // (and would defeat TOAST's own compression). The payload row + its blobs commit
  // atomically (a half-written row would fail to rehydrate). createdAt is epoch-ms
  // bigint to match the sqlite value space.

  // Externalize images out of one column, accumulating blobs (deduped across all
  // three columns of the row). NULL stays NULL. Returns the slimmed text.
  private externalizeColumn(s: string | null, blobs: Map<string, PayloadBlob>): string | null {
    if (s === null) return null;
    const ext = externalizeImages(s);
    for (const b of ext.blobs) if (!blobs.has(b.sha256)) blobs.set(b.sha256, b);
    return ext.json;
  }

  // Write one payload row + its blobs inside the given transaction handle. blobs
  // upsert by sha256, TOUCHING created_at on every reference so an in-use image
  // always outlives the same-cutoff prune that drops its referencing payload rows.
  private async writePayloadTx(tx: PgWriter, input: InsertPayloadInput): Promise<void> {
    const blobs = new Map<string, PayloadBlob>();
    const req = this.externalizeColumn(input.requestJson, blobs) ?? input.requestJson;
    const resp = this.externalizeColumn(input.responseJson, blobs);
    const up = this.externalizeColumn(input.upstreamRequestJson ?? null, blobs);
    const ts = input.createdAt.getTime();
    await tx
      .delete(requestPayloadResponseChunks)
      .where(eq(requestPayloadResponseChunks.requestId, input.requestId));
    await tx
      .insert(requestPayloads)
      .values({
        requestId: input.requestId,
        requestJson: req,
        responseJson: resp,
        upstreamRequestJson: up,
        createdAt: ts,
      })
      .onConflictDoUpdate({
        target: requestPayloads.requestId,
        set: {
          requestJson: req,
          responseJson: resp,
          responseBodyGeneration: null,
          upstreamRequestJson: up,
          createdAt: ts,
        },
      });
    await tx
      .delete(requestPayloadBlobRefs)
      .where(eq(requestPayloadBlobRefs.requestId, input.requestId));
    if (blobs.size)
      await tx
        .insert(requestPayloadBlobRefs)
        .values([...blobs.keys()].map((sha256) => ({ requestId: input.requestId, sha256 })));
    for (const b of blobs.values()) {
      await tx
        .insert(payloadBlobs)
        .values({
          sha256: b.sha256,
          bytes: Buffer.from(b.bytes),
          mime: b.mime,
          size: b.bytes.length,
          createdAt: ts,
        })
        .onConflictDoUpdate({ target: payloadBlobs.sha256, set: { createdAt: ts } });
    }
  }

  async insertPayload(input: InsertPayloadInput): Promise<void> {
    await this.db.transaction(async (tx) => this.writePayloadTx(tx, input));
  }

  // Batch payload upsert (perf): all rows in ONE transaction. Per-row upsert keeps
  // the conflict semantics identical to insertPayload. Empty array is a no-op.
  async insertPayloads(inputs: InsertPayloadInput[]): Promise<void> {
    if (inputs.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const input of inputs) await this.writePayloadTx(tx, input);
    });
  }

  // Restore the externalized images: scan the stored columns for blob sentinels,
  // pre-fetch the referenced bytes (one async query), then run the SYNCHRONOUS
  // rehydrate walk against that in-memory map. fail-open: a missing blob leaves the
  // sentinel in place (rehydrateImages keeps it) rather than throwing.
  private async rehydrateColumns(
    cols: Array<string | null>,
  ): Promise<(text: string | null) => string | null> {
    const shas = new Set<string>();
    for (const c of cols) {
      if (c === null) continue;
      for (const m of c.matchAll(BLOB_SHA_RE)) shas.add(m[1] as string);
    }
    const byteMap = new Map<string, Uint8Array>();
    if (shas.size > 0) {
      const rows = await this.db
        .select({ sha256: payloadBlobs.sha256, bytes: payloadBlobs.bytes })
        .from(payloadBlobs)
        .where(inArray(payloadBlobs.sha256, [...shas]));
      // pg/pglite return BYTEA as a Buffer (already a Uint8Array).
      for (const r of rows) byteMap.set(r.sha256, r.bytes);
    }
    const fetchBlob = (sha: string): Uint8Array | null => byteMap.get(sha) ?? null;
    return (text) => (text === null ? null : rehydrateImages(text, fetchBlob));
  }

  async beginPayloadResponse(
    input: Omit<InsertPayloadInput, "responseJson">,
  ): Promise<PayloadResponseWriter> {
    const generation = randomUUID();
    await this.db.transaction(async (tx) => {
      // Reserve a fresh id before using the normal image-aware writer.
      await tx.insert(requestPayloads).values({
        requestId: input.requestId,
        requestJson: "",
        createdAt: input.createdAt.getTime(),
      });
      await this.writePayloadTx(tx, { ...input, responseJson: null });
    });
    return createPayloadResponseWriter({
      write: async (chunk) => {
        await this.db
          .insert(requestPayloadResponseChunks)
          .values({ ...chunk, requestId: input.requestId, generation });
      },
      commit: async () => {
        await this.db
          .update(requestPayloads)
          .set({ responseBodyGeneration: generation })
          .where(eq(requestPayloads.requestId, input.requestId));
      },
      abort: async () => {
        await this.db.transaction(async (tx) => {
          await tx
            .update(requestPayloads)
            .set({ responseBodyGeneration: null })
            .where(
              and(
                eq(requestPayloads.requestId, input.requestId),
                eq(requestPayloads.responseBodyGeneration, generation),
              ),
            );
          await tx
            .delete(requestPayloadResponseChunks)
            .where(
              and(
                eq(requestPayloadResponseChunks.requestId, input.requestId),
                eq(requestPayloadResponseChunks.generation, generation),
              ),
            );
        });
      },
    });
  }

  async getPayloadPartStream(
    requestId: string,
    part: RequestPayloadPart,
  ): Promise<RequestPayloadPartStream | null> {
    if (part !== "response") return null;
    const row = await this.readPayloadMetadata(requestId);
    if (!row?.generation) return null;
    const db = this.db;
    const generation = row.generation;
    return {
      requestId,
      part,
      createdAt: new Date(row.createdAt),
      byteLength: Number(row.responseBytes),
      stream: (async function* () {
        let deliveredBytes = 0;
        for (let index = 0; index < Number(row.chunkCount); index++) {
          const [chunk] = await db
            .select()
            .from(requestPayloadResponseChunks)
            .where(
              and(
                eq(requestPayloadResponseChunks.requestId, requestId),
                eq(requestPayloadResponseChunks.generation, generation),
                eq(requestPayloadResponseChunks.chunkIndex, index),
              ),
            )
            .limit(1);
          if (!chunk) throw new Error("missing payload response chunk");
          const text = decodePayloadTextChunks([{ ...chunk, chunkIndex: 0 }]);
          if (text === null) throw new Error("invalid payload response chunk");
          const bytes = Buffer.from(text, "utf8");
          deliveredBytes += bytes.byteLength;
          yield bytes;
        }
        if (deliveredBytes !== Number(row.responseBytes))
          throw new Error("invalid payload response length");
      })(),
    };
  }

  private async readPayloadResponse(requestId: string, generation: string): Promise<string | null> {
    const chunks = await this.db
      .select()
      .from(requestPayloadResponseChunks)
      .where(
        and(
          eq(requestPayloadResponseChunks.requestId, requestId),
          eq(requestPayloadResponseChunks.generation, generation),
        ),
      )
      .orderBy(asc(requestPayloadResponseChunks.chunkIndex));
    return decodePayloadTextChunks(chunks);
  }

  async getPayload(requestId: string): Promise<RequestPayload | null> {
    const rows = await this.db
      .select()
      .from(requestPayloads)
      .where(eq(requestPayloads.requestId, requestId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const decode = await this.rehydrateColumns([
      row.requestJson,
      row.responseJson,
      row.upstreamRequestJson,
    ]);
    return {
      requestId: row.requestId,
      requestJson: decode(row.requestJson) ?? "",
      responseJson: row.responseBodyGeneration
        ? await this.readPayloadResponse(requestId, row.responseBodyGeneration)
        : decode(row.responseJson),
      upstreamRequestJson: decode(row.upstreamRequestJson) ?? null,
      createdAt: new Date(row.createdAt), // epoch-ms bigint → Date
    };
  }

  private async readPayloadMetadata(requestId: string) {
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx
          .select({
            requestId: requestPayloads.requestId,
            generation: requestPayloads.responseBodyGeneration,
            hasRequest: sql<boolean>`${requestPayloads.requestJson} IS NOT NULL`,
            hasResponse: sql<boolean>`(${requestPayloads.responseJson} IS NOT NULL OR ${requestPayloads.responseBodyGeneration} IS NOT NULL)`,
            hasUpstream: sql<boolean>`${requestPayloads.upstreamRequestJson} IS NOT NULL`,
            createdAt: requestPayloads.createdAt,
          })
          .from(requestPayloads)
          .where(eq(requestPayloads.requestId, requestId))
          .limit(1);
        if (!row) return null;
        const chunks = row.generation
          ? (
              await tx
                .select({
                  chunkCount: count(),
                  responseBytes: sql<number>`coalesce(sum(${requestPayloadResponseChunks.rawBytes}), 0)`,
                })
                .from(requestPayloadResponseChunks)
                .where(
                  and(
                    eq(requestPayloadResponseChunks.requestId, requestId),
                    eq(requestPayloadResponseChunks.generation, row.generation),
                  ),
                )
            )[0]
          : undefined;
        return {
          ...row,
          chunkCount: Number(chunks?.chunkCount ?? 0),
          responseBytes: row.generation ? Number(chunks?.responseBytes ?? 0) : null,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async getPayloadMeta(requestId: string): Promise<RequestPayloadMeta | null> {
    const row = await this.readPayloadMetadata(requestId);
    if (!row) return null;
    return {
      requestId: row.requestId,
      ...(row.responseBytes === null ? {} : { responseBytes: Number(row.responseBytes) }),
      createdAt: new Date(row.createdAt),
      parts: {
        request: row.hasRequest,
        response: row.hasResponse,
        upstreamRequest: row.hasUpstream,
      },
    };
  }

  async getPayloadPart(
    requestId: string,
    part: RequestPayloadPart,
  ): Promise<RequestPayloadPartRecord | null> {
    const column =
      part === "request"
        ? requestPayloads.requestJson
        : part === "response"
          ? requestPayloads.responseJson
          : requestPayloads.upstreamRequestJson;
    const rows = await this.db
      .select({
        requestId: requestPayloads.requestId,
        value: column,
        generation: requestPayloads.responseBodyGeneration,
        createdAt: requestPayloads.createdAt,
      })
      .from(requestPayloads)
      .where(eq(requestPayloads.requestId, requestId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const decode = await this.rehydrateColumns([row.value]);
    return {
      requestId: row.requestId,
      part,
      json:
        part === "response" && row.generation
          ? await this.readPayloadResponse(requestId, row.generation)
          : decode(row.value),
      createdAt: new Date(row.createdAt),
    };
  }

  async getPayloadPartEncoded(
    requestId: string,
    part: RequestPayloadPart,
    maxBytes?: number,
  ): Promise<EncodedRequestPayloadPartRecord | null> {
    const column =
      part === "request"
        ? requestPayloads.requestJson
        : part === "response"
          ? requestPayloads.responseJson
          : requestPayloads.upstreamRequestJson;
    const rows = await this.db
      .select({
        requestId: requestPayloads.requestId,
        value: column,
        generation: requestPayloads.responseBodyGeneration,
        createdAt: requestPayloads.createdAt,
      })
      .from(requestPayloads)
      .where(
        and(
          eq(requestPayloads.requestId, requestId),
          maxBytes === undefined
            ? undefined
            : sql`octet_length(${column}) <= ${Math.max(0, Math.floor(maxBytes))}`,
          maxBytes !== undefined && part === "response"
            ? sql`${requestPayloads.responseBodyGeneration} IS NULL`
            : undefined,
        ),
      )
      .limit(1);
    const row = rows[0];
    if (row && part === "response" && row.generation)
      row.value = await this.readPayloadResponse(requestId, row.generation);
    if (!row || row.value === null) return null;
    return {
      requestId: row.requestId,
      part,
      codec: "raw",
      bytes: Buffer.from(row.value, "utf8"),
      createdAt: new Date(row.createdAt),
    };
  }

  async getPayloadBlob(
    sha256: string,
    maxBytes?: number,
  ): Promise<RequestPayloadBlobRecord | null> {
    const rows = await this.db
      .select({ bytes: payloadBlobs.bytes, mime: payloadBlobs.mime })
      .from(payloadBlobs)
      .where(
        and(
          eq(payloadBlobs.sha256, sha256),
          maxBytes === undefined
            ? undefined
            : sql`octet_length(${payloadBlobs.bytes}) <= ${Math.max(0, Math.floor(maxBytes))}`,
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? { sha256, bytes: row.bytes, mime: row.mime } : null;
  }

  // Retention auto-prune: drop rows strictly older than the cutoff (epoch ms), then
  // the same-cutoff blob prune. Safe because an in-use image's created_at is touched
  // on every referencing write, so blob.created_at >= every surviving payload's
  // created_at → a kept payload never references a pruned blob.
  async prunePayloads(olderThanMs: number): Promise<void> {
    for (;;) {
      const deleted = await this.db.transaction(async (tx) => {
        // Return only rows actually deleted, including after a concurrent writer
        // changes created_at. References are removed under the same row locks.
        const rows = resultRows<{ request_id: string }>(
          await tx.execute(sql`
          DELETE FROM request_payloads
          WHERE created_at < ${olderThanMs} AND request_id IN (
            SELECT request_id FROM request_payloads
            WHERE created_at < ${olderThanMs}
            ORDER BY created_at, request_id LIMIT ${PG_RETENTION_PRUNE_BATCH_ROWS}
          )
          RETURNING request_id
        `),
        );
        if (rows.length)
          await tx.delete(requestPayloadBlobRefs).where(
            inArray(
              requestPayloadBlobRefs.requestId,
              rows.map((row) => row.request_id),
            ),
          );
        return rows.length;
      });
      if (deleted < PG_RETENTION_PRUNE_BATCH_ROWS) break;
    }
    await this.db.delete(payloadBlobs).where(lt(payloadBlobs.createdAt, olderThanMs));
  }

  // Telemetry retention prune — the decision table's equivalent of prunePayloads
  // (it had none before). Strict lower bound on created_at (epoch ms).
  async pruneTelemetry(olderThanMs: number): Promise<number> {
    let total = 0;
    for (;;) {
      const result = (await this.db.execute(sql`
        WITH doomed AS (
          SELECT id FROM telemetry
           WHERE created_at < ${olderThanMs}
           ORDER BY id
           LIMIT ${PG_RETENTION_PRUNE_BATCH_ROWS}
        ), deleted AS (
          DELETE FROM telemetry
           WHERE id IN (SELECT id FROM doomed)
          RETURNING 1
        )
        SELECT COUNT(*)::int AS deleted FROM deleted
      `)) as { rows?: Array<{ deleted: number | string }> } | Array<{ deleted: number | string }>;
      const rows = Array.isArray(result) ? result : (result.rows ?? []);
      const deleted = Number(rows[0]?.deleted ?? 0);
      total += deleted;
      if (deleted < PG_RETENTION_PRUNE_BATCH_ROWS) return total;
    }
  }

  async countTelemetryOlderThan(olderThanMs: number): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(telemetry)
      .where(lt(telemetry.createdAt, olderThanMs));
    return rows[0]?.value ?? 0;
  }

  // Keyset page (id-ordered) of to-be-archived telemetry rows. createdAt is
  // already epoch-ms bigint here, so no Date conversion.
  async selectTelemetryOlderThan(
    olderThanMs: number,
    limit: number,
    afterId?: string,
  ): Promise<TelemetryArchiveRow[]> {
    const conds: SQL[] = [lt(telemetry.createdAt, olderThanMs)];
    if (afterId !== undefined) conds.push(gt(telemetry.id, afterId));
    const rows = await this.db
      .select()
      .from(telemetry)
      .where(and(...conds))
      .orderBy(asc(telemetry.id))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      requestId: r.requestId,
      apiKeyId: r.apiKeyId,
      createdAt: r.createdAt,
      decision: this.toDecision(r),
    }));
  }

  async countPayloadsOlderThan(olderThanMs: number): Promise<number> {
    const rows = await this.db
      .select({ value: count() })
      .from(requestPayloads)
      .where(lt(requestPayloads.createdAt, olderThanMs));
    return rows[0]?.value ?? 0;
  }

  // Keyset page of to-be-archived payloads (requestId is the primary key/cursor).
  async selectPayloadsOlderThan(
    olderThanMs: number,
    limit: number,
    afterId?: string,
  ): Promise<RequestPayloadArchiveRow[]> {
    const conds: SQL[] = [lt(requestPayloads.createdAt, olderThanMs)];
    if (afterId !== undefined) conds.push(gt(requestPayloads.requestId, afterId));
    const rows = await this.db
      .select()
      .from(requestPayloads)
      .where(and(...conds))
      .orderBy(asc(requestPayloads.requestId))
      .limit(limit);
    // Columns hold sentinels for externalized images — rehydrate each row back to
    // the verbatim original body for the archive (same as getPayload).
    const out: RequestPayloadArchiveRow[] = [];
    for (const r of rows) {
      const decode = await this.rehydrateColumns([
        r.requestJson,
        r.responseJson,
        r.upstreamRequestJson,
      ]);
      out.push({
        id: r.requestId,
        requestId: r.requestId,
        requestJson: decode(r.requestJson) ?? "",
        responseJson: r.responseBodyGeneration
          ? await this.readPayloadResponse(r.requestId, r.responseBodyGeneration)
          : decode(r.responseJson),
        upstreamRequestJson: decode(r.upstreamRequestJson) ?? null,
        createdAt: r.createdAt,
      });
    }
    return out;
  }

  // Row -> DecisionRecord. Re-validates through the shared schema so a corrupted
  // row surfaces loudly rather than leaking a malformed shape. jsonb is already
  // parsed by the driver — feed it straight to the schema.
  private toDecision(row: TelemetryRow): DecisionRecord {
    return DecisionRecordSchema.parse(row.decisionJson);
  }
}
