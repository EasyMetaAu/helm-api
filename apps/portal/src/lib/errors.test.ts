import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every place that shows a failed request goes through errorText(), so a dropped
// connection reads as one plain sentence everywhere instead of the browser's raw
// "Failed to fetch". A new hand-written `e.message` display would bring the raw text back.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(svelte|ts)$/.test(name) &&
      !/\.test\.ts$/.test(name) &&
      name !== "network-error.ts"
      ? [path]
      : [];
  });
}

describe("failed-request text", () => {
  it("is never taken straight from error.message with an instanceof check", () => {
    const offenders = sources(srcDir).filter((file) =>
      /(\w+) instanceof Error\s*\?\s*\1\.message/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(offenders.map((file) => file.slice(srcDir.length))).toEqual([]);
  });
});
