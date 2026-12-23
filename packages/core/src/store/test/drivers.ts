import type {
  ConfigStore,
  KeyStore,
  MemoryStore,
  RateLimitStore,
  SignalStore,
  TelemetryStore,
} from "../ports.js";
import { PgConfigStore } from "../postgres/config-store.js";
import { PgKeyStore } from "../postgres/keystore.js";
import { PgMemoryStore } from "../postgres/memory-store.js";
import { PgRateLimitStore } from "../postgres/rate-limit.js";
import { PgSignalStore } from "../postgres/signals.js";
import { PgTelemetryStore } from "../postgres/telemetry.js";
import { SqliteConfigStore } from "../sqlite/config-store.js";
import { SqliteKeyStore } from "../sqlite/keystore.js";
import { SqliteMemoryStore } from "../sqlite/memory-store.js";
import { createSqliteDb } from "../sqlite/migrate.js";
import { SqliteRateLimitStore } from "../sqlite/rate-limit.js";
import { SqliteSignalStore } from "../sqlite/signals.js";
import { SqliteTelemetryStore } from "../sqlite/telemetry.js";
import { clonePgliteDb } from "./pglite.js";

// ONE contract, BOTH real drivers. The DoD ("sqlite and supabase share one contract test") is
// met here: the SAME assertions run against the sqlite adapter AND against the
// Postgres adapters on an in-process PGlite database. supabase == hosted
// Postgres, so the pglite pg-dialect coverage validates the supabase path WITHOUT
// a server. Stable genId/now injected so rows are deterministic across drivers.

export interface Adapters {
  keys: KeyStore;
  telemetry: TelemetryStore;
  signals: SignalStore;
  rateLimit: RateLimitStore;
  memory: MemoryStore;
  config: ConfigStore;
}

interface Driver {
  name: string;
  make: () => Promise<{ stores: Adapters; close: () => Promise<void> }>;
}

export const drivers: Driver[] = [
  {
    name: "sqlite",
    make: async () => {
      const db = createSqliteDb(":memory:");
      return {
        stores: {
          keys: new SqliteKeyStore(db),
          telemetry: new SqliteTelemetryStore(db),
          signals: new SqliteSignalStore(db),
          rateLimit: new SqliteRateLimitStore(db),
          memory: new SqliteMemoryStore(db),
          config: new SqliteConfigStore(db),
        },
        close: async () => {
          db.$sqlite.close();
        },
      };
    },
  },
  {
    name: "pglite-postgres",
    make: async () => {
      const db = await clonePgliteDb();
      return {
        stores: {
          keys: new PgKeyStore(db),
          telemetry: new PgTelemetryStore(db),
          signals: new PgSignalStore(db),
          rateLimit: new PgRateLimitStore(db),
          memory: new PgMemoryStore(db),
          config: new PgConfigStore(db),
        },
        close: () => db.$close(),
      };
    },
  },
];
