import { stat, statfs } from "node:fs/promises";
import { dirname } from "node:path";
import type Database from "better-sqlite3";

const GiB = 1024 ** 3;
export function diskPressure(
  free: number,
  total: number,
  paused: boolean,
): "ok" | "warning" | "paused" {
  const reserve = Math.min(2 * GiB, total * 0.05);
  if (free < reserve * (paused ? 1.5 : 1)) return "paused";
  return free < Math.min(10 * GiB, total * 0.1) ? "warning" : "ok";
}

export async function diskSpace(path: string, paused: boolean) {
  const fs = await statfs(dirname(path));
  const freeBytes = fs.bavail * fs.bsize;
  return { freeBytes, pressure: diskPressure(freeBytes, fs.blocks * fs.bsize, paused) };
}

// Run in the maintenance worker. sessions contains counters only. Do not scan
// transcript chunks, request JSON, or telemetry bodies to calculate their sizes.
export async function readStorageStats(
  db: Database.Database,
  cutoff: number,
  sessionLimitBytes: number,
) {
  const pageSize = Number(db.pragma("page_size", { simple: true }));
  const databaseBytes = Number(db.pragma("page_count", { simple: true })) * pageSize;
  const reusableBytes = Number(db.pragma("freelist_count", { simple: true })) * pageSize;
  const incremental = Number(db.pragma("auto_vacuum", { simple: true })) === 2;
  const walBytes = await stat(`${db.name}-wal`).then(
    (s) => s.size,
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return 0;
      throw err;
    },
  );
  const sessions = db
    .prepare(`SELECT count(*) AS sessionCount, coalesce(sum(stored_bytes),0) AS sessionBytes,
 coalesce(max(stored_bytes),0) AS largestSessionBytes,
 coalesce(sum(CASE WHEN last_seen_at < ? THEN stored_bytes ELSE 0 END),0) AS expiredSessionBytes
 FROM sessions`)
    .get(cutoff) as {
    sessionCount: number;
    sessionBytes: number;
    largestSessionBytes: number;
    expiredSessionBytes: number;
  };
  const count = (table: "request_payloads" | "memory_messages" | "memory_jobs") =>
    Number(db.prepare(`select count(*) from ${table}`).pluck().get());
  return {
    ...sessions,
    sessionLimitBytes,
    databaseBytes,
    walBytes,
    reusableBytes,
    incremental,
    payloadRows: count("request_payloads"),
    memoryMessages: count("memory_messages"),
    memoryJobs: count("memory_jobs"),
  };
}
export type StorageStats = Awaited<ReturnType<typeof readStorageStats>>;
