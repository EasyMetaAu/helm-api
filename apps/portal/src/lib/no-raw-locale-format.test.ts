import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Every user-visible date, time and number goes through the helpers in
// `src/lib/format.ts`, which format with the ACTIVE APP LOCALE. A raw
// `toLocale*String` / `Intl.DateTimeFormat` in a page or component silently
// falls back to the browser locale (`12/21/2026, 11:47 AM` on a Chinese UI).
// Runs from either the app package or the repo root.
const SRC = existsSync(join(process.cwd(), "src/lib"))
  ? join(process.cwd(), "src")
  : join(process.cwd(), "apps/portal/src");
const ALLOWED = new Set(["lib/format.ts"]);
const FORBIDDEN =
  /\.toLocale(?:Date|Time)?String\(|Intl\.DateTimeFormat|\.getHours\(\)|\.getMinutes\(\)|\.toDateString\(|\.toTimeString\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "locales") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(svelte|ts)$/.test(name) && !/\.test\.ts$/.test(name))
      out.push(full);
  }
  return out;
}

describe("no raw locale formatting in UI source", () => {
  it("only lib/format.ts may call toLocale*String / Intl.DateTimeFormat", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file);
      if (ALLOWED.has(rel)) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (FORBIDDEN.test(line))
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
