import {
  type ApiKeyRecord,
  ClientPolicySchema,
  ReasoningEffortSchema,
  readStoredClientPolicy,
} from "@helm/shared";
import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { CreateKeyInput, KeyPatch, KeyStore, RotateKeyInput } from "../ports.js";
import type { PgDb } from "./migrate.js";
import { apiKeys } from "./schema.js";

type ApiKeyRow = typeof apiKeys.$inferSelect & { clientPolicyIsSqlNull?: boolean };
// Drivers decode JSONB null and SQL NULL identically; only SQL NULL disables policy.
const readColumns = {
  ...getTableColumns(apiKeys),
  clientPolicyIsSqlNull: sql<boolean>`${apiKeys.clientPolicy} IS NULL`,
};

// Postgres adapter for the KeyStore port — the supabase implementation. Same
// contract as SqliteKeyStore, but async (postgres-js / pglite). Uses native
// jsonb + boolean (no JSON-string dialect encoding). Stores hash + prefix ONLY —
// never plaintext (principle 7). Revocation is a soft flag, never an in-place
// rewrite of other fields. The adapter never hashes: createKey accepts an
// already-computed hash (hashing lives in auth.keygen).
export class PgKeyStore implements KeyStore {
  constructor(
    private readonly db: PgDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createKey(input: CreateKeyInput): Promise<ApiKeyRecord> {
    const row = {
      keyId: input.keyId,
      hash: input.hash,
      prefix: input.prefix,
      secretEnc: input.secretEnc ?? null,
      clientPolicy:
        input.clientPolicy == null ? null : ClientPolicySchema.parse(input.clientPolicy),
      accountId: input.accountId,
      role: input.role,
      // Human-readable label: undefined input => NULL => unnamed.
      name: input.name ?? null,
      allowedLanes: input.allowedLanes ?? null,
      allowCustomModel: input.allowCustomModel ?? false,
      blockedModels: input.blockedModels ?? null,
      allowFastMode: input.allowFastMode ?? false,
      disabled: false,
      suspended: false,
      // Per-key rate-limit override: undefined input => NULL => inherit system default.
      rateLimitRpm: input.rateLimitRpm ?? null,
      rateLimitTpm: input.rateLimitTpm ?? null,
      // Per-key usage budgets: undefined => NULL => no cap. behavior defaults to degrade.
      budgetRequests: input.budgetRequests ?? null,
      budgetTokens: input.budgetTokens ?? null,
      budgetSpendUsd: input.budgetSpendUsd ?? null,
      budgetWindowSeconds: input.budgetWindowSeconds ?? null,
      budgetWeeklyAnchor: input.budgetWeeklyAnchor ?? null,
      overBudgetBehavior: input.overBudgetBehavior ?? "degrade",
      degradeLane: input.degradeLane ?? null,
      // Max in-flight requests: undefined => NULL => unlimited.
      concurrencyLimit: input.concurrencyLimit ?? null,
      // Memory defaults: omitted stays fail-safe ("off"). Pass memoryMode
      // explicitly to enable observe/inject for this key.
      memoryMode: input.memoryMode ?? "off",
      memoryProjectId: input.memoryProjectId ?? null,
      // undefined => "auto": a memory-on key derives its thread from client signals
      // out of the box (issue #97). Pass "header" explicitly to opt out.
      memoryThreadSource: input.memoryThreadSource ?? "auto",
      requestContentMode: input.requestContentMode ?? null,
      maxReasoningEffort: input.maxReasoningEffort ?? null,
      createdAt: this.now().getTime(),
    };
    await this.db.insert(apiKeys).values(row);
    return this.toRecord(row as ApiKeyRow);
  }

  async getByHash(hash: string): Promise<ApiKeyRecord | null> {
    const rows = await this.db
      .select(readColumns)
      .from(apiKeys)
      .where(eq(apiKeys.hash, hash))
      .limit(1);
    const row = rows[0];
    return row ? this.toRecord(row) : null;
  }

  async getById(keyId: string): Promise<ApiKeyRecord | null> {
    const rows = await this.db
      .select(readColumns)
      .from(apiKeys)
      .where(eq(apiKeys.keyId, keyId))
      .limit(1);
    const row = rows[0];
    return row ? this.toRecord(row) : null;
  }

  async memoryWriters(accountId: string) {
    return await this.db
      .select({ keyId: apiKeys.keyId, projectId: apiKeys.memoryProjectId })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.accountId, accountId),
          eq(apiKeys.disabled, false),
          eq(apiKeys.suspended, false),
          eq(apiKeys.role, "user"),
          inArray(apiKeys.memoryMode, ["observe", "inject"]),
        ),
      );
  }

  async list(): Promise<ApiKeyRecord[]> {
    // Deterministic order: creation time, key_id as the unique tiebreaker. Without an
    // explicit ORDER BY Postgres returns rows in an unspecified order that shifts as
    // rows are updated/deleted, so the admin list appeared to reshuffle between loads.
    const rows = await this.db
      .select(readColumns)
      .from(apiKeys)
      .orderBy(asc(apiKeys.createdAt), asc(apiKeys.keyId));
    return rows.map((r) => this.toRecord(r));
  }

  async disable(keyId: string): Promise<void> {
    const res = await this.db
      .update(apiKeys)
      .set({ disabled: true })
      .where(eq(apiKeys.keyId, keyId))
      .returning();
    if (res.length === 0) {
      throw new Error(`key not found: ${keyId}`);
    }
  }

  // Hard delete: physically remove the row. The "must be disabled first" policy
  // is enforced by the admin route, not here. Throws on unknown id (fail-loud).
  async deleteKey(keyId: string): Promise<void> {
    const res = await this.db.delete(apiKeys).where(eq(apiKeys.keyId, keyId)).returning();
    if (res.length === 0) {
      throw new Error(`key not found: ${keyId}`);
    }
  }

  // Edit ONLY the cap columns PRESENT in `patch` (null clears: rate limit →
  // inherit, allowed_lanes → no whitelist). Omitted fields are left untouched,
  // so a partial PATCH never rewrites a sibling column (no concurrent-clobber).
  // NEVER touches role or the immutable identity. Throws on unknown id.
  async updateKey(keyId: string, patch: KeyPatch): Promise<void> {
    const set: Partial<
      Pick<
        ApiKeyRow,
        | "suspended"
        | "name"
        | "allowedLanes"
        | "allowCustomModel"
        | "clientPolicy"
        | "blockedModels"
        | "allowFastMode"
        | "rateLimitRpm"
        | "rateLimitTpm"
        | "budgetRequests"
        | "budgetTokens"
        | "budgetSpendUsd"
        | "budgetWindowSeconds"
        | "budgetWeeklyAnchor"
        | "overBudgetBehavior"
        | "degradeLane"
        | "concurrencyLimit"
        | "memoryMode"
        | "memoryProjectId"
        | "memoryThreadSource"
        | "requestContentMode"
        | "maxReasoningEffort"
      >
    > = {};
    if (patch.suspended !== undefined) set.suspended = patch.suspended;
    // Rename (null clears back to unnamed). Cosmetic only.
    if (patch.name !== undefined) set.name = patch.name;
    // Native jsonb: assign the array (or null = no cap) directly, no stringify.
    if (patch.allowedLanes !== undefined) set.allowedLanes = patch.allowedLanes;
    if (patch.allowCustomModel !== undefined) set.allowCustomModel = patch.allowCustomModel;
    if (patch.clientPolicy !== undefined)
      set.clientPolicy =
        patch.clientPolicy === null ? null : ClientPolicySchema.parse(patch.clientPolicy);
    if (patch.blockedModels !== undefined) set.blockedModels = patch.blockedModels;
    if (patch.allowFastMode !== undefined) set.allowFastMode = patch.allowFastMode;
    if (patch.rateLimitRpm !== undefined) set.rateLimitRpm = patch.rateLimitRpm;
    if (patch.rateLimitTpm !== undefined) set.rateLimitTpm = patch.rateLimitTpm;
    if (patch.budgetWeeklyAnchor !== undefined) set.budgetWeeklyAnchor = patch.budgetWeeklyAnchor;
    if (patch.budgetRequests !== undefined) set.budgetRequests = patch.budgetRequests;
    if (patch.budgetTokens !== undefined) set.budgetTokens = patch.budgetTokens;
    if (patch.budgetSpendUsd !== undefined) set.budgetSpendUsd = patch.budgetSpendUsd;
    if (patch.budgetWindowSeconds !== undefined)
      set.budgetWindowSeconds = patch.budgetWindowSeconds;
    if (patch.overBudgetBehavior !== undefined) set.overBudgetBehavior = patch.overBudgetBehavior;
    if (patch.degradeLane !== undefined) set.degradeLane = patch.degradeLane;
    if (patch.concurrencyLimit !== undefined) set.concurrencyLimit = patch.concurrencyLimit;
    if (patch.memoryMode !== undefined) set.memoryMode = patch.memoryMode;
    if (patch.memoryProjectId !== undefined) set.memoryProjectId = patch.memoryProjectId;
    if (patch.memoryThreadSource !== undefined) set.memoryThreadSource = patch.memoryThreadSource;
    if (patch.requestContentMode !== undefined) set.requestContentMode = patch.requestContentMode;
    if (patch.maxReasoningEffort !== undefined) set.maxReasoningEffort = patch.maxReasoningEffort;
    if (Object.keys(set).length === 0) {
      // No-op patch: still verify the key exists (fail-loud on unknown id).
      const rows = await this.db
        .select(readColumns)
        .from(apiKeys)
        .where(eq(apiKeys.keyId, keyId))
        .limit(1);
      if (rows.length === 0) throw new Error(`key not found: ${keyId}`);
      return;
    }
    const res = await this.db.update(apiKeys).set(set).where(eq(apiKeys.keyId, keyId)).returning();
    if (res.length === 0) {
      throw new Error(`key not found: ${keyId}`);
    }
  }

  async rotateKey(keyId: string, input: RotateKeyInput): Promise<void> {
    const res = await this.db
      .update(apiKeys)
      .set({
        hash: input.hash,
        prefix: input.prefix,
        secretEnc: input.secretEnc ?? null,
      })
      .where(eq(apiKeys.keyId, keyId))
      .returning();
    if (res.length === 0) {
      throw new Error(`key not found: ${keyId}`);
    }
  }

  async getSecretEnc(keyId: string): Promise<string | null> {
    const rows = await this.db
      .select({ secretEnc: apiKeys.secretEnc })
      .from(apiKeys)
      .where(eq(apiKeys.keyId, keyId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      throw new Error(`key not found: ${keyId}`);
    }
    return row.secretEnc ?? null;
  }

  // Row -> port record. Native jsonb/boolean restored directly; exposes hash +
  // prefix only.
  private toRecord(row: ApiKeyRow): ApiKeyRecord {
    return {
      key_id: row.keyId,
      hash: row.hash,
      prefix: row.prefix,
      account_id: row.accountId,
      role: row.role === "root" ? "root" : "user",
      name: row.name ?? null,
      allowed_lanes: row.allowedLanes ?? null,
      allow_custom_model: row.allowCustomModel,
      client_policy:
        row.clientPolicy === null && row.clientPolicyIsSqlNull !== false
          ? null
          : readStoredClientPolicy(row.clientPolicy),
      blocked_models: row.blockedModels ?? null,
      allow_fast_mode: row.allowFastMode,
      disabled: row.disabled,
      suspended: row.suspended,
      rate_limit_rpm: row.rateLimitRpm ?? null,
      rate_limit_tpm: row.rateLimitTpm ?? null,
      budget_requests: row.budgetRequests ?? null,
      budget_tokens: row.budgetTokens ?? null,
      budget_spend_usd: row.budgetSpendUsd ?? null,
      budget_window_seconds: row.budgetWindowSeconds ?? null,
      budget_weekly_anchor: row.budgetWeeklyAnchor ?? null,
      over_budget_behavior: row.overBudgetBehavior === "reject" ? "reject" : "degrade",
      degrade_lane: row.degradeLane ?? null,
      concurrency_limit: row.concurrencyLimit ?? null,
      // Text-column enums narrowed defensively (mirrors over_budget_behavior).
      memory_mode:
        row.memoryMode === "inject" ? "inject" : row.memoryMode === "observe" ? "observe" : "off",
      memory_project_id: row.memoryProjectId ?? null,
      memory_thread_source: row.memoryThreadSource === "auto" ? "auto" : "header",
      request_content_mode:
        row.requestContentMode === "none" ||
        row.requestContentMode === "payload" ||
        row.requestContentMode === "session"
          ? row.requestContentMode
          : null,
      // Defensive narrow of the free-text column to the effort enum; anything
      // unrecognized (or NULL) => no cap.
      max_reasoning_effort: ReasoningEffortSchema.safeParse(row.maxReasoningEffort).data ?? null,
    };
  }
}
