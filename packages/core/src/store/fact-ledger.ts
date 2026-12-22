import {
  type Fact,
  type MemoryFactInput,
  MemoryFactInputSchema,
  type MemoryFactPatch,
  type RawMessage,
} from "@helm/shared";
import { type SQL, sql } from "drizzle-orm";
import {
  factContentHash,
  isBlobText,
  normalizeFactText,
  normalizeSubjectKey,
} from "../memory/forgetting/facts.js";
import { sha256Hex } from "../memory/message-hash.js";
import {
  type FactEvidenceFilter,
  MemoryFactContentHashConflictError,
  type MemoryFactReconcileResult,
} from "./ports.js";

// Both adapters run these single-table statements inside one transaction.
// SQLite takes IMMEDIATE and PostgreSQL serializes writers for this account.
export const lockFacts = (owner: string) =>
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${owner}, 618311))`;
type Scope = { projectId?: string | null; resourceId?: string | null; threadId?: string | null };
function scopeKey(f: Scope) {
  return sha256Hex(JSON.stringify([f.projectId, f.resourceId, f.threadId]));
}
function exact(owner: string, f: Scope) {
  return sql`owner_id=${owner} AND project_id IS NOT DISTINCT FROM ${f.projectId ?? null}
 AND resource_id IS NOT DISTINCT FROM ${f.resourceId ?? null} AND thread_id IS NOT DISTINCT FROM ${f.threadId ?? null}`;
}
function topicDigest(key: string) {
  return "subject:" + sha256Hex(key);
}
export function blockedFact(owner: string, f: Scope & { subjectKey: string; contentHash: string }) {
  return sql`SELECT 1 FROM memory_fact_blocks WHERE owner_id=${owner} AND scope_key=${scopeKey(f)}
 AND digest IN (${topicDigest(f.subjectKey)},${f.contentHash}) LIMIT 1`;
}
export interface LedgerRow {
  id: string;
  content_hash: string;
  event_key: string | null;
  valid_from: number | string;
  expired_at: number | string | null;
  status: string;
  cardinality: string;
  disabled_by: string | null;
}
export function siblings(owner: string, f: Scope & { subjectKey: string }) {
  return sql`SELECT id,content_hash,event_key,valid_from,expired_at,status,cardinality,disabled_by
 FROM memory_facts WHERE ${exact(owner, f)} AND subject_key=${f.subjectKey} ORDER BY valid_from DESC,id DESC`;
}
export function planFact(
  owner: string,
  input: MemoryFactInput,
  rows: LedgerRow[],
  now: number,
  id: string,
  result: MemoryFactReconcileResult,
): SQL[] {
  const f = MemoryFactInputSchema.parse(input);
  if (f.ownerId !== owner || !f.factText.trim() || isBlobText(f.factText))
    throw new Error("invalid memory fact");
  const time = f.validFrom.getTime();
  const event = sha256Hex(
    JSON.stringify([
      scopeKey(f),
      f.subjectKey,
      f.source?.kind,
      f.source?.eventId ?? f.sourceObservationRange ?? [time, f.contentHash],
    ]),
  );
  const same = rows.find(
    (r) => r.content_hash === f.contentHash && r.status === "active" && r.expired_at === null,
  );
  if (
    rows.some(
      (r) =>
        (r.event_key === event && !(r.status === "pruned" && !f.source)) ||
        (r.event_key === null &&
          r.content_hash === f.contentHash &&
          Number(r.valid_from) === time &&
          r.status === "active"),
    )
  )
    return [];
  const many = f.cardinality === "many";
  const active = rows.filter((r) => r.status === "active" && r.cardinality === "one");
  const head = active.find((r) => r.expired_at === null);
  if (same && (many || Number(same.valid_from) <= time)) return [];
  const pending =
    f.source?.kind === "inferred" ||
    f.source?.author === "assistant" ||
    (!many && head && Number(head.valid_from) === time && !same);
  const status = pending ? "archived" : f.status;
  const writes: SQL[] = [];
  let invalid = f.invalidAt?.getTime() ?? null;
  let expired = f.expiredAt?.getTime() ?? null;
  if (!many && status === "active" && expired === null) {
    const next = active.filter((r) => Number(r.valid_from) > time).at(-1);
    const previous = active.find((r) => Number(r.valid_from) < time);
    if (next) {
      invalid = Number(next.valid_from);
      expired = now;
    }
    if (previous && (next || previous.expired_at === null)) {
      writes.push(
        sql`UPDATE memory_facts SET invalid_at=${time},expired_at=coalesce(expired_at,${now}),updated_at=${now},revision=revision+1 WHERE owner_id=${owner} AND id=${previous.id}`,
      );
      if (previous.expired_at === null) result.supersededIds.push(previous.id);
    }
  }
  // Preserve the original soft-delete behavior for legacy producers. A new
  // event with explicit provenance always has its own immutable history.
  const restore =
    (!f.source || f.source.kind === "saved") &&
    !f.sourceObservationRange &&
    !pending &&
    rows.find((r) => r.content_hash === f.contentHash && r.status === "pruned" && !r.disabled_by);
  if (restore) {
    writes.push(
      sql`UPDATE memory_facts SET status='active',expired_at=${expired},invalid_at=${invalid},valid_from=${time},updated_at=${now},event_key=${event},evidence=${f.source ? JSON.stringify(f.source) : null},pinned=${f.pinned ? 1 : 0},revision=revision+1 WHERE id=${restore.id} AND owner_id=${owner}`,
    );
    result.resurrectedIds?.push(restore.id);
  } else {
    writes.push(sql`INSERT INTO memory_facts
  (id,owner_id,project_id,resource_id,thread_id,subject_key,fact_text,content_hash,
  importance,reference_count,referenced_at,valid_from,invalid_at,expired_at,status,
  source_observation_range,created_at,updated_at,event_key,evidence,pinned,cardinality,pending_review)
  VALUES(${id},${owner},${f.projectId ?? null},${f.resourceId ?? null},${f.threadId ?? null},${f.subjectKey},${f.factText},
  ${f.contentHash},${f.importance},${f.referenceCount},${f.referencedAt?.getTime() ?? null},${time},${invalid},${expired},${status},
  ${f.sourceObservationRange ? JSON.stringify(f.sourceObservationRange) : null},${now},${now},${event},${f.source ? JSON.stringify(f.source) : null},${f.pinned ? 1 : 0},${f.cardinality ?? "one"},${pending ? 1 : 0})`);
    if (pending) {
      result.pendingIds ??= [];
      result.pendingIds.push(id);
    } else result.insertedIds.push(id);
  }
  return writes;
}

export function editCollision(f: Fact, text: string) {
  return sql`SELECT id FROM memory_facts WHERE ${exact(f.ownerId, f)} AND id<>${f.id} AND status='active' AND expired_at IS NULL AND content_hash=${factContentHash(text)} LIMIT 1`;
}
export function planEdit(
  f: Fact & { eventKey?: string | null },
  patch: MemoryFactPatch,
  now: number,
  historyId: string,
  conflict?: { id: string },
  actor: "user" | "operator" = "user",
): SQL[] {
  const revision = f.revision ?? 1;
  if (f.disabled || (patch.expectedRevision !== undefined && patch.expectedRevision !== revision))
    return [];
  const changed = patch.factText !== undefined && patch.factText !== f.factText;
  if (changed && (!patch.factText?.trim() || isBlobText(patch.factText) || f.expiredAt !== null))
    return [];
  if (changed && conflict) throw new MemoryFactContentHashConflictError(conflict.id);
  if (patch.status === "active" && f.expiredAt && f.status === "active") return [];
  const updates = [sql`updated_at=${now}`, sql`revision=revision+1`];
  if (patch.useful) {
    if (
      patch.expectedRevision === undefined ||
      f.status !== "active" ||
      f.expiredAt ||
      f.validFrom.getTime() > now ||
      (f.invalidAt && f.invalidAt.getTime() <= now)
    )
      return [];
    updates.push(sql`reference_count=reference_count+1,referenced_at=${now}`);
  }
  const writes: SQL[] = [];
  if (changed && patch.factText) {
    const at = Math.max(now, f.validFrom.getTime() + 1);
    const source = {
      kind: "correction",
      author: actor,
      at: new Date(at).toISOString(),
      eventId: historyId,
    };
    updates.push(
      sql`fact_text=${patch.factText}`,
      sql`content_hash=${factContentHash(patch.factText)}`,
      sql`valid_from=${at}`,
      sql`source_observation_range=NULL`,
      sql`evidence=${JSON.stringify(source)}`,
      sql`event_key=${sha256Hex(historyId)}`,
      sql`embedding=NULL`,
      sql`embedding_model=NULL`,
      sql`embedding_dim=NULL`,
    );
    // Keep the public id stable while preserving the previous event key on the history row.
    writes.push(sql`UPDATE memory_facts SET event_key=${sha256Hex("history:" + historyId)}
    WHERE owner_id=${f.ownerId} AND id=${f.id}`);
    writes.push(sql`INSERT INTO memory_facts (id,owner_id,project_id,resource_id,thread_id,subject_key,fact_text,content_hash,
    importance,reference_count,referenced_at,valid_from,invalid_at,expired_at,status,source_observation_range,
    created_at,updated_at,event_key,evidence,pinned,cardinality,revision)
    SELECT ${historyId},owner_id,project_id,resource_id,thread_id,subject_key,fact_text,content_hash,
    importance,reference_count,referenced_at,valid_from,${at},${now},status,source_observation_range,
    created_at,${now},${f.eventKey ?? null},evidence,pinned,cardinality,revision FROM memory_facts
    WHERE id=${f.id} AND owner_id=${f.ownerId}`);
  }
  if (patch.pinned !== undefined) updates.push(sql`pinned=${patch.pinned ? 1 : 0}`);
  if (patch.importance !== undefined) updates.push(sql`importance=${patch.importance}`);
  if (patch.status !== undefined) {
    updates.push(sql`status=${patch.status},pending_review=0`);
    if (patch.status === "active") updates.push(sql`expired_at=NULL`);
    if (patch.status === "pruned") updates.push(sql`expired_at=${now}`);
  }
  if (patch.invalidAt !== undefined)
    updates.push(sql`invalid_at=${patch.invalidAt?.getTime() ?? null}`);
  writes.push(
    sql`UPDATE memory_facts SET ${sql.join(updates, sql`,`)} WHERE id=${f.id} AND owner_id=${f.ownerId} AND revision=${revision}`,
  );
  return writes;
}
export type SuppressionInput = {
  accountId: string;
  projectId?: string;
  id: string;
  disabled: boolean;
  now: Date;
};
export function suppression(f: Fact, rows: LedgerRow[], input: SuppressionInput): SQL[] {
  if (input.projectId !== undefined && input.projectId !== f.projectId) return [];
  const owner = f.ownerId;
  const now = input.now.getTime();
  if (!input.disabled) {
    if (!rows.some((r) => r.id === f.id && r.disabled_by === f.id)) return [];
    return [
      sql`DELETE FROM memory_fact_blocks WHERE owner_id=${owner} AND scope_key=${scopeKey(f)} AND blocked_by=${f.id}`,
      sql`UPDATE memory_facts SET disabled_by=NULL,status='active',revision=revision+1,updated_at=${now} WHERE ${exact(owner, f)} AND disabled_by=${f.id}`,
    ];
  }
  if (f.disabled || f.status !== "active" || f.expiredAt !== null) return [];
  const targets = rows.filter(
    (r) =>
      !r.disabled_by &&
      r.status === "active" &&
      (f.cardinality === "many" ? r.id === f.id : r.cardinality === "one"),
  );
  const digests = new Set(targets.map((r) => r.content_hash));
  if (f.cardinality !== "many") digests.add(topicDigest(f.subjectKey));
  if (!targets.length) return [];
  return [
    sql`INSERT INTO memory_fact_blocks(owner_id,scope_key,blocked_by,digest) VALUES ${sql.join(
      [...digests].map((d) => sql`(${owner},${scopeKey(f)},${f.id},${d})`),
      sql`,`,
    )}`,
    sql`UPDATE memory_facts SET disabled_by=${f.id},status='archived',revision=revision+1,updated_at=${now} WHERE ${exact(owner, f)} AND id IN ${targets.map((r) => r.id)}`,
  ];
}

// Called in the same snapshot as the source read. Legacy and derived copies
// may lack an event pointer, so also check normalized text and topic.
export function visibleMessages(rows: RawMessage[], disabled: Fact[]) {
  if (!disabled.length) return rows;
  if (disabled.length > 256) return [];
  const blocks = disabled.map((f) => ({
    id: f.source?.messageId,
    body: normalizeFactText(f.factText),
    // A reply may quote only the identifier. Model paraphrases have no
    // sentence-to-source mapping and cannot be safely released after a veto.
    identifiers: normalizeFactText(f.factText).match(/[a-z0-9]+(?:[-._/][a-z0-9]+)+/g) ?? [],
    words: f.cardinality === "many" ? [] : (f.subjectKey.match(/[\p{Script=Han}]{2}/gu) ?? []),
    topic: f.cardinality === "many" ? null : f.subjectKey,
  }));
  return rows.filter((m) => {
    if (m.role === "assistant") return false;
    const body = normalizeFactText(m.content);
    const key = normalizeSubjectKey(m.content);
    return !blocks.some(
      (b) =>
        b.id === m.id ||
        body.includes(b.body) ||
        b.identifiers.some((term) => body.includes(term)) ||
        (b.words.length >= 2 && b.words.every((word) => body.includes(word))) ||
        (b.topic && (key.includes(b.topic) || body.includes(b.topic.replaceAll("-", " ")))),
    );
  });
}

// Same single-table filter in both adapters. Bind literal substrings, including
// two-character Chinese terms. Scope and time must apply before the candidate cap.
export function evidenceClauses(input: FactEvidenceFilter): SQL[] {
  const clauses = [sql`status = 'active' AND disabled_by IS NULL`];
  if (input.since !== undefined) clauses.push(sql`valid_from >= ${input.since}`);
  if (input.until !== undefined) clauses.push(sql`valid_from < ${input.until}`);
  if (input.currentAt !== undefined)
    clauses.push(
      sql`valid_from <= ${input.currentAt} AND (invalid_at IS NULL OR invalid_at > ${input.currentAt}) AND expired_at IS NULL`,
    );
  const conditions = input.terms.map((term) => {
    const pattern = "%" + term.replace(/[!_%]/g, "!$&") + "%";
    return sql`lower(subject_key || ' ' || fact_text) LIKE ${pattern} ESCAPE '!'`;
  });
  clauses.push(conditions.length ? sql`(${sql.join(conditions, sql` OR `)})` : sql`1=0`);
  return clauses;
}
