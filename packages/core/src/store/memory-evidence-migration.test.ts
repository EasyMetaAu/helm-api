import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { runPgMigrations } from "./postgres/migrate.js";
import { runMigrations } from "./sqlite/migrate.js";

const legacy = `CREATE TABLE _migrations(version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL);
 CREATE TABLE memory_facts(owner_id TEXT,subject_key TEXT,content_hash TEXT);
 CREATE UNIQUE INDEX idx_memory_facts_hash ON memory_facts(owner_id,content_hash);
 INSERT INTO memory_facts VALUES('a','旧决定','abc');
 CREATE TABLE memory_fact_blocks(block_upgrade INTEGER);`;
const preview = "SELECT subject_key,content_hash FROM memory_facts";
const check = "SELECT subject_key,event_key,evidence,revision,disabled_by FROM memory_facts";
const saved = [{ subject_key: "旧决定", content_hash: "abc" }];
const upgraded = [
  { subject_key: "旧决定", event_key: null, evidence: null, revision: 1, disabled_by: null },
];

it("SQLite v62 rolls back on a schema conflict, preserves legacy facts and restarts on v63", () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-evidence-"));
  const path = join(dir, "db");
  const db = new Database(path);
  try {
    db.exec(legacy);
    for (let i = 1; i <= 62; i++) db.prepare("INSERT INTO _migrations VALUES(?,0)").run(i);
    expect(db.prepare(preview).all()).toEqual(saved);
    expect(() => runMigrations(path)).toThrow(/memory_fact_blocks/);
    expect(db.prepare(preview).all()).toEqual(saved);
    expect(() => db.prepare(check)).toThrow(/event_key/);
    expect(db.prepare("SELECT max(version) AS latest FROM _migrations").get()).toEqual({
      latest: 62,
    });
    db.exec("DROP TABLE memory_fact_blocks");
    runMigrations(path);
    runMigrations(path);
    expect(db.prepare(check).all()).toEqual(upgraded);
    expect(db.prepare("SELECT max(version) AS latest FROM _migrations").get()).toEqual({
      latest: 63,
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("Postgres v61 rolls back on a schema conflict, preserves legacy facts and restarts on v62", async () => {
  const client = await PGlite.create();
  try {
    await client.exec(legacy + "INSERT INTO _migrations SELECT generate_series(1,61),0;");
    const db = drizzle(client);
    expect((await client.query(preview)).rows).toEqual(saved);
    await expect(runPgMigrations(db)).rejects.toThrow(/memory_fact_blocks/);
    expect((await client.query(preview)).rows).toEqual(saved);
    await expect(client.query(check)).rejects.toThrow(/event_key/);
    expect((await client.query("SELECT max(version) AS latest FROM _migrations")).rows).toEqual([
      { latest: 61 },
    ]);
    await client.exec("DROP TABLE memory_fact_blocks");
    await runPgMigrations(db);
    await runPgMigrations(db);
    expect((await client.query(check)).rows).toEqual(upgraded);
    expect((await client.query("SELECT max(version) AS latest FROM _migrations")).rows).toEqual([
      { latest: 62 },
    ]);
  } finally {
    await client.close();
  }
});
