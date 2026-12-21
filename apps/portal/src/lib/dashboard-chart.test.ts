import { describe, expect, it } from "vitest";
import { formatTrendTick, tokenSharePct } from "./dashboard-chart";

describe("tokenSharePct", () => {
  it("computes a model's share of the total tokens, rounded to a whole percent", () => {
    expect(tokenSharePct(250, 1000)).toBe(25);
    expect(tokenSharePct(1, 3)).toBe(33);
  });

  it("returns 0 when the total is zero or negative (never NaN/Infinity)", () => {
    expect(tokenSharePct(0, 0)).toBe(0);
    expect(tokenSharePct(100, 0)).toBe(0);
    expect(tokenSharePct(100, -5)).toBe(0);
  });
});

describe("formatTrendTick", () => {
  it("uses the app locale: 24h clock and 月/日 in Chinese, AM/PM in English", () => {
    const date = new Date(Date.UTC(2026, 5, 16, 13));
    expect(formatTrendTick(date, "hour", "zh-hans", "UTC")).toBe("13:00");
    expect(formatTrendTick(date, "day", "zh-hans", "UTC")).toBe("6月16日");
    expect(formatTrendTick(date, "hour", "en", "UTC")).toBe("1:00 PM");
    expect(formatTrendTick(date, "day", "en", "UTC")).toBe("Jun 16");
  });
});
