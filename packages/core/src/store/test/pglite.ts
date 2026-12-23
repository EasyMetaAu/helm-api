import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { drizzle } from "drizzle-orm/pglite";
import { onTestFinished } from "vitest";
import { type PgDb, runPgMigrations } from "../postgres/migrate.js";
import * as schema from "../postgres/schema.js";

// Vitest isolates each file in a fork. Share only the immutable archive within
// that worker, including when two tests request their first database together.
let snapshot: Promise<Blob> | undefined;

async function migratedSnapshot(): Promise<Blob> {
  const client = await PGlite.create({ extensions: { vector } });
  try {
    await runPgMigrations(drizzle(client, { schema }));
    return await client.dumpDataDir("none");
  } finally {
    await client.close();
  }
}

export async function clonePgliteDb(): Promise<PgDb> {
  snapshot ??= migratedSnapshot();
  const client = await PGlite.create({ extensions: { vector }, loadDataDir: await snapshot });
  // Some fixtures expose only the store. Release its WASM instance even if
  // the test failed before an explicit $close or never received the handle.
  onTestFinished(async () => {
    if (!client.closed) await client.close();
  });
  return Object.assign(drizzle(client, { schema }), { $close: () => client.close() });
}
