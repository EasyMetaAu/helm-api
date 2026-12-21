import { describe, expect, it } from "vitest";
import { overviewBucket, overviewSearch, parseOverviewQuery } from "./overview";

describe("overview URL state", () => {
  it("defaults to today on the models tab with a clean URL", () => {
    const query = parseOverviewQuery(new URLSearchParams(""));
    expect(query).toEqual({
      range: "today",
      startDate: undefined,
      endDate: undefined,
      tab: "models",
    });
    expect(overviewSearch(query)).toBe("");
  });

  it("round-trips the range and the daily tab", () => {
    const query = parseOverviewQuery(new URLSearchParams("range=7d&tab=daily"));
    expect(query).toMatchObject({ range: "7d", tab: "daily" });
    expect(overviewSearch(query)).toBe("range=7d&tab=daily");
  });

  it("lets a valid custom day range win over the preset", () => {
    const query = parseOverviewQuery(
      new URLSearchParams("range=7d&start=2026-12-01&end=2026-12-10"),
    );
    expect(query.startDate).toBe("2026-12-01");
    expect(overviewSearch(query)).toBe("start=2026-12-01&end=2026-12-10");
  });

  it("ignores an unknown tab and a half-filled custom range", () => {
    const query = parseOverviewQuery(
      new URLSearchParams("tab=weird&start=2026-12-01"),
    );
    expect(query.tab).toBe("models");
    expect(query.startDate).toBe("2026-12-01");
    expect(overviewSearch({ ...query, endDate: undefined })).toBe("");
  });

  it("offers the daily tab only on day-bucketed windows", () => {
    expect(overviewBucket({ range: "today" })).toBe("hour");
    expect(overviewBucket({ range: "yesterday" })).toBe("hour");
    expect(overviewBucket({ range: "7d" })).toBe("day");
    expect(overviewBucket({ range: "30d" })).toBe("day");
    expect(overviewBucket({ range: "all" })).toBe("day");
    // A custom range of two days or less reads best hour by hour.
    expect(
      overviewBucket({
        range: "today",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
    ).toBe("hour");
    expect(
      overviewBucket({
        range: "today",
        startDate: "2026-12-01",
        endDate: "2026-12-09",
      }),
    ).toBe("day");
  });

  it("falls back to the models tab when the daily tab is not available", () => {
    // today is hour-bucketed, so there is no daily table to show.
    expect(parseOverviewQuery(new URLSearchParams("tab=daily")).tab).toBe(
      "models",
    );
    expect(
      parseOverviewQuery(new URLSearchParams("range=30d&tab=daily")).tab,
    ).toBe("daily");
  });
});
