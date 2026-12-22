import { describe, expect, it } from "vitest";
import {
  formatClock,
  formatDate,
  formatDayTick,
  formatDurationMs,
  formatNumber,
  formatTimestamp,
  formatTps,
  formatUsdFixed,
  shortRequestId,
  shortSessionLabel,
} from "./format";

describe("formatDurationMs", () => {
  it("shows sub-second durations as whole milliseconds", () => {
    expect(formatDurationMs(0)).toBe("0ms");
    expect(formatDurationMs(500)).toBe("500ms");
    expect(formatDurationMs(999)).toBe("999ms");
  });

  it("shows durations under a minute as seconds with one decimal, trimming .0", () => {
    expect(formatDurationMs(1000)).toBe("1s");
    expect(formatDurationMs(4642)).toBe("4.6s");
    expect(formatDurationMs(59_900)).toBe("59.9s");
  });

  it("shows durations at/above a minute as minutes", () => {
    expect(formatDurationMs(60_000)).toBe("1min");
    expect(formatDurationMs(65_000)).toBe("1.1min");
  });

  it("clamps negative input to zero", () => {
    expect(formatDurationMs(-50)).toBe("0ms");
  });
});

// Time display uses the ACTIVE APP LOCALE (not the browser default) in the
// browser-local timezone. The test runner pins TZ so the strings are stable.
const NOW = new Date(2026, 11, 21, 12, 0, 0); // local Dec 21 2026
const local = (
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s = 0,
) => new Date(y, mo - 1, d, h, mi, s).toISOString();

describe("formatTimestamp — natural local time per app locale", () => {
  it("zh-hans: month/day + 24h clock with seconds, same year", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), "zh-hans", { now: NOW }),
    ).toBe("12月21日 11:47:48");
  });

  it("zh-hans: 4 pm is 16:00, never 04:00 PM", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 16, 0, 0), "zh-hans", { now: NOW }),
    ).toBe("12月21日 16:00:00");
  });

  it("en keeps its natural AM/PM clock", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), "en", { now: NOW }),
    ).toBe("Dec 21, 11:47:48 AM");
  });

  it("ja uses month/day and a 24h clock", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), "ja", { now: NOW }),
    ).toBe("12月21日 11:47:48");
  });

  it("a different year adds the year and drops the seconds", () => {
    expect(
      formatTimestamp(local(2025, 12, 21, 11, 47, 48), "zh-hans", { now: NOW }),
    ).toBe("2025年12月21日 11:47");
    expect(
      formatTimestamp(local(2025, 12, 21, 11, 47, 48), "en", { now: NOW }),
    ).toBe("Dec 21, 2025, 11:47 AM");
  });

  it("seconds can be switched off", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), "zh-hans", {
        now: NOW,
        seconds: false,
      }),
    ).toBe("12月21日 11:47");
  });

  it("midnight reads 00:00, not 24:00", () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 0, 0, 0), "zh-hans", {
        now: NOW,
        seconds: false,
      }),
    ).toBe("12月21日 00:00");
  });

  it("never surfaces the raw ISO string or the US numeric format", () => {
    const iso = "2026-06-07T02:27:19.748Z";
    const out = formatTimestamp(iso, "zh-hans");
    expect(out).not.toBe(iso);
    expect(out).not.toMatch(/AM|PM|\d+\/\d+\/\d+/);
  });

  it("returns empty string for empty input (caller supplies the placeholder)", () => {
    expect(formatTimestamp("")).toBe("");
  });

  it("passes a non-empty but unparseable value through unchanged", () => {
    expect(formatTimestamp("not-a-date")).toBe("not-a-date");
  });

  it("defaults to the active app locale store, not the browser locale", async () => {
    const { setLocale } = await import("./i18n");
    await setLocale("zh-hans");
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), undefined, { now: NOW }),
    ).toBe("12月21日 11:47:48");
    await setLocale("en");
  });
});

describe("formatDate / formatClock / formatDayTick", () => {
  it("formatDate: month/day this year, year when another year", () => {
    const d = new Date(2026, 11, 21, 9, 0, 0);
    expect(formatDate(d, "zh-hans", { now: NOW })).toBe("12月21日");
    expect(formatDate(new Date(2025, 11, 21), "zh-hans", { now: NOW })).toBe(
      "2025年12月21日",
    );
    expect(formatDate(d, "en", { now: NOW })).toBe("Dec 21");
  });

  it("formatClock: zh 24h hh:mm, en AM/PM", () => {
    const d = new Date(2026, 11, 21, 11, 0, 0);
    expect(formatClock(d, "zh-hans")).toBe("11:00");
    expect(formatClock(new Date(2026, 11, 21, 0, 0, 0), "zh-hans")).toBe(
      "00:00",
    );
    expect(formatClock(d, "en")).toBe("11:00 AM");
  });

  it("formatDayTick: zh 12月21日, en Dec 21, honours an explicit timezone", () => {
    const d = new Date(Date.UTC(2026, 11, 21, 23, 0, 0));
    expect(formatDayTick(d, "zh-hans", "UTC")).toBe("12月21日");
    expect(formatDayTick(d, "en", "UTC")).toBe("Dec 21");
  });

  it("formatNumber groups digits per active locale", () => {
    expect(formatNumber(1234567, "en")).toBe("1,234,567");
    expect(formatNumber(1234567, "zh-hans")).toBe("1,234,567");
  });
});

describe("formatUsdFixed — one cost format for a list column", () => {
  it("uses 4 decimals under $1 and 2 decimals from $1 up", () => {
    expect(formatUsdFixed(0.058)).toBe("$0.0580");
    expect(formatUsdFixed(0.0047)).toBe("$0.0047");
    expect(formatUsdFixed(12.3456)).toBe("$12.35");
  });

  it("never shows a real cost as free, and keeps unknown apart from zero", () => {
    expect(formatUsdFixed(0.0000244)).toBe("<$0.0001");
    expect(formatUsdFixed(null)).toBe("—");
    expect(formatUsdFixed(0)).toBe("$0.00");
  });
});

describe("shortRequestId — head…tail, never a trailing ellipsis", () => {
  it("keeps the first 8 and last 4 characters of a long id", () => {
    expect(shortRequestId("01a29874-b469-74d1-a38e-1f0c5d2b8f3c")).toBe("01a29874…8f3c");
  });

  it("leaves a short id whole", () => {
    expect(shortRequestId("req_1")).toBe("req_1");
    expect(shortRequestId(null)).toBe("");
  });
});

describe("shortSessionLabel — ids shorten, human labels stay", () => {
  it("shortens an id-like label as head…tail", () => {
    expect(shortSessionLabel("01a29954-6ea6-79e0-acec-3b1f0c9d2e44")).toBe("01a29954…2e44");
  });

  it("shortens the full ref when the label was already clipped by the gateway", () => {
    expect(
      shortSessionLabel("01a29954-6ea6-79e0-acec-…", "01a29954-6ea6-79e0-acec-3b1f0c9d2e44"),
    ).toBe("01a29954…2e44");
  });

  it("keeps a label with spaces as it is", () => {
    expect(shortSessionLabel("Support case 42 for Acme")).toBe("Support case 42 for Acme");
  });
});

describe("formatTps — a rate stays short enough for one line", () => {
  it("keeps normal rates and compacts very large ones", () => {
    expect(formatTps(57.5)).toBe("57.5 tok/s");
    expect(formatTps(9999)).toBe("9999 tok/s");
    expect(formatTps(30250)).toBe("30.3K tok/s");
    expect(formatTps(125000)).toBe("125K tok/s");
    expect(formatTps(null)).toBe("—");
  });
});
