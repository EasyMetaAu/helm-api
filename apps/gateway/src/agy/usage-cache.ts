import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { parseUsage, quota } from "./contract.js";

const ttl = 5 * 60 * 1000;
const snapshot = quota.extend({ owner: z.string(), capturedAt: z.number().int().nonnegative() });
type Snapshot = z.infer<typeof snapshot>;
type Result =
  | null
  | { signedIn: false }
  | { signedIn: true; email: string; data?: Snapshot; stale: boolean };

function fresh(at: number) {
  const age = Date.now() - at;
  return age >= 0 && age < ttl;
}

// One cache per private worker. A cold worker must verify the CLI identity before
// reusing its last snapshot. Only the admin UI may display a stale result.
export function usageCache(
  home: string,
  identity: () => Promise<string | null>,
  read: () => Promise<string>,
) {
  const path = join(home, ".helm-usage.json");
  let cached: { at: number; result: Result } | undefined;
  let pending: Promise<Result> | undefined;

  function restore(owner: string) {
    if (!existsSync(path)) return;
    try {
      const data = snapshot.parse(JSON.parse(readFileSync(path, "utf8")));
      if (data.owner === owner && data.capturedAt <= Date.now()) return data;
    } catch {
      console.warn("agy_usage_snapshot_read_failed");
    }
  }

  function save(data: Snapshot) {
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(data), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch {
      console.warn("agy_usage_snapshot_write_failed");
    }
  }

  function remember(result: Result, at = Date.now()) {
    cached = { at, result };
    return result;
  }

  async function load(force: boolean) {
    let email: string | null;
    try {
      email = await identity();
    } catch {
      if (!cached?.result?.signedIn) return remember(null);
      return remember({ ...cached.result, stale: true });
    }
    if (!email) return remember({ signedIn: false });
    const owner = createHash("sha256").update(email).digest("hex");
    const previous =
      cached?.result?.signedIn && cached.result.email === email
        ? cached.result.data
        : restore(owner);
    if (!force && previous && fresh(previous.capturedAt)) {
      return remember({ signedIn: true, email, data: previous, stale: false }, previous.capturedAt);
    }
    try {
      const windows = parseUsage(JSON.parse(await read()));
      const data = { owner, windows, capturedAt: Date.now() };
      save(data);
      return remember({ signedIn: true, email, data, stale: false }, data.capturedAt);
    } catch {
      return remember({ signedIn: true, email, data: previous, stale: true });
    }
  }

  return {
    get busy() {
      return !!pending;
    },
    clear() {
      cached = undefined;
      rmSync(path, { force: true });
    },
    get(force: boolean) {
      if (!force && cached && fresh(cached.at)) return cached.result;
      pending ??= load(force).finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
