import { sql } from "drizzle-orm";
import { expect, it, onTestFinished } from "vitest";
import { clonePgliteDb } from "../test/pglite.js";
import { createPgliteDb, type PgDb } from "./migrate.js";

it("keeps writes private to each PGlite clone and out of later clones", async () => {
  const [left, right] = await Promise.all([clonePgliteDb(), clonePgliteDb()]);
  await left.execute(sql`CREATE TABLE clone_probe (value text)`);
  expect(await rows(right, "SELECT to_regclass('public.clone_probe') AS probe")).toEqual([
    { probe: null },
  ]);
  await left.execute(sql`INSERT INTO config_kv VALUES ('probe', 'left')`);
  const read = (db: PgDb) => rows(db, "SELECT value FROM config_kv WHERE key = 'probe'");
  expect(await read(right)).toEqual([]);
  await right.execute(sql`INSERT INTO config_kv VALUES ('probe', 'right')`);
  expect(await read(left)).toEqual([{ value: "left" }]);
  expect(await read(right)).toEqual([{ value: "right" }]);
  expect(await read(await clonePgliteDb())).toEqual([]);
});

async function rows(db: PgDb, query: string) {
  const result = await db.execute(sql.raw(query));
  return "rows" in result ? result.rows : result;
}

async function schema(db: PgDb) {
  return {
    columns: await rows(
      db,
      `SELECT table_name, column_name, ordinal_position, udt_name, is_nullable,
      column_default, is_identity, is_generated FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`,
    ),
    constraints: await rows(
      db,
      `SELECT conrelid::regclass::text AS relation, conname, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY relation, conname`,
    ),
    indexes: await rows(
      db,
      `SELECT tablename, indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' ORDER BY tablename, indexname`,
    ),
    extensions: await rows(db, "SELECT extname, extversion FROM pg_extension ORDER BY extname"),
  };
}

it("matches a fresh PostgreSQL migration including working pgvector operators", async () => {
  const fresh = await createPgliteDb();
  onTestFinished(() => fresh.$close());
  const clone = await clonePgliteDb();
  expect(await schema(clone)).toEqual(await schema(fresh));
  const versions = "SELECT version FROM _migrations ORDER BY version";
  expect(await rows(clone, versions)).toEqual(await rows(fresh, versions));
  const distance = await rows(clone, "SELECT '[1,0]'::vector <=> '[0,1]'::vector AS distance");
  expect(distance).toEqual([{ distance: 1 }]);
});
