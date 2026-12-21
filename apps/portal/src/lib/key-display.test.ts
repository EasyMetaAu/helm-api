import { describe, expect, it } from "vitest";
import { shortKeyFingerprint } from "./key-display";

describe("shortKeyFingerprint", () => {
  it("shows a few leading characters and the last three, never the middle", () => {
    expect(shortKeyFingerprint("helm_live_abcdefghijklmnop3f9")).toBe("helm…3f9");
  });
  it("is empty without a key", () => {
    expect(shortKeyFingerprint(null)).toBe("");
  });
});
