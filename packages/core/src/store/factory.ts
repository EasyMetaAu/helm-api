import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { StoreConfig } from "@helm/shared";
import type { StoredCleanupReport } from "../cleanup/run-pass.js";
import { runtimeMemoryBudget } from "../runtime/memory-budget.js";
import type {
  BudgetStore,
  ConcurrencyLeaseStore,
  ConfigStore,
  KeyStore,
  MemoryStore,
  OAuthQuotaStore,
  OAuthResetPeriodStore,
  OAuthTokenStore,
  OAuthUsageStore,
  RateLimitStore,
  ResponsesRegistryStore,
  SignalStore,
  TelemetryStore,
} from "./ports.js";
import { PgBudgetStore } from "./postgres/budget.js";
import { PgConcurrencyLeaseStore } from "./postgres/concurrency-leases.js";
import { PgConfigStore } from "./postgres/config-store.js";
import { PgKeyStore } from "./postgres/keystore.js";
import { PgMemoryStore } from "./postgres/memory-store.js";
import { createPgDb } from "./postgres/migrate.js";
import { PgOAuthQuotaStore } from "./postgres/oauth-quota.js";
import { PgOAuthResetPeriodStore } from "./postgres/oauth-reset-period.js";
import { PgOAuthTokenStore } from "./postgres/oauth-tokens.js";
import { PgOAuthUsageStore } from "./postgres/oauth-usage.js";
import { PgRateLimitStore } from "./postgres/rate-limit.js";
import { PgResponsesRegistryStore } from "./postgres/responses-registry.js";
import { PgSignalStore } from "./postgres/signals.js";
import { PgTelemetryStore } from "./postgres/telemetry.js";
import { SqliteBudgetStore } from "./sqlite/budget.js";
import {
  type CleanupWorkerOptions,
  readSqliteStorage,
  recoverSqliteSessionPrune,
  runSqliteCleanupWorker,
  type SqliteCleanupInput,
} from "./sqlite/cleanup-worker.js";
import { SqliteConfigStore } from "./sqlite/config-store.js";
import { SqliteKeyStore } from "./sqlite/keystore.js";
import { SqliteMemoryStore } from "./sqlite/memory-store.js";
import { createSqliteDb } from "./sqlite/migrate.js";
import { SqliteOAuthQuotaStore } from "./sqlite/oauth-quota.js";
import { SqliteOAuthResetPeriodStore } from "./sqlite/oauth-reset-period.js";
import { SqliteOAuthTokenStore } from "./sqlite/oauth-tokens.js";
import { SqliteOAuthUsageStore } from "./sqlite/oauth-usage.js";
import { SqliteRateLimitStore } from "./sqlite/rate-limit.js";
import { SqliteResponsesRegistryStore } from "./sqlite/responses-registry.js";
import { SqliteSignalStore } from "./sqlite/signals.js";
import { diskSpace, type StorageStats } from "./sqlite/storage-pressure.js";
import { SqliteTelemetryStore } from "./sqlite/telemetry.js";
import { createTelemetryReader } from "./sqlite/telemetry-reader.js";
import { vacuumSqlite } from "./sqlite/vacuum.js";

export { vacuumSqlite } from "./sqlite/vacuum.js";

