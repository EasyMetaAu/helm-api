import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NETWORK_ERROR_MESSAGE, problem, problemText } from "./network-error";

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

describe("problem(): a failure kept as a key, translated when it is drawn", () => {
  const translate = (key: string) => `[zh] ${key}`;

  it("keeps the caller's sentence as a key for a bare status error", () => {
    const found = problem(new Error("mcp 500"), "Failed to load memory");
    expect(found).toEqual({ key: "Failed to load memory" });
    expect(problemText(found, translate)).toBe("[zh] Failed to load memory");
  });

  it("turns a dropped connection into the one network sentence, still as a key", () => {
    const found = problem(
      new TypeError("Failed to fetch"),
      "Failed to load memory",
    );
    expect(found.key).toBe(NETWORK_ERROR_MESSAGE);
    expect(problemText(found, translate)).toBe(`[zh] ${NETWORK_ERROR_MESSAGE}`);
  });

  it("shows a message the server wrote for the person as it is, untranslated", () => {
    const found = problem(
      new Error("A fact with this text already exists"),
      "Failed to save settings",
    );
    expect(problemText(found, translate)).toBe(
      "A fact with this text already exists",
    );
  });

  it("falls back for something that is not an Error", () => {
    expect(problem("boom", "Failed to load memory")).toEqual({
      key: "Failed to load memory",
    });
  });
});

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
