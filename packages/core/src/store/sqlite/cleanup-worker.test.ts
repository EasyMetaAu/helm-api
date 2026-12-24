import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeSettingsSchema } from "@helm/shared";
import { expect, it } from "vitest";
import { runSqliteCleanupWorker } from "./cleanup-worker.js";
import { createSqliteDb } from "./migrate.js";
import { SqliteTelemetryStore } from "./telemetry.js";

it("keeps the event loop responsive while cleanup waits for a foreground writer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-cleanup-"));
  const databasePath = join(dir, "helm.db");
  const db = createSqliteDb(databasePath).$sqlite;
  try {
    db.prepare(
      "INSERT INTO telemetry(id,request_id,api_key_id,decision_json,created_at) VALUES ('old','old','key','{}',1)",
    ).run();
    db.exec("BEGIN IMMEDIATE");
    const logs: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = runSqliteCleanupWorker(
      {
        databasePath,
        archiveDir: join(dir, "archive"),
        trigger: "manual",
        runId: "test",
        settings: RuntimeSettingsSchema.parse({
          payloads_cleanup_enabled: false,
          oauth_usage_cleanup_enabled: false,
          memory_jobs_cleanup_enabled: false,
        }),
      },
      (message) => {
        logs.push(message);
        if (message === "cleanup.worker.started") timer = setTimeout(() => db.exec("COMMIT"), 75);
      },
    );

    try {
      const report = await work;
      expect(report.ok).toBe(true);
      expect(report.tables).toContainEqual(
        expect.objectContaining({ table: "telemetry", deletedRows: 1 }),
      );
      expect(logs).toContain("cleanup.table.done");
      expect(db.prepare("SELECT COUNT(*) AS n FROM telemetry").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT value FROM config_kv WHERE key='cleanup_last_run'").get()).toEqual({
        value: JSON.stringify(report),
      });
    } finally {
      clearTimeout(timer);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("a stale prune cannot delete a reactivated session on another connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-claim-"));
  const path = join(dir, "helm.db");
  const db = createSqliteDb(path);
  const writer = createSqliteDb(path).$sqlite;
  try {
    db.$sqlite.exec(`INSERT INTO sessions(session_ref,account_id,api_key_id,source,external_session_id,created_at,last_seen_at,head_request_id)
      VALUES ('s','a','k','header','s',1,1,'__helm_pruning__')`);
    const insert = writer.prepare(
      "INSERT INTO session_revisions(request_id,session_ref,sequence,retain_count,request_delta_json,request_envelope_json,fidelity,created_at) VALUES (?,'s',?,1,'{}','{}','semantic',1)",
    );
    for (let i = 1; i <= 21; i++) insert.run(String(i), i);
    const cleaner = new SqliteTelemetryStore(db);
    const cleaning = cleaner.finishClaimedSessionPrune("s");
    writer
      .transaction(() => {
        writer.prepare("DELETE FROM session_revisions WHERE session_ref='s'").run();
        writer
          .prepare(
            "UPDATE sessions SET head_request_id='fresh',last_seen_at=100 WHERE session_ref='s'",
          )
          .run();
        insert.run("fresh", 1);
      })
      .immediate();
    await cleaning;
    expect(writer.prepare("SELECT request_id FROM session_revisions").all()).toEqual([
      { request_id: "fresh" },
    ]);
  } finally {
    writer.close();
    db.$sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("prunes a large session while foreground writes progress and retained generations survive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-live-cleanup-"));
  const databasePath = join(dir, "helm.db");
  const db = createSqliteDb(databasePath).$sqlite;
  try {
    const session = db.prepare(
      "INSERT INTO sessions(session_ref,account_id,api_key_id,source,external_session_id,created_at,last_seen_at) VALUES (?,'a','k','header',?,1,?)",
    );
    const revision = db.prepare(
      "INSERT INTO session_revisions(request_id,session_ref,sequence,retain_count,request_delta_json,request_envelope_json,request_body_generation,fidelity,created_at) VALUES (?,?,?,1,'{}','{}','g','semantic',1)",
    );
    const chunk = db.prepare(
      "INSERT INTO session_revision_body_chunks(request_id,generation,part,chunk_index,codec,raw_bytes,bytes,created_at) VALUES (?,?,'request_delta',?,'raw',1,X'30',?)",
    );
    session.run("expired", "expired", 1);
    session.run("live", "live", Date.now());
    db.transaction(() => {
      for (let i = 1; i <= 2500; i++) {
        revision.run(String(i), "expired", i);
        chunk.run(String(i), "g", 0, 1);
      }
      revision.run("retained", "live", 1);
      for (let i = 0; i < 260; i++) chunk.run("retained", "g", i, 1);
      chunk.run("retained", "orphan", 0, 1);
      chunk.run("staged", "new", 0, Date.now());
    })();
    let writes = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    const pulse = db.prepare("UPDATE sessions SET last_seen_at=? WHERE session_ref='live'");
    try {
      const report = await runSqliteCleanupWorker(
        {
          databasePath,
          archiveDir: join(dir, "archive"),
          runId: "large",
          trigger: "scheduled",
          settings: RuntimeSettingsSchema.parse({
            payload_retention_days: 1,
            telemetry_cleanup_enabled: false,
            oauth_usage_cleanup_enabled: false,
            memory_jobs_cleanup_enabled: false,
          }),
        },
        (message) => {
          if (message === "cleanup.worker.started")
            timer = setInterval(() => {
              pulse.run(Date.now());
              writes++;
            }, 10);
        },
      );
      expect(report.ok).toBe(true);
      expect(report.tables).toContainEqual(
        expect.objectContaining({ table: "sessions", deletedRows: 1 }),
      );
      expect(writes).toBeGreaterThan(1);
      expect(
        db
          .prepare(
            "SELECT request_id,count(*) n FROM session_revision_body_chunks GROUP BY request_id ORDER BY request_id",
          )
          .all(),
      ).toEqual([
        { request_id: "retained", n: 260 },
        { request_id: "staged", n: 1 },
      ]);
    } finally {
      clearInterval(timer);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reads storage counters off the request thread without exposing bodies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-status-"));
  const databasePath = join(dir, "helm.db");
  const db = createSqliteDb(databasePath);
  try {
    const { readSqliteStorage } = await import("./cleanup-worker.js");
    const stats = await readSqliteStorage({ databasePath, cutoff: 5, sessionLimitBytes: 100 });
    expect(stats).toMatchObject({ sessionCount: 0, payloadRows: 0, sessionLimitBytes: 100 });
  } finally {
    db.$sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("isolates portal and admin list queries and aggregates from the gateway event loop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-reads-"));
  const databasePath = join(dir, "helm.db");
  const db = createSqliteDb(databasePath);
  try {
    const { createTelemetryReader } = await import("./telemetry-reader.js");
    const reader = createTelemetryReader(databasePath);
    try {
      db.$sqlite
        .prepare(
          "INSERT INTO telemetry(id,request_id,api_key_id,decision_json,created_at) VALUES ('old','old','other','{}',1)",
        )
        .run();
      const result = await reader.queryPage({ apiKeyId: "own", limit: 20, offset: 0 });
      expect(result).toEqual({ rows: [], total: 0 });
      expect((await reader.aggregate(0, 10, "day", 0, "own")).totals.requests).toBe(0);
      expect((await reader.aggregate(0, 10, "day", 0, "other")).totals.requests).toBe(1);
    } finally {
      await reader.close();
    }
  } finally {
    db.$sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("cancels an in-flight SQLite cleanup worker promptly on AbortSignal without corrupting the DB", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-cancel-cleanup-"));
  const databasePath = join(dir, "helm.db");
  const db = createSqliteDb(databasePath).$sqlite;
  try {
    const insert = db.prepare(
      "INSERT INTO telemetry(id,request_id,api_key_id,decision_json,created_at) VALUES (?,?,?,'{}',1)",
    );
    db.transaction(() => {
      for (let i = 1; i <= 4000; i++) {
        insert.run(`old-${i}`, `old-${i}`, "k");
      }
    })();
    const controller = new AbortController();
    const startedAt = Date.now();
    await expect(
      runSqliteCleanupWorker(
        {
          databasePath,
          archiveDir: join(dir, "archive"),
          runId: "cancel-test",
          trigger: "scheduled",
          settings: RuntimeSettingsSchema.parse({
            telemetry_retention_days: 1,
            telemetry_cleanup_enabled: true,
            payloads_cleanup_enabled: false,
            memory_messages_cleanup_enabled: false,
            oauth_usage_cleanup_enabled: false,
            memory_jobs_cleanup_enabled: false,
            memory_derived_cleanup_enabled: false,
          }),
        },
        (message) => {
          if (message === "cleanup.worker.started") {
            setTimeout(() => controller.abort(), 20);
          }
        },
        { signal: controller.signal, terminateGraceMs: 2_000 },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    // Database remains readable and intact after cancellation.
    const row = db.prepare("SELECT count(*) AS n FROM telemetry").get() as { n: number };
    expect(row.n).toBeGreaterThanOrEqual(0);
    expect(row.n).toBeLessThanOrEqual(4000);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
