import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { runPgMigrations } from "./postgres/migrate.js";
import { runMigrations } from "./sqlite/migrate.js";

describe("telemetry client_kind upgrade", () => {
  it("upgrades SQLite v61 once and keeps legacy decisions intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "helm-client-kind-"));
    const file = join(dir, "db.sqlite");
    let db = new Database(file);
    try {
      db.exec(`CREATE TABLE _migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        CREATE TABLE telemetry(decision_json TEXT NOT NULL);
        INSERT INTO telemetry VALUES('{"request_id":"old"}');`);
      const seed = db.prepare("INSERT INTO _migrations VALUES(?,0)");
      for (let v = 1; v <= 61; v++) seed.run(v);
      db.close();
      runMigrations(file);
      runMigrations(file);
      db = new Database(file);
      expect(db.prepare("SELECT version FROM _migrations WHERE version=62").get()).toEqual({
        version: 62,
      });
      expect(db.prepare("SELECT decision_json, client_kind FROM telemetry").get()).toEqual({
        decision_json: '{"request_id":"old"}',
        client_kind: null,
      });
    } finally {
      if (db.open) db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("upgrades Postgres v60 once and keeps legacy decisions intact", async () => {
    const client = await PGlite.create();
    try {
      await client.exec(`CREATE TABLE _migrations(version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL);
        INSERT INTO _migrations SELECT generate_series(1,60), 0;
        CREATE TABLE telemetry(decision_json JSONB NOT NULL);
        INSERT INTO telemetry VALUES('{"request_id":"old"}');`);
      const db = drizzle(client);
      await runPgMigrations(db);
      await runPgMigrations(db);
      expect((await client.query("SELECT version FROM _migrations WHERE version=61")).rows).toEqual(
        [{ version: 61 }],
      );
      expect((await client.query("SELECT decision_json, client_kind FROM telemetry")).rows).toEqual(
        [{ decision_json: { request_id: "old" }, client_kind: null }],
      );
    } finally {
      await client.close();
    }
  });
});
