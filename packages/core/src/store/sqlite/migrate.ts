import { decodeScopeId, encodeScopeId } from "@helm/shared";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import {
  MALFORMED_JOB_QUARANTINE_ACCOUNT_ID,
  quarantinedMalformedJobThreadId,
  quarantinedRawThreadId,
} from "../../memory/thread-scope.js";
import { runtimeMemoryBudget } from "../../runtime/memory-budget.js";
import * as schema from "./schema.js";

type Schema = typeof schema;

// Drizzle instance bound to our schema, with the raw better-sqlite3 handle
// attached for lifecycle control. Named explicitly so the exported function's
// return type can be referenced across module boundaries (avoids TS4058).
export type SqliteDb = BetterSQLite3Database<Schema> & {
  readonly $sqlite: Database.Database;
  // docs/14 — whether the sqlite-vec extension loaded on this connection. The hybrid
  // recall vector leg (vec0 KNN) is used only when true; on false the store degrades
  // to FTS+score (fail-open — a missing/unloadable extension never crashes startup).
  readonly $vecLoaded: boolean;
};

// Checked-in, ordered migrations. Each runs exactly once per database; the
// _migrations table records applied versions so re-running is idempotent. We
// apply DDL directly (rather than via drizzle-kit's generated bundle) so the
// adapter is self-contained and needs no build-time codegen step.
type Migration =
  | {
      readonly version: number;
      readonly sql: string;
      readonly run?: never;
    }
  | {
      readonly version: number;
      readonly run: (db: Database.Database) => void;
      readonly sql?: never;
    };

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS api_keys (
        key_id TEXT PRIMARY KEY,
        hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        account_id TEXT NOT NULL,
        role TEXT NOT NULL,
        max_lane TEXT,
        allowed_lanes TEXT,
        allow_custom_model INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS telemetry (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        api_key_id TEXT NOT NULL,
        decision_json TEXT NOT NULL,
        final_status TEXT,
        cost_usd INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_telemetry_created_at ON telemetry (created_at DESC);
    `,
  },
  {
    // Memory middleware tables (docs/08 "storage model"). POST-MVP persistence floor:
    // build only — no read/inject. Deliberately ISOLATED from routing/key
    // tables (no FK to lanes/policies/api_keys); memory_messages references
    // memory_threads ONLY. source_message_range is NOT NULL so compressed
    // observations stay auditable against originals (docs/08).
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS memory_threads (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        resource_id TEXT,
        owner_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES memory_threads (id),
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        token_estimate INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_observations (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES memory_threads (id),
        source_message_range TEXT NOT NULL,
        observation_text TEXT NOT NULL,
        observed_at INTEGER NOT NULL,
        referenced_at INTEGER,
        priority INTEGER,
        tags TEXT
      );

      CREATE TABLE IF NOT EXISTS memory_reflections (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        resource_id TEXT,
        thread_id TEXT,
        reflection_text TEXT NOT NULL,
        version INTEGER NOT NULL,
        token_estimate INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_messages_thread ON memory_messages (thread_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_memory_observations_thread ON memory_observations (thread_id, observed_at);
    `,
  },
  {
    // Per-key rate-limit token buckets (docs/06 "rate limits & quotas"). One row per
    // (key_id, dim); tokens is REAL so fractional refill survives reads. key_id
    // only — NEVER a plaintext/hashed key (principle 7). Counters live here (not
    // process memory) so windows survive restarts and span instances.
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS rate_limit_buckets (
        key_id TEXT NOT NULL,
        dim TEXT NOT NULL,
        tokens REAL NOT NULL,
        last_refill_ms INTEGER NOT NULL,
        PRIMARY KEY (key_id, dim)
      );
    `,
  },
  {
    // Agentic Signals (POST-MVP feedback layer; docs/02, research-notes "Plano").
    // One row per (task_type, lane): the latest rolled-up, REDACTED observation,
    // written ASYNCHRONOUSLY by the background collector — never on the request
    // path. NO key/payload column (principle 7); only aggregate dimensions. Two
    // fallback rates are SEPARATE columns (principle 5): fallback_rate =
    // execution (in-chain swap), classifier_fallback_rate = classification
    // (→ balanced). PRIMARY KEY makes upsert idempotent so re-collecting a window
    // never double-counts.
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS routing_signals (
        task_type TEXT NOT NULL,
        lane TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        window_end INTEGER NOT NULL,
        samples INTEGER NOT NULL,
        success_rate REAL NOT NULL,
        fallback_rate REAL NOT NULL,
        classifier_fallback_rate REAL NOT NULL,
        error_rate REAL NOT NULL,
        p50_latency_ms REAL NOT NULL,
        p95_latency_ms REAL NOT NULL,
        avg_cost_usd REAL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (task_type, lane)
      );
    `,
  },
  {
    // Optional config key/value persistence (ConfigStore port; admin write-back).
    // MVP is yaml-first; reserved for runtime overrides. No secrets stored here.
    version: 5,
    sql: `
      CREATE TABLE IF NOT EXISTS config_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // Relax telemetry.cost_usd from INTEGER -> REAL so fractional USD costs are
    // not truncated, mirroring the pg adapter's DOUBLE PRECISION (cost_usd
    // dialect divergence). SQLite can't ALTER a column's declared type, so we
    // rebuild the table: copy rows into a REAL-typed clone, swap names, restore
    // the index. v1 ships untouched — this is a NEW forward step so the
    // _migrations ledger stays honest.
    version: 6,
    sql: `
      CREATE TABLE telemetry_new (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL UNIQUE,
        api_key_id TEXT NOT NULL,
        decision_json TEXT NOT NULL,
        final_status TEXT,
        cost_usd REAL,
        created_at INTEGER NOT NULL
      );

      INSERT INTO telemetry_new (id, request_id, api_key_id, decision_json, final_status, cost_usd, created_at)
        SELECT id, request_id, api_key_id, decision_json, final_status, cost_usd, created_at FROM telemetry;

      DROP TABLE telemetry;

      ALTER TABLE telemetry_new RENAME TO telemetry;

      CREATE INDEX IF NOT EXISTS idx_telemetry_created_at ON telemetry (created_at DESC);
    `,
  },
  {
    // Full request/response body capture (admin "System Settings" →
    // capture_payloads). SEPARATE table so it prunes independently
    // (payload_retention_days) and never bloats the decision JSON. NOT redacted
    // — verbatim client request + assembled response. NO plaintext key (the
    // bearer lives in the Authorization header, never in the stored chat body).
    // The created_at index drives the retention auto-prune.
    version: 7,
    sql: `
      CREATE TABLE IF NOT EXISTS request_payloads (
        request_id TEXT PRIMARY KEY,
        request_json TEXT NOT NULL,
        response_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_request_payloads_created_at ON request_payloads (created_at);
    `,
  },
  {
    // Per-key rate-limit OVERRIDE columns on api_keys (docs/06 "rate limits & quotas"). Two
    // nullable integer columns: NULL = inherit the system default at check time;
    // a value (0 = unlimited) overrides that one dimension for this key. Additive
    // — existing rows get NULL and therefore keep inheriting the default. Distinct
    // from rate_limit_buckets (v3, the runtime counters); these are config.
    version: 8,
    sql: `
      ALTER TABLE api_keys ADD COLUMN rate_limit_rpm INTEGER;
      ALTER TABLE api_keys ADD COLUMN rate_limit_tpm INTEGER;
    `,
  },
  {
    // Persisted OAuth subscription credentials (issue #38). One row per
    // (provider_id, account). access_enc/refresh_enc are AES-256-GCM CIPHERTEXT —
    // the only reversibly-stored secrets in Helm (replayed to the token endpoint),
    // so encrypted at rest (store/crypto/token-cipher.ts). meta holds
    // provider-specific JSON (e.g. copilot proxy base). Composite PK makes the
    // rotation write-back an idempotent upsert.
    version: 9,
    sql: `
      CREATE TABLE IF NOT EXISTS oauth_tokens (
        provider_id TEXT NOT NULL,
        account TEXT NOT NULL,
        access_enc TEXT,
        refresh_enc TEXT,
        expires_at INTEGER,
        meta TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (provider_id, account)
      );
    `,
  },
  {
    // Retire the per-key max_lane CEILING. Lanes are parallel, not a strict
    // hierarchy (only economy<balanced<premium rank; coding/json/vision are
    // unranked task lanes), so the ceiling was ill-defined for most lanes and
    // fully subsumed by the allowed_lanes whitelist (to "cap at balanced" just
    // whitelist economy+balanced). DROP COLUMN is supported by the bundled SQLite
    // (3.35+); the column is unindexed so the drop is a metadata-only rewrite. v1
    // ships untouched — this is a forward step (any stored ceilings are discarded).
    version: 10,
    sql: `
      ALTER TABLE api_keys DROP COLUMN max_lane;
    `,
  },
  {
    // Per-key USAGE BUDGETS (docs/06 "usage budgets"). Additive — existing rows get
    // NULL caps (= no budget) + over_budget_behavior 'degrade'. Two parts: (a) six
    // budget config columns on api_keys; (b) the usage_budget_buckets counter table
    // (rolling token buckets, one row per key_id+dim, mirrors rate_limit_buckets but
    // with a configurable window). tokens REAL so fractional spend/refill survive;
    // may go negative (soft cap settled post-served). key_id only (principle 7).
    version: 11,
    sql: `
      ALTER TABLE api_keys ADD COLUMN budget_requests INTEGER;
      ALTER TABLE api_keys ADD COLUMN budget_tokens INTEGER;
      ALTER TABLE api_keys ADD COLUMN budget_spend_usd REAL;
      ALTER TABLE api_keys ADD COLUMN budget_window_seconds INTEGER;
      ALTER TABLE api_keys ADD COLUMN over_budget_behavior TEXT NOT NULL DEFAULT 'degrade';
      ALTER TABLE api_keys ADD COLUMN degrade_lane TEXT;

      CREATE TABLE IF NOT EXISTS usage_budget_buckets (
        key_id TEXT NOT NULL,
        dim TEXT NOT NULL,
        tokens REAL NOT NULL,
        last_refill_ms INTEGER NOT NULL,
        PRIMARY KEY (key_id, dim)
      );
    `,
  },
  {
    // Per-account OAuth subscription USAGE + QUOTA observability (providers page).
    // oauth_usage: one additive daily aggregate per (provider_id, account, day) —
    // day = UTC-midnight epoch ms; cost_usd REAL nullable (flat-rate plans report
    // no cost). oauth_quota: latest rate-limit window snapshot per (provider_id,
    // account), windows as JSON text. Both are pure aggregate OBSERVABILITY (no
    // key/payload column, principle 7); writes are fail-open at the call site.
    version: 12,
    sql: `
      CREATE TABLE IF NOT EXISTS oauth_usage (
        provider_id TEXT NOT NULL,
        account TEXT NOT NULL,
        day INTEGER NOT NULL,
        requests INTEGER NOT NULL,
        tokens INTEGER NOT NULL,
        cost_usd REAL,
        first_seen_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (provider_id, account, day)
      );

      CREATE INDEX IF NOT EXISTS idx_oauth_usage_day ON oauth_usage (day);

      CREATE TABLE IF NOT EXISTS oauth_quota (
        provider_id TEXT NOT NULL,
        account TEXT NOT NULL,
        windows TEXT NOT NULL,
        captured_at INTEGER NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (provider_id, account)
      );
    `,
  },
  {
    // Per-key max in-flight requests (issue #93 concurrency overflow queue).
    // Additive — existing rows get NULL (= unlimited; like the budgets, 0 is not
    // a sentinel). The in-flight counter itself is process memory (single-process
    // FIFO semaphore), so no counter table — only the configured limit persists.
    version: 13,
    sql: `
      ALTER TABLE api_keys ADD COLUMN concurrency_limit INTEGER;
    `,
  },
  {
    // Memory job queue scan index (docs/08 Phase 2). The unique open-job
    // boundary is added in v16 after cleanup, so old duplicate open rows cannot
    // make first-time upgrades fail before the cleanup migration runs.
    version: 14,
    sql: `
      CREATE TABLE IF NOT EXISTS memory_jobs (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_jobs_type_scope_status
        ON memory_jobs (type, scope_id, status);
    `,
  },
  {
    // Bind memory_reflections to the authenticated account owner so project or
    // resource ids reused by another account cannot read long-lived memory.
    version: 15,
    sql: `
      CREATE TABLE IF NOT EXISTS memory_reflections (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        resource_id TEXT,
        thread_id TEXT,
        reflection_text TEXT NOT NULL,
        version INTEGER NOT NULL,
        token_estimate INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      ALTER TABLE memory_reflections ADD COLUMN owner_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_memory_reflections_owner_scope
        ON memory_reflections (owner_id, project_id, resource_id, thread_id, version DESC);
    `,
  },
  {
    // DB-level open-job dedupe boundary. The original v14 scan index was non-unique;
    // this additive migration makes concurrent enqueueJob calls collapse atomically.
    version: 16,
    sql: `
      UPDATE memory_jobs
      SET status = 'failed',
          error = COALESCE(error || '\n', '') || 'migration cleanup: closed duplicate open memory job before uniq_memory_jobs_open_type_scope',
          updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
      WHERE status IN ('pending', 'running')
        AND EXISTS (
          SELECT 1
          FROM memory_jobs keep
          WHERE keep.type = memory_jobs.type
            AND keep.scope_id = memory_jobs.scope_id
            AND keep.status IN ('pending', 'running')
            AND (
              keep.created_at < memory_jobs.created_at
              OR (keep.created_at = memory_jobs.created_at AND keep.id < memory_jobs.id)
            )
        );

      CREATE UNIQUE INDEX IF NOT EXISTS uniq_memory_jobs_open_type_scope
        ON memory_jobs (type, scope_id)
        WHERE status IN ('pending', 'running');
    `,
  },
  {
    // Per-key MEMORY DEFAULTS (issue #97). Additive — existing rows get the
    // fail-safe defaults (memory off, no project, header-only thread source), so
    // unconfigured keys behave exactly as before. Explicit x-memory-* request
    // headers always override these at resolve time.
    version: 17,
    sql: `
      ALTER TABLE api_keys ADD COLUMN memory_mode TEXT NOT NULL DEFAULT 'off';
      ALTER TABLE api_keys ADD COLUMN memory_project_id TEXT;
      ALTER TABLE api_keys ADD COLUMN memory_thread_source TEXT NOT NULL DEFAULT 'header';
    `,
  },
  {
    // Memory FORGETTING & TIERING schema deltas (docs/12 "Schema deltas"). All
    // additive, all nullable-or-defaulted, so existing rows + existing tests are
    // untouched and — gated behind forgetting.enabled (default false) — runtime
    // is byte-identical to today until the flag is flipped. Three parts:
    //   (a) mid tier (memory_observations) gets the forgetting-score columns;
    //       referenced_at already exists (v2) and is REUSED.
    //   (b) long tier (memory_reflections) gets reference tracking + visibility
    //       only — reflections are slow-changing, so no importance/archived.
    //   (c) the new memory_facts long-tier table. owner_id (= accountId) is the
    //       TENANT BOUNDARY (a fact may have a null thread_id, so it cannot lean
    //       on memory_threads.owner_id like observations do — docs/12 "Tenant
    //       isolation"). The content_hash dedup index is ACCOUNT-scoped
    //       (UNIQUE(owner_id, content_hash)), never global. DDL copied verbatim
    //       from docs/12; epoch-ms timestamps are INTEGER to match the existing
    //       memory columns' value space.
    version: 18,
    sql: `
      ALTER TABLE memory_observations ADD COLUMN reference_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE memory_observations ADD COLUMN importance      REAL    NOT NULL DEFAULT 0.5;
      ALTER TABLE memory_observations ADD COLUMN status          TEXT    NOT NULL DEFAULT 'active';
      ALTER TABLE memory_observations ADD COLUMN archived_at     INTEGER;
      ALTER TABLE memory_observations ADD COLUMN expired_at      INTEGER;

      ALTER TABLE memory_reflections ADD COLUMN referenced_at   INTEGER;
      ALTER TABLE memory_reflections ADD COLUMN reference_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE memory_reflections ADD COLUMN status          TEXT    NOT NULL DEFAULT 'active';

      CREATE TABLE IF NOT EXISTS memory_facts (
        id            TEXT PRIMARY KEY,
        owner_id      TEXT    NOT NULL,
        project_id    TEXT,
        resource_id   TEXT,
        thread_id     TEXT,
        subject_key   TEXT    NOT NULL,
        fact_text     TEXT    NOT NULL,
        content_hash  TEXT    NOT NULL,
        importance    REAL    NOT NULL DEFAULT 0.5,
        reference_count INTEGER NOT NULL DEFAULT 0,
        referenced_at INTEGER,
        valid_from    INTEGER NOT NULL,
        invalid_at    INTEGER,
        expired_at    INTEGER,
        status        TEXT    NOT NULL DEFAULT 'active',
        source_observation_range TEXT,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_facts_hash    ON memory_facts (owner_id, content_hash);
      CREATE INDEX        IF NOT EXISTS idx_memory_facts_subject ON memory_facts (owner_id, project_id, resource_id, thread_id, subject_key);
      CREATE INDEX        IF NOT EXISTS idx_memory_facts_active  ON memory_facts (owner_id, status, expired_at);
    `,
  },
  {
    // Per-key human-readable NAME — a cosmetic label so an operator can tell which
    // project/client a key belongs to (the prefix alone is opaque). Additive +
    // nullable, so existing rows + fixtures are untouched (NULL = unnamed). Never an
    // auth/routing input.
    version: 19,
    sql: `
      ALTER TABLE api_keys ADD COLUMN name TEXT;
    `,
  },
  {
    // Auto-compaction model→price resolution: the alias of the model that served
    // the thread's latest turn, stamped best-effort by observeOutbound and read
    // back by the background observer to price the compaction ledger. Additive +
    // nullable (NULL = never stamped → the policy's price heuristics apply).
    version: 20,
    sql: `
      ALTER TABLE memory_threads ADD COLUMN last_served_model TEXT;
    `,
  },
  {
    // Idempotent memory-message ingest (re-ingestion bug fix). The client re-sends
    // the FULL transcript every turn; the old blind INSERT grew memory_messages
    // O(n²) (97% duplicate rows in prod) and starved the observer (re-inserted
    // rows get new ids, never covered by old observations → endless re-compaction).
    // Steps, ORDERED: (a) add nullable message_index/content_hash columns;
    // (b) collapse only complete occurrence-key collisions; legacy rows with no
    // occurrence key are preserved because duplicate ingest is indistinguishable
    // from legitimate repeated turns; (c) the UNIQUE boundary the write path
    // targets via ON CONFLICT DO NOTHING.
    // Historical rows keep NULL hashes/indexes until the ops script backfills them;
    // NULLs are DISTINCT in sqlite unique indexes, so the index still builds.
    version: 21,
    sql: `
      ALTER TABLE memory_messages ADD COLUMN message_index INTEGER;

      ALTER TABLE memory_messages ADD COLUMN content_hash TEXT;

      DELETE FROM memory_messages
      WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid,
                 ROW_NUMBER() OVER (
                   PARTITION BY thread_id, message_index, role, content_hash
                   ORDER BY created_at ASC, id ASC
                 ) AS rn
          FROM memory_messages
          WHERE message_index IS NOT NULL
            AND content_hash IS NOT NULL
        )
        WHERE rn > 1
      );

      CREATE UNIQUE INDEX IF NOT EXISTS uniq_memory_messages_thread_idx_role_hash
        ON memory_messages (thread_id, message_index, role, content_hash);
    `,
  },
  {
    // Dashboard token accounting: denormalize the served completion's token counts
    // + served model onto telemetry for cheap SQL aggregation (SUM / GROUP BY) on
    // the admin homepage. All additive + nullable (NULL = pre-feature row / usage
    // not measured); forward-only — legacy rows stay NULL. The counts come from the
    // gateway's post-served usage stamp (DecisionRecord.usage); served_model mirrors
    // final.provider_model so the by-model breakdown needs no json_extract.
    version: 22,
    sql: `
      ALTER TABLE telemetry ADD COLUMN prompt_tokens INTEGER;

      ALTER TABLE telemetry ADD COLUMN completion_tokens INTEGER;

      ALTER TABLE telemetry ADD COLUMN cached_tokens INTEGER;

      ALTER TABLE telemetry ADD COLUMN cache_creation_tokens INTEGER;

      ALTER TABLE telemetry ADD COLUMN served_model TEXT;
    `,
  },
  {
    // Timezone-aware OAuth usage: rebucket from UTC-DAY to UTC-HOUR so the providers
    // page can roll usage up by the ADMIN's LOCAL day at read time (the gateway is
    // tz-agnostic at write time, so it can only floor in UTC — the admin's offset is
    // known only on read). Pure rename: the write path now floors `now` to the hour
    // and the read path sums the hours inside the viewer's local day. Existing daily
    // rows (UTC-midnight) stay valid hour-floor values (the 00:00 UTC bucket); their
    // intra-day distribution is lost — acceptable for an observability artifact.
    version: 23,
    sql: `
      ALTER TABLE oauth_usage RENAME COLUMN day TO bucket_ms;

      DROP INDEX IF EXISTS idx_oauth_usage_day;

      CREATE INDEX IF NOT EXISTS idx_oauth_usage_bucket_ms ON oauth_usage (bucket_ms);
    `,
  },
  {
    // Forwarded-upstream request capture: the EXACT provider-native body sent
    // upstream (AFTER memory injection + protocol translation), so the admin
    // request detail shows what the model actually received — not just the
    // pre-injection client body. Additive + nullable (NULL = pre-feature row,
    // capture off, or no provider served); forward-only. Verbatim bytes, no
    // plaintext key (the bearer is an HTTP header, never the chat body).
    version: 24,
    sql: `
      ALTER TABLE request_payloads ADD COLUMN upstream_request_json TEXT;
    `,
  },
  {
    // True-TPS denominator: denormalize the served-stream generation window
    // (DecisionRecord.generation_ms — first→last forwarded chunk, gateway-timed) so
    // the dashboard's aggregate tokens/sec is a plain SUM, not a json_extract scan.
    // Additive + nullable (NULL = non-streaming / pre-feature row); forward-only —
    // legacy rows stay NULL and never count toward the rate.
    version: 25,
    sql: `
      ALTER TABLE telemetry ADD COLUMN generation_ms INTEGER;
    `,
  },
  {
    // OAuth account auto-park: a per-account cooldown the scheduler honors. When an
    // account hits its usage/rate limit (saturated quota window or a 429) it is
    // parked out of the pool until this epoch-ms timestamp, then auto-recovers. The
    // "Reset usage" admin action sets it back to NULL. Additive + nullable (NULL =
    // not limited = every pre-feature row); forward-only.
    version: 26,
    sql: `
      ALTER TABLE oauth_quota ADD COLUMN usage_limited_until_ms INTEGER;
    `,
  },
  {
    // Memory-job claim index (review M7): the worker's claimPendingJobs runs on every
    // tick + every debounced wake — WHERE status='pending' OR (status='running' AND
    // updated_at<=staleBefore) ORDER BY created_at, id. With no leading-status index it
    // was a full scan + sort of memory_jobs, which grows until the cleanup cadence
    // prunes finished rows. (status, created_at, id) serves the hot pending branch's
    // filter + order directly. Additive + idempotent; forward-only.
    version: 27,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_memory_jobs_claim ON memory_jobs (status, created_at, id);
    `,
  },
  {
    // docs/14 / docs/12 P8 — hybrid fact retrieval. Three additions to memory_facts,
    // none depend on the sqlite-vec extension (so this migration ALWAYS applies, even
    // where the extension is absent — fail-open):
    //   1. embedding columns: the vector (BLOB of a Float32Array) + the model id +
    //      dim it was produced with (for lazy re-embed on a model change; never mix
    //      vectors from two models in one index).
    //   2. an FTS5 EXTERNAL-CONTENT table over fact_text with the `trigram` tokenizer
    //      — trigram indexes 3-char windows so it matches BOTH CJK (unicode61 collapses
    //      a Chinese run to one token) and Latin substrings without a segmenter.
    //      external-content stores ONLY the inverted index, not a copy of the text
    //      (lean — the request_payloads bloat lesson). Triggers keep it in sync;
    //      'rebuild' backfills existing rows.
    // The vec0 virtual table is NOT created here (its FLOAT[dim] width needs the
    // runtime embedding_dimensions); the store creates it lazily once the extension is
    // loaded and a dimension is known.
    version: 28,
    sql: `
      ALTER TABLE memory_facts ADD COLUMN embedding BLOB;
      ALTER TABLE memory_facts ADD COLUMN embedding_model TEXT;
      ALTER TABLE memory_facts ADD COLUMN embedding_dim INTEGER;

      CREATE VIRTUAL TABLE memory_facts_fts USING fts5(
        fact_text,
        content='memory_facts',
        content_rowid='rowid',
        tokenize='trigram'
      );
      INSERT INTO memory_facts_fts(memory_facts_fts) VALUES('rebuild');

      CREATE TRIGGER memory_facts_fts_ai AFTER INSERT ON memory_facts BEGIN
        INSERT INTO memory_facts_fts(rowid, fact_text) VALUES (new.rowid, new.fact_text);
      END;
      CREATE TRIGGER memory_facts_fts_ad AFTER DELETE ON memory_facts BEGIN
        INSERT INTO memory_facts_fts(memory_facts_fts, rowid, fact_text)
          VALUES('delete', old.rowid, old.fact_text);
      END;
      CREATE TRIGGER memory_facts_fts_au AFTER UPDATE ON memory_facts BEGIN
        INSERT INTO memory_facts_fts(memory_facts_fts, rowid, fact_text)
          VALUES('delete', old.rowid, old.fact_text);
        INSERT INTO memory_facts_fts(rowid, fact_text) VALUES (new.rowid, new.fact_text);
      END;
    `,
  },
  {
    // Content-addressed image blob store (store/payload-blobs.ts). The base64
    // images Claude Code re-sends every turn were the entire 14 GB of the prod DB;
    // they now live ONCE here keyed by sha256 of the decoded bytes, and the
    // request_payloads columns hold only sentinels (+ gzipped remaining text). The
    // created_at index drives the same-cutoff retention prune as the payloads.
    version: 29,
    sql: `
      CREATE TABLE IF NOT EXISTS payload_blobs (
        sha256 TEXT PRIMARY KEY,
        bytes BLOB NOT NULL,
        mime TEXT,
        size INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_payload_blobs_created_at ON payload_blobs (created_at);
    `,
  },
  {
    // Admin /requests list filters (docs/06): lane + decided_by were filtered via
    // json_extract(decision_json, …) — a full scan + per-row JSON parse. Promote
    // them to VIRTUAL generated columns + indexes so the filter is an index seek.
    // VIRTUAL (not STORED) adds NO per-row storage write-amplification — only the
    // index is materialized; the column is computed on read/index-build. `model`
    // stays json_extract on purpose: it's a LIKE-contains match, which no B-tree
    // index can serve anyway.
    version: 30,
    sql: `
      ALTER TABLE telemetry ADD COLUMN lane TEXT
        GENERATED ALWAYS AS (json_extract(decision_json, '$.lane.selected_lane')) VIRTUAL;
      ALTER TABLE telemetry ADD COLUMN decided_by TEXT
        GENERATED ALWAYS AS (json_extract(decision_json, '$.classifier.decided_by')) VIRTUAL;

      CREATE INDEX IF NOT EXISTS idx_telemetry_lane ON telemetry (lane);
      CREATE INDEX IF NOT EXISTS idx_telemetry_decided_by ON telemetry (decided_by);
    `,
  },
  {
    // Per-key Fast-mode passthrough cap (docs/06): additive boolean default false.
    // This controls only CLIENT-requested Fast fields; account-level Fast mode lives
    // in OAuth account settings and still forces Fast regardless of the key cap.
    version: 31,
    sql: `
      ALTER TABLE api_keys ADD COLUMN allow_fast_mode INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Admin dashboard aggregate hot path: /admin/api/stats was averaging
    // json_extract(decision_json, '$.latency_total_ms') across the whole telemetry
    // window. On production SQLite that forced table reads + JSON parsing for
    // every dashboard load and blocked Node's synchronous better-sqlite3 thread.
    // Denormalize the total latency and add covering indexes for the global and
    // per-key aggregate windows so SUM/COUNT/GROUP BY can scan narrow index pages.
    version: 32,
    sql: `
      ALTER TABLE telemetry ADD COLUMN latency_total_ms INTEGER;

      UPDATE telemetry
      SET latency_total_ms = CAST(json_extract(decision_json, '$.latency_total_ms') AS INTEGER)
      WHERE latency_total_ms IS NULL
        AND json_extract(decision_json, '$.latency_total_ms') IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_telemetry_admin_window_cover
        ON telemetry (
          created_at,
          final_status,
          cost_usd,
          prompt_tokens,
          completion_tokens,
          cached_tokens,
          cache_creation_tokens,
          latency_total_ms,
          generation_ms,
          served_model,
          api_key_id
        );

      CREATE INDEX IF NOT EXISTS idx_telemetry_admin_key_window_cover
        ON telemetry (
          api_key_id,
          created_at,
          final_status,
          cost_usd,
          prompt_tokens,
          completion_tokens,
          cached_tokens,
          cache_creation_tokens,
          latency_total_ms,
          generation_ms,
          served_model
        );
    `,
  },
  {
    // Recoverable API keys (admin-only reveal + in-place rotation). Existing rows
    // remain hash-only and unrecoverable; new/rotated rows may store AES-GCM
    // ciphertext here. This is encrypted material, never raw plaintext.
    version: 33,
    run: (db) => {
      const cols = db.prepare("PRAGMA table_info(api_keys)").all() as Array<{ name: string }>;
      if (cols.length === 0) {
        db.exec(`
          CREATE TABLE api_keys (
            key_id TEXT PRIMARY KEY,
            hash TEXT NOT NULL UNIQUE,
            prefix TEXT NOT NULL,
            secret_enc TEXT,
            account_id TEXT NOT NULL,
            role TEXT NOT NULL,
            name TEXT,
            allowed_lanes TEXT,
            allow_custom_model INTEGER NOT NULL DEFAULT 0,
            allow_fast_mode INTEGER NOT NULL DEFAULT 0,
            disabled INTEGER NOT NULL DEFAULT 0,
            rate_limit_rpm INTEGER,
            rate_limit_tpm INTEGER,
            budget_requests INTEGER,
            budget_tokens INTEGER,
            budget_spend_usd REAL,
            budget_window_seconds INTEGER,
            over_budget_behavior TEXT NOT NULL DEFAULT 'degrade',
            degrade_lane TEXT,
            concurrency_limit INTEGER,
            memory_mode TEXT NOT NULL DEFAULT 'off',
            memory_project_id TEXT,
            memory_thread_source TEXT NOT NULL DEFAULT 'header',
            created_at INTEGER NOT NULL
          );
        `);
        return;
      }
      if (!cols.some((c) => c.name === "secret_enc")) {
        db.exec("ALTER TABLE api_keys ADD COLUMN secret_enc TEXT;");
      }
    },
  },
  {
    // Memory idle-flush catch-up indexes. The sweep now uses observer-order range
    // semantics and fair interleaving; keep the hot per-thread message scans and
    // owner/project thread scan off the table path on large self-hosted SQLite DBs.
    version: 34,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "memory_threads", ["owner_id", "project_id", "resource_id", "id"])
      ) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_memory_threads_owner_project_resource
            ON memory_threads (owner_id, project_id, resource_id, id);
        `);
      }
      if (
        sqliteTableHasColumns(db, "memory_messages", [
          "thread_id",
          "message_index",
          "created_at",
          "id",
        ])
      ) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_memory_messages_thread_order
            ON memory_messages (thread_id, message_index, created_at, id);
        `);
      }
    },
  },
  {
    // Admin memory stats queue indexes. /admin/api/memory/stats reads queue depth,
    // oldest/newest timestamps, stale running jobs, and jobs-by-type on every Memory
    // page refresh. Production keeps tens of thousands of completed jobs between
    // cleanup sweeps, so those reads must use narrow status/type indexes instead of
    // repeatedly scanning the whole memory_jobs history.
    version: 35,
    run: (db) => {
      if (sqliteTableHasColumns(db, "memory_jobs", ["status", "updated_at", "created_at"])) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_memory_jobs_status_updated_at
            ON memory_jobs (status, updated_at, created_at);
        `);
      }
      if (sqliteTableHasColumns(db, "memory_jobs", ["type", "status"])) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_memory_jobs_type_status
            ON memory_jobs (type, status);
        `);
      }
    },
  },
  {
    // Codex reset-credit count for quota-aware account selection. Nullable and
    // observability-only; header refreshes can leave it unchanged when no count is
    // present, while Codex usage PULLs refresh it.
    version: 36,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "oauth_quota", ["provider_id"]) &&
        !sqliteTableHasColumns(db, "oauth_quota", ["reset_credits"])
      ) {
        db.exec("ALTER TABLE oauth_quota ADD COLUMN reset_credits INTEGER;");
      }
    },
  },
  {
    // Admin /requests keyword search: model= used to parse decision_json for every
    // candidate row (requested_model OR final.model_alias OR lane), which made
    // day+key searches slow on large SQLite files. Promote that concatenated
    // search surface to a VIRTUAL generated column and cover the admin date/key
    // windows with small indexes. The search remains substring + case-insensitive
    // for ASCII model/lane ids by storing lowercase text and lowercasing the query.
    version: 37,
    sql: `
      ALTER TABLE telemetry ADD COLUMN model_search TEXT
        GENERATED ALWAYS AS (
          lower(
            coalesce(json_extract(decision_json, '$.requested_model'), '') ||
            char(31) ||
            coalesce(json_extract(decision_json, '$.final.model_alias'), '') ||
            char(31) ||
            coalesce(json_extract(decision_json, '$.lane.selected_lane'), '')
          )
        ) VIRTUAL;

      CREATE INDEX IF NOT EXISTS idx_telemetry_admin_model_window
        ON telemetry (created_at, model_search);

      CREATE INDEX IF NOT EXISTS idx_telemetry_admin_key_model_window
        ON telemetry (api_key_id, created_at, model_search);
    `,
  },
  {
    // Per-key model blacklist. Nullable JSON text array of model patterns,
    // applied to direct requests and all lane/fallback chains.
    version: 38,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["blocked_models"])
      ) {
        db.exec("ALTER TABLE api_keys ADD COLUMN blocked_models TEXT;");
      }
    },
  },
  {
    // Admin memory-stats hot path. Counting/MAXing memory_messages (1M+ rows in
    // production) synchronously blocked the Node event loop for seconds. Promote
    // those four aggregate inputs to memory_threads, which is both much smaller
    // and already carries the exact account/project/resource/thread scope.
    //
    // Backfill each child table with ONE ordered covering-index scan and update
    // only threads that actually have children. SQLite ADD COLUMN with a constant
    // default is metadata-only, so empty threads cost no rewrite. The migration is
    // one-time and atomic; steady-state inserts/prunes maintain the fields.
    version: 39,
    run: (db) => {
      if (!sqliteTableHasColumns(db, "memory_threads", ["id"])) return;
      const columns = new Set(
        (db.prepare("PRAGMA table_info(memory_threads)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      if (!columns.has("message_count")) {
        db.exec("ALTER TABLE memory_threads ADD COLUMN message_count INTEGER NOT NULL DEFAULT 0");
      }
      if (!columns.has("last_message_at")) {
        db.exec("ALTER TABLE memory_threads ADD COLUMN last_message_at INTEGER");
      }
      if (!columns.has("observation_count")) {
        db.exec(
          "ALTER TABLE memory_threads ADD COLUMN observation_count INTEGER NOT NULL DEFAULT 0",
        );
      }
      if (!columns.has("last_observation_at")) {
        db.exec("ALTER TABLE memory_threads ADD COLUMN last_observation_at INTEGER");
      }
      if (sqliteTableHasColumns(db, "memory_messages", ["thread_id", "created_at"])) {
        db.exec(`
          WITH activity AS (
            SELECT thread_id, COUNT(*) AS n, MAX(created_at) AS last_at
              FROM memory_messages
             GROUP BY thread_id
          )
          UPDATE memory_threads AS t
             SET message_count = activity.n,
                 last_message_at = activity.last_at
            FROM activity
           WHERE t.id = activity.thread_id;
        `);
      }
      if (sqliteTableHasColumns(db, "memory_observations", ["thread_id", "observed_at"])) {
        db.exec(`
          WITH activity AS (
            SELECT thread_id, COUNT(*) AS n, MAX(observed_at) AS last_at
              FROM memory_observations
             GROUP BY thread_id
          )
          UPDATE memory_threads AS t
             SET observation_count = activity.n,
                 last_observation_at = activity.last_at
            FROM activity
           WHERE t.id = activity.thread_id;
        `);
      }
    },
  },
  {
    // Memory thread scope v2. The former physical id contained only
    // account+client-thread, so two key-isolated effective projects in one
    // account could attach messages/observations to the same parent. Every row
    // present before this ledger entry is historical, including ids that happen
    // to start with `v2:`. Move parents and their FK children into a dedicated
    // NULL-project quarantine in one transaction. Long-tier rows are even more
    // ambiguous: Observer/Reflector could derive project-only content from a
    // mixed parent, so ALL derived rows for an affected owner are de-scoped,
    // quarantined, and archived rather than trusted via sticky metadata.
    version: 40,
    run: (db) => {
      if (
        !sqliteTableHasColumns(db, "memory_threads", [
          "id",
          "project_id",
          "resource_id",
          "owner_id",
        ])
      ) {
        return;
      }
      const invalidOwner = db
        .prepare(
          "SELECT 1 AS invalid FROM memory_threads WHERE owner_id IS NULL OR owner_id = '' LIMIT 1",
        )
        .get() as { invalid: number } | undefined;
      if (invalidOwner !== undefined) {
        throw new Error("cannot quarantine legacy Memory threads: owner_id is missing");
      }

      const quarantinedAt = Date.now();
      db.exec("PRAGMA defer_foreign_keys = ON");
      db.exec("DROP TABLE IF EXISTS temp.helm_memory_thread_scope_v2");
      db.exec(`
        CREATE TEMP TABLE helm_memory_thread_scope_v2 (
          old_id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          new_id TEXT NOT NULL UNIQUE
        );
        INSERT INTO helm_memory_thread_scope_v2 (old_id, owner_id, new_id)
        SELECT id,
               owner_id,
               'v2:q:p:' || lower(hex(CAST(owner_id AS BLOB))) || ':' ||
                 lower(hex(CAST(id AS BLOB)))
          FROM memory_threads;
      `);
      const targetCollision = db
        .prepare(`
          SELECT 1 AS collision
            FROM helm_memory_thread_scope_v2 AS m
            JOIN memory_threads AS existing ON existing.id = m.new_id
           LIMIT 1
        `)
        .get() as { collision: number } | undefined;
      if (targetCollision !== undefined) {
        throw new Error("legacy Memory quarantine target already exists; migration rolled back");
      }
      db.exec(`
        UPDATE memory_threads
           SET id = (SELECT new_id
                       FROM helm_memory_thread_scope_v2 m
                      WHERE m.old_id = memory_threads.id),
               project_id = NULL,
               resource_id = NULL
         WHERE id IN (SELECT old_id FROM helm_memory_thread_scope_v2);
      `);
      for (const table of ["memory_messages", "memory_observations"] as const) {
        if (!sqliteTableHasColumns(db, table, ["thread_id"])) continue;
        db.exec(`
          UPDATE ${table}
             SET thread_id = (SELECT new_id
                                FROM helm_memory_thread_scope_v2 m
                               WHERE m.old_id = ${table}.thread_id)
           WHERE thread_id IN (SELECT old_id FROM helm_memory_thread_scope_v2);
          `);
      }

      if (
        sqliteTableHasColumns(db, "memory_reflections", [
          "owner_id",
          "project_id",
          "resource_id",
          "thread_id",
          "status",
        ])
      ) {
        db.exec(`
          UPDATE memory_reflections AS child
             SET project_id = NULL,
                 resource_id = NULL,
                 thread_id = 'v2:q:r:' || lower(hex(CAST(child.owner_id AS BLOB))) || ':' ||
                   lower(hex(CAST(COALESCE(child.thread_id, '') AS BLOB))),
                 status = 'archived'
           WHERE owner_id IN (SELECT owner_id FROM helm_memory_thread_scope_v2);
        `);
      }
      if (
        sqliteTableHasColumns(db, "memory_facts", [
          "owner_id",
          "project_id",
          "resource_id",
          "thread_id",
          "status",
          "invalid_at",
          "expired_at",
          "updated_at",
        ])
      ) {
        db.exec(`
          UPDATE memory_facts AS child
             SET project_id = NULL,
                 resource_id = NULL,
                 thread_id = 'v2:q:r:' || lower(hex(CAST(child.owner_id AS BLOB))) || ':' ||
                   lower(hex(CAST(COALESCE(child.thread_id, '') AS BLOB))),
                 invalid_at = COALESCE(invalid_at, ${quarantinedAt}),
                 expired_at = COALESCE(expired_at, ${quarantinedAt}),
                 updated_at = ${quarantinedAt},
                 status = 'archived'
           WHERE owner_id IN (SELECT owner_id FROM helm_memory_thread_scope_v2);
        `);
      }

      if (
        sqliteTableHasColumns(db, "memory_jobs", [
          "id",
          "scope_id",
          "status",
          "error",
          "updated_at",
        ])
      ) {
        type MappingRow = { old_id: string; owner_id: string; new_id: string };
        type JobRow = {
          id: string;
          scope_id: string;
          status: string;
          error: string | null;
        };
        const mappingRows = db
          .prepare("SELECT old_id, owner_id, new_id FROM helm_memory_thread_scope_v2")
          .all() as MappingRow[];
        const key = (ownerId: string, threadId: string): string =>
          JSON.stringify([ownerId, threadId]);
        const oldToNew = new Map(
          mappingRows.map((row) => [key(row.owner_id, row.old_id), row.new_id]),
        );
        const existingTargets = new Set(mappingRows.map((row) => key(row.owner_id, row.new_id)));
        const affectedOwners = new Set(mappingRows.map((row) => row.owner_id));
        const update = db.prepare(
          "UPDATE memory_jobs SET scope_id = ?, status = ?, error = ?, updated_at = ? WHERE id = ?",
        );
        const jobs = db
          .prepare("SELECT id, scope_id, status, error FROM memory_jobs")
          .all() as JobRow[];
        for (const job of jobs) {
          let scope: ReturnType<typeof decodeScopeId>;
          try {
            scope = decodeScopeId(job.scope_id);
          } catch {
            const isOpen = job.status === "pending" || job.status === "running";
            update.run(
              encodeScopeId({
                accountId: MALFORMED_JOB_QUARANTINE_ACCOUNT_ID,
                threadId: quarantinedMalformedJobThreadId(job.id),
              }),
              isOpen ? "failed" : job.status,
              isOpen
                ? "malformed legacy memory job scope quarantined during v40 migration"
                : job.error,
              quarantinedAt,
              job.id,
            );
            continue;
          }
          if (!affectedOwners.has(scope.accountId)) continue;
          const currentThreadId = scope.threadId ?? "";
          const nextThreadId =
            oldToNew.get(key(scope.accountId, currentThreadId)) ??
            (existingTargets.has(key(scope.accountId, currentThreadId))
              ? currentThreadId
              : quarantinedRawThreadId(scope.accountId, currentThreadId));
          const isOpen = job.status === "pending" || job.status === "running";
          update.run(
            encodeScopeId({ accountId: scope.accountId, threadId: nextThreadId }),
            isOpen ? "failed" : job.status,
            isOpen ? "legacy thread scope quarantined during v40 migration" : job.error,
            quarantinedAt,
            job.id,
          );
        }
      }
      db.exec("DROP TABLE helm_memory_thread_scope_v2");
    },
  },
  {
    // Incremental session transcript. It is intentionally independent from
    // request_payloads: sessions keep working when capture_payloads is disabled.
    version: 41,
    run(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          session_ref TEXT PRIMARY KEY,
          account_id TEXT NOT NULL,
          api_key_id TEXT NOT NULL,
          source TEXT NOT NULL,
          external_session_id TEXT NOT NULL,
          head_request_id TEXT,
          revision_count INTEGER NOT NULL DEFAULT 0,
          stored_bytes INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          UNIQUE (account_id, api_key_id, source, external_session_id)
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_last_seen_at ON sessions (last_seen_at);

        CREATE TABLE IF NOT EXISTS session_revisions (
          request_id TEXT PRIMARY KEY,
          session_ref TEXT NOT NULL REFERENCES sessions(session_ref) ON DELETE CASCADE,
          sequence INTEGER NOT NULL,
          parent_request_id TEXT,
          retain_count INTEGER NOT NULL CHECK (retain_count >= 0 AND retain_count = CAST(retain_count AS INTEGER)),
          request_delta_json TEXT NOT NULL,
          request_envelope_json TEXT NOT NULL,
          response_id TEXT,
          response_json TEXT,
          fidelity TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_session_revisions_session_created
          ON session_revisions (session_ref, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_session_revisions_sequence
          ON session_revisions (session_ref, sequence);
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_session_revisions_response
          ON session_revisions (session_ref, response_id);
      `);
      // Scoped legacy-migration fixtures may intentionally omit telemetry. Real
      // prior Helm databases always have it; index it when present without making
      // the independent session tables depend on that fixture detail.
      if (sqliteTableHasColumns(db, "telemetry", ["decision_json", "created_at"])) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_telemetry_session_window
            ON telemetry (json_extract(decision_json, '$.session.ref'), created_at DESC)
        `);
      }
    },
  },
  {
    // New rows record logical bytes before gzip. NULL marks legacy TEXT so reads can
    // use SQLite length() without a deployment-time scan of a potentially huge table.
    version: 42,
    sql: `
      ALTER TABLE session_revisions
        ADD COLUMN body_bytes INTEGER;
    `,
  },
  {
    version: 43,
    sql: `
      CREATE TABLE IF NOT EXISTS responses_registry (
        response_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        provider_alias TEXT,
        provider_name TEXT,
        provider_model TEXT,
        provider_protocol TEXT,
        provider_account TEXT,
        selected_lane TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_responses_registry_expires_at
        ON responses_registry (expires_at);
      CREATE INDEX IF NOT EXISTS idx_responses_registry_created_id
        ON responses_registry (created_at, response_id);
    `,
  },
  {
    // Per-key request-content retention override. NULL inherits the system mode.
    version: 44,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["request_content_mode"])
      ) {
        db.exec("ALTER TABLE api_keys ADD COLUMN request_content_mode TEXT;");
      }
    },
  },
  {
    // New Session bodies are staged as bounded chunks. Existing rows remain in
    // their legacy columns and are decoded lazily; no startup scan or backfill.
    version: 45,
    run: (db) => {
      if (!sqliteTableHasColumns(db, "session_revisions", ["request_id"])) return;
      db.exec(`
      CREATE TABLE IF NOT EXISTS session_head_event_hashes (
        session_ref TEXT PRIMARY KEY REFERENCES sessions(session_ref) ON DELETE CASCADE,
        request_id TEXT NOT NULL,
        event_key TEXT NOT NULL CHECK (event_key IN ('messages', 'contents', 'input')),
        event_count INTEGER NOT NULL CHECK (event_count >= 0),
        event_hash TEXT NOT NULL
      );
      ALTER TABLE session_revisions ADD COLUMN request_body_generation TEXT;
      ALTER TABLE session_revisions ADD COLUMN response_body_generation TEXT;
      CREATE TABLE IF NOT EXISTS session_revision_body_chunks (
        request_id TEXT NOT NULL,
        generation TEXT NOT NULL,
        part TEXT NOT NULL CHECK (part IN ('request_delta', 'request_envelope', 'response')),
        chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
        codec TEXT NOT NULL CHECK (codec IN ('gzip', 'raw')),
        raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0 AND raw_bytes <= 262144),
        bytes BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (request_id, generation, part, chunk_index)
      );
      CREATE INDEX IF NOT EXISTS idx_session_revision_body_chunks_created
        ON session_revision_body_chunks (created_at);
      `);
    },
  },
  {
    // Real reset-period boundaries — the append-only history oauth_quota (latest-wins
    // snapshot) lacks. Populated going forward when a quota refresh sees resetsAtMs
    // advance; the usage-period read then slices history on true boundaries. No
    // backfill — history stays approximate until real boundaries accrue.
    version: 46,
    run: (db) => {
      db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_reset_period (
        provider_id TEXT NOT NULL,
        account TEXT NOT NULL,
        window_key TEXT NOT NULL,
        period_start_ms INTEGER NOT NULL,
        period_end_ms INTEGER NOT NULL,
        detected_at_ms INTEGER NOT NULL,
        PRIMARY KEY (provider_id, account, window_key, period_start_ms)
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_reset_period_lookup
        ON oauth_reset_period (provider_id, account, window_key, period_end_ms);
      `);
    },
  },
  {
    // Per-key reasoning-effort ceiling (cost control). NULL = no cap.
    version: 47,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["max_reasoning_effort"])
      ) {
        db.exec("ALTER TABLE api_keys ADD COLUMN max_reasoning_effort TEXT;");
      }
    },
  },
  {
    // Persist Codex live quota metadata (planType/credits/individualLimit/…) as a
    // JSON blob so the providers page renders the full card after a restart instead
    // of losing everything but windows until the next refresh.
    version: 48,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "oauth_quota", ["provider_id"]) &&
        !sqliteTableHasColumns(db, "oauth_quota", ["metadata"])
      ) {
        db.exec("ALTER TABLE oauth_quota ADD COLUMN metadata TEXT;");
      }
    },
  },
  {
    // Bounded Memory Observer v2. created_at+id is the server-assigned stable
    // order; request-local message_index remains ingest dedup metadata only.
    // Legacy raw history keeps a null frontier so the bounded worker can drain it
    // safely; silently checkpointing it would make uncovered turns cleanup-eligible.
    // The same pass repairs counters after an out-of-band purge bypassed Store invariants.
    version: 49,
    run: (db) => {
      if (!sqliteTableHasColumns(db, "memory_threads", ["id"])) return;
      const columns = new Set(
        (db.prepare("PRAGMA table_info(memory_threads)").all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      );
      if (!columns.has("observer_frontier_at")) {
        db.exec("ALTER TABLE memory_threads ADD COLUMN observer_frontier_at INTEGER");
      }
      if (!columns.has("observer_frontier_id")) {
        db.exec("ALTER TABLE memory_threads ADD COLUMN observer_frontier_id TEXT");
      }
      if (!sqliteTableHasColumns(db, "memory_messages", ["thread_id", "created_at", "id"])) {
        return;
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_memory_messages_thread_created_id
          ON memory_messages (thread_id, created_at, id);
        CREATE INDEX IF NOT EXISTS idx_memory_messages_created_id
          ON memory_messages (created_at, id);
        UPDATE memory_threads AS t
           SET message_count = (SELECT COUNT(*) FROM memory_messages m WHERE m.thread_id = t.id),
               last_message_at = (SELECT MAX(created_at) FROM memory_messages m WHERE m.thread_id = t.id);
      `);
      if (sqliteTableHasColumns(db, "memory_observations", ["thread_id", "observed_at"])) {
        db.exec(`
          UPDATE memory_threads AS t
             SET observation_count = (
                   SELECT COUNT(*) FROM memory_observations o WHERE o.thread_id = t.id
                 ),
                 last_observation_at = (
                   SELECT MAX(observed_at) FROM memory_observations o WHERE o.thread_id = t.id
                 );
        `);
      }
    },
  },
  {
    // Fence reclaimed memory jobs. Existing rows start at generation 0; the next
    // claim atomically increments to 1 before any worker can publish.
    version: 50,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "memory_jobs", ["id"]) &&
        !sqliteTableHasColumns(db, "memory_jobs", ["lease_generation"])
      ) {
        db.exec("ALTER TABLE memory_jobs ADD COLUMN lease_generation INTEGER NOT NULL DEFAULT 0");
      }
    },
  },
  {
    // Public reset announcements can fill historical gaps, but remain estimates.
    version: 51,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "oauth_reset_period", ["provider_id"]) &&
        !sqliteTableHasColumns(db, "oauth_reset_period", ["approximate"])
      ) {
        db.exec("ALTER TABLE oauth_reset_period ADD COLUMN approximate INTEGER NOT NULL DEFAULT 0");
      }
    },
  },
  {
    // Capture the upstream percentage when a reset boundary is observed. Legacy
    // rows stay NULL and are intentionally not backfilled.
    version: 52,
    run: (db) => {
      if (
        sqliteTableHasColumns(db, "oauth_reset_period", ["provider_id"]) &&
        !sqliteTableHasColumns(db, "oauth_reset_period", ["used_percent"])
      ) {
        db.exec("ALTER TABLE oauth_reset_period ADD COLUMN used_percent REAL");
      }
    },
  },
  {
    version: 53,
    run(db) {
      if (!sqliteTableHasColumns(db, "request_payloads", ["request_id"])) return;
      db.exec(`ALTER TABLE request_payloads ADD COLUMN response_body_generation TEXT;
CREATE TABLE request_payload_response_chunks (
  request_id TEXT NOT NULL REFERENCES request_payloads(request_id) ON DELETE CASCADE,
  generation TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  codec TEXT NOT NULL,
  raw_bytes INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (request_id, generation, chunk_index)
);`);
    },
  },
  {
    version: 54,
    run(db) {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["client_policy"])
      ) {
        db.exec("ALTER TABLE api_keys ADD COLUMN client_policy TEXT;");
      }
    },
  },
  {
    version: 55,
    sql: "ALTER TABLE responses_registry ADD COLUMN tool_translation TEXT;",
  },
  {
    version: 56,
    run(db) {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["suspended"])
      ) {
        db.exec("ALTER TABLE api_keys ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;");
      }
    },
  },
  {
    version: 57,
    run(db) {
      if (
        sqliteTableHasColumns(db, "api_keys", ["key_id"]) &&
        !sqliteTableHasColumns(db, "api_keys", ["budget_weekly_anchor"])
      )
        db.exec("ALTER TABLE api_keys ADD COLUMN budget_weekly_anchor TEXT;");
      db.exec(`CREATE TABLE IF NOT EXISTS weekly_budget_usage (
        key_id TEXT NOT NULL,
        dim TEXT NOT NULL,
        period_start_ms INTEGER NOT NULL,
        used REAL NOT NULL,
        PRIMARY KEY (key_id, dim, period_start_ms)
      );`);
    },
  },
  {
    version: 58,
    run(db) {
      db.exec(
        "CREATE TABLE IF NOT EXISTS media_spend_records (id TEXT PRIMARY KEY, key_id TEXT NOT NULL, record_json TEXT NOT NULL);",
      );
    },
  },
  {
    version: 59,
    run(db) {
      db.exec(`CREATE TABLE request_payload_blob_refs (
  request_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (request_id, sha256)
);`);
    },
  },
  {
    version: 60,
    run(db) {
      if (sqliteTableHasColumns(db, "telemetry", ["api_key_id", "decision_json", "created_at"])) {
        db.exec(`ALTER TABLE telemetry ADD COLUMN trace_id TEXT
          GENERATED ALWAYS AS (json_extract(decision_json, '$.trace_id')) VIRTUAL;
          CREATE INDEX idx_telemetry_key_trace ON telemetry (api_key_id, trace_id, created_at);`);
      }
      if (sqliteTableHasColumns(db, "sessions", ["api_key_id", "external_session_id"]))
        db.exec(
          "CREATE INDEX idx_sessions_key_label ON sessions (api_key_id, external_session_id)",
        );
    },
  },
  {
    version: 61,
    run(db) {
      if (!sqliteTableHasColumns(db, "config_kv", ["key", "value"])) return;
      db.exec(`ALTER TABLE config_kv ADD COLUMN expires_at INTEGER;
        CREATE INDEX idx_config_expiry ON config_kv (expires_at) WHERE expires_at IS NOT NULL;`);
      // Legacy rows receive a full seven-day grace period on upgrade.
      db.prepare(
        "UPDATE config_kv SET expires_at = ? WHERE key GLOB 'portal.replay.receipt.*' OR key GLOB 'portal.replay.rate.*'",
      ).run(Date.now() + 7 * 86400_000);
    },
  },
  {
    version: 62,
    run(db) {
      if (sqliteTableHasColumns(db, "telemetry", ["decision_json"]))
        db.exec("ALTER TABLE telemetry ADD COLUMN client_kind TEXT");
    },
  },
  {
    version: 63,
    run(db) {
      if (!sqliteTableHasColumns(db, "memory_facts", ["content_hash", "subject_key"])) return;
      db.exec(`ALTER TABLE memory_facts ADD COLUMN event_key TEXT;
 ALTER TABLE memory_facts ADD COLUMN evidence TEXT;
 ALTER TABLE memory_facts ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE memory_facts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE memory_facts ADD COLUMN cardinality TEXT NOT NULL DEFAULT 'one';
 ALTER TABLE memory_facts ADD COLUMN disabled_by TEXT;
 ALTER TABLE memory_facts ADD COLUMN pending_review INTEGER NOT NULL DEFAULT 0;
 CREATE UNIQUE INDEX idx_memory_facts_event ON memory_facts(owner_id,event_key);
 CREATE INDEX idx_memory_facts_content ON memory_facts(owner_id,content_hash);
 DROP INDEX IF EXISTS idx_memory_facts_hash;
 CREATE UNIQUE INDEX idx_memory_facts_hash ON memory_facts(owner_id,content_hash) WHERE event_key IS NULL;
 CREATE TABLE memory_fact_blocks(owner_id TEXT NOT NULL, scope_key TEXT NOT NULL, blocked_by TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(owner_id,scope_key,blocked_by,digest));
 CREATE INDEX idx_memory_fact_blocks_lookup ON memory_fact_blocks(owner_id,scope_key,digest);`);
    },
  },
];

function sqliteTableHasColumns(
  db: Database.Database,
  table: string,
  requiredColumns: readonly string[],
): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (cols.length === 0) return false;
  const names = new Set(cols.map((c) => c.name));
  return requiredColumns.every((name) => names.has(name));
}

function applyMigrations(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
  );
  const applied = new Set(
    db
      .prepare("SELECT version FROM _migrations")
      .all()
      .map((r) => (r as { version: number }).version),
  );
  const record = db.prepare("INSERT INTO _migrations (version, applied_at) VALUES (?, ?)");
  const runAll = db.transaction((pending: readonly Migration[]) => {
    for (const m of pending) {
      if (m.run) m.run(db);
      else db.exec(m.sql);
      record.run(m.version, Date.now());
    }
  });
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version));
  if (pending.length > 0) runAll(pending);
}

// Performance/durability pragmas applied to EVERY connection we open.
//
// better-sqlite3 is synchronous: each commit blocks Node's single event-loop
// thread, so write cost is felt by ALL in-flight requests, not just the writer.
// The default synchronous=FULL fsync()s on every commit — under concurrent
// streaming that serialises requests behind disk syncs and is the dominant source
// of "feels slow with 2 concurrent" latency. The pragmas below remove that cost:
//
//   - journal_mode=WAL   readers never block the single writer.
//   - synchronous=NORMAL drops the per-commit fsync; durability syncs move to
//                        checkpoint time. Safe under WAL — a crash/power-loss can
//                        lose the last few commits but NEVER corrupts the file. For
//                        a routing gateway's telemetry/usage bookkeeping that is an
//                        acceptable trade for the throughput.
//   - busy_timeout=5000  wait up to 5s for a lock instead of throwing SQLITE_BUSY
//                        instantly (defensive: migrations + the runtime handle can
//                        briefly contend the same file).
//   - temp_store=MEMORY  keep transient B-trees/sorts in RAM, off the disk path.
//   - cache_size         page cache scaled from the process memory constraint.
function applyPragmas(sqlite: Database.Database): void {
  const cacheKiB = Math.max(1, Math.floor(runtimeMemoryBudget().sqlitePageCacheBytes / 1024));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("temp_store = MEMORY");
  sqlite.pragma(`cache_size = -${cacheKiB}`);
}

// docs/14 — load the sqlite-vec extension on a connection so the vec0 virtual table
// (vector KNN) is available for hybrid recall's vector leg. FAIL-OPEN: if the
// extension can't load (no prebuilt binary for the platform, a sandbox blocking
// loadExtension), return false and the store runs FTS+score only — an optional
// accelerator must NEVER crash startup. sqliteVec.load() calls db.loadExtension(),
// which better-sqlite3 permits by default.
function loadVecExtension(sqlite: Database.Database): boolean {
  try {
    sqliteVec.load(sqlite);
    return true;
  } catch {
    return false;
  }
}

// Apply migrations to a fresh or existing sqlite file (or ":memory:"). Idempotent.
// Throws on failure so the caller can fail-closed at startup.
export function runMigrations(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    applyPragmas(db);
    applyMigrations(db);
  } finally {
    db.close();
  }
}

// Open a connection, run migrations, and return a Drizzle instance bound to the
// schema. The underlying better-sqlite3 handle is exposed for lifecycle control.
export function createSqliteDb(dbPath: string): SqliteDb {
  const sqlite = new Database(dbPath);
  applyPragmas(sqlite);
  // Load sqlite-vec BEFORE migrations (harmless if a later migration ever needs it);
  // the result is surfaced on the db so the store knows whether the vector leg exists.
  const vecLoaded = loadVecExtension(sqlite);
  applyMigrations(sqlite);
  const db = drizzle(sqlite, { schema });
  return Object.assign(db, { $sqlite: sqlite, $vecLoaded: vecLoaded });
}

// The gateway owns migrations and creates the WAL database before starting workers.
export function openMaintenanceDb(dbPath: string): SqliteDb {
  const sqlite = new Database(dbPath, { fileMustExist: true });
  try {
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("temp_store = FILE");
    sqlite.pragma(
      `cache_size = -${Math.max(1, Math.floor(runtimeMemoryBudget().sqliteMaintenanceCacheBytes / 1024))}`,
    );
    const vecLoaded = loadVecExtension(sqlite);
    return Object.assign(drizzle(sqlite, { schema }), { $sqlite: sqlite, $vecLoaded: vecLoaded });
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