// The full set of Store-port implementations the gateway needs, plus a `close`
// lifecycle hook. The driver (sqlite vs supabase) is chosen ONCE here by config;
// every caller depends only on the port interfaces, never on a concrete adapter
// (CLAUDE.md "DB abstraction layer": core depends on interfaces, not a specific DB).
export interface StoreSet {
  readonly keys: KeyStore;
  readonly telemetry: TelemetryStore;
  readonly signals: SignalStore;
  readonly rateLimit: RateLimitStore;
  readonly budget: BudgetStore;
  readonly memory: MemoryStore;
  readonly config: ConfigStore;
  readonly responsesRegistry: ResponsesRegistryStore;
  // Null for SQLite: only PostgreSQL coordinates leases across replicas.
  readonly concurrencyLeases: ConcurrencyLeaseStore | null;
  readonly oauthTokens: OAuthTokenStore;
  // Per-account OAuth subscription observability (providers page). usage = today's
  // served traffic; quota = latest rate-limit window snapshot. Both fail-open.
  readonly oauthUsage: OAuthUsageStore;
  readonly oauthQuota: OAuthQuotaStore;
  readonly oauthResetPeriod: OAuthResetPeriodStore;
  // Reclaim on-disk space after a cleanup sweep. sqlite runs VACUUM (rewrites the
  // file under an EXCLUSIVE lock in the gateway's serialized off-hours maintenance
  // window); postgres is a no-op because it autovacuums.
  readonly runBackgroundCleanup?: (
    input: Omit<SqliteCleanupInput, "databasePath">,
    log: (line: string, meta?: Record<string, unknown>) => void,
    options?: CleanupWorkerOptions,
  ) => Promise<StoredCleanupReport>;
  readonly storageStatus?: (
    cutoff: number,
  ) => Promise<StorageStats & Awaited<ReturnType<typeof diskSpace>>>;
  readonly vacuum: () => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface CreateStoreOptions {
  // Selects the adapter set + per-driver location.
  store: StoreConfig;
  // sqlite: directory holding helm.db (default "./data").
  dataDir?: string;
  // supabase: the resolved Postgres connection string (from env via url_env).
  // Required when store.driver === 'supabase'.
  connectionString?: string;
  storageLog?: (event: string, fields: Record<string, unknown>) => void;
}

// Build the Store adapter set for the configured driver. Fail-CLOSED: an
// unrecognized driver throws (never silently falls back to a wrong store), and a
// supabase driver without a resolved connection string throws too (a missing
// credential must stop startup, not run on a partial config — principle 2). The
// Zod enum already rejects unknown driver strings at config load; this exhaustive
// switch is the defense-in-depth backstop for any value reaching the factory.
export async function createStore(opts: CreateStoreOptions): Promise<StoreSet> {
  const driver = opts.store.driver;
  const sessionLimitBytes = (opts.store.session_capture_max_mib ?? 1024) * 1024 ** 2;
  switch (driver) {
    case "sqlite": {
      const dataDir = opts.dataDir ?? "./data";
      await mkdir(dataDir, { recursive: true });
      const db = createSqliteDb(join(dataDir, "helm.db"));
      const databasePath = db.$sqlite.name;
      const reader = createTelemetryReader(databasePath);
      let pressure: "ok" | "warning" | "paused" = "ok";
      const sample = async () => {
        const space = await diskSpace(databasePath, pressure === "paused");
        if (space.pressure !== pressure) opts.storageLog?.("storage.pressure", space);
        pressure = space.pressure;
        return space;
      };
      const monitor = async () => {
        try {
          await sample();
        } catch {
          opts.storageLog?.("storage.sample_failed", {});
        }
      };
      await monitor();
      const timer = setInterval(monitor, 15000);
      timer.unref();
      let stats: Promise<StorageStats> | undefined;
      const storeAbort = new AbortController();
      const telemetry = new SqliteTelemetryStore(
        db,
        undefined,
        (sessionRef) =>
          recoverSqliteSessionPrune({ databasePath, sessionRef }, { signal: storeAbort.signal }),
        sessionLimitBytes,
        () => pressure === "paused",
        async (sessionRef) => {
          await recoverSqliteSessionPrune(
            { databasePath, sessionRef, sessionLimitBytes },
            { signal: storeAbort.signal },
          );
        },
      );
      telemetry.queryPage = reader.queryPage;
      telemetry.aggregate = reader.aggregate;
      return {
        runBackgroundCleanup: (input, log, options) => {
          const signal = options?.signal
            ? AbortSignal.any([storeAbort.signal, options.signal])
            : storeAbort.signal;
          return runSqliteCleanupWorker({ ...input, databasePath: db.$sqlite.name }, log, {
            ...options,
            signal,
          });
        },
        keys: new SqliteKeyStore(db),
        telemetry,
        storageStatus: async (cutoff) => {
          stats ??= readSqliteStorage(
            {
              databasePath,
              cutoff,
              sessionLimitBytes,
            },
            { signal: storeAbort.signal },
          );
          const pending = stats;
          try {
            return { ...(await pending), ...(await sample()) };
          } finally {
            if (stats === pending) stats = undefined;
          }
        },
        signals: new SqliteSignalStore(db),
        rateLimit: new SqliteRateLimitStore(db),
        budget: new SqliteBudgetStore(db),
        memory: new SqliteMemoryStore(db),
        config: new SqliteConfigStore(db),
        responsesRegistry: new SqliteResponsesRegistryStore(db),
        concurrencyLeases: null,
        oauthTokens: new SqliteOAuthTokenStore(db),
        oauthUsage: new SqliteOAuthUsageStore(db),
        oauthQuota: new SqliteOAuthQuotaStore(db),
        oauthResetPeriod: new SqliteOAuthResetPeriodStore(db),
        // VACUUM cannot run inside a transaction. The helper checkpoints WAL, sheds
        // SQLite cache memory, uses file-backed temp storage, then restores pragmas.
        vacuum: () =>
          vacuumSqlite(db.$sqlite, {
            maintenanceCacheBytes: runtimeMemoryBudget().sqliteMaintenanceCacheBytes,
          }),
        close: async () => {
          storeAbort.abort(new DOMException("store closing", "AbortError"));
          clearInterval(timer);
          await reader.close();
          db.$sqlite.close();
        },
      };
    }
    case "supabase": {
      const connectionString = opts.connectionString;
      if (!connectionString) {
        throw new Error(
          "store.driver=supabase requires a connection string (set runtime.store.url_env to the env var holding it)",
        );
      }
      const db = await createPgDb(connectionString);
      return {
        keys: new PgKeyStore(db),
        telemetry: new PgTelemetryStore(db, undefined, sessionLimitBytes),
        signals: new PgSignalStore(db),
        rateLimit: new PgRateLimitStore(db),
        budget: new PgBudgetStore(db),
        memory: new PgMemoryStore(db),
        config: new PgConfigStore(db),
        responsesRegistry: new PgResponsesRegistryStore(db),
        concurrencyLeases: new PgConcurrencyLeaseStore(db),
        oauthTokens: new PgOAuthTokenStore(db),
        oauthUsage: new PgOAuthUsageStore(db),
        oauthQuota: new PgOAuthQuotaStore(db),
        oauthResetPeriod: new PgOAuthResetPeriodStore(db),
        // Postgres autovacuums; an explicit VACUUM needs a non-pooled conn and is
        // unnecessary for managed supabase — no-op keeps the StoreSet contract uniform.
        vacuum: async () => {},
        close: () => db.$close(),
      };
    }
    default: {
      // Exhaustiveness guard: a new driver added to the schema enum without a
      // case here is a compile error; an unknown value at runtime fails closed.
      const exhaustive: never = driver;
      throw new Error(`unknown store driver: ${String(exhaustive)}`);
    }
  }
}
