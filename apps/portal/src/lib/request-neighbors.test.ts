import { describe, expect, it } from "vitest";
import { portalNeighborArgs } from "./request-neighbors";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const search = (q: string) => new URLSearchParams(q);

describe("portalNeighborArgs", () => {
  it("replays the Portal list filters, window and page size", () => {
    const args = portalNeighborArgs(
      search(
        "status=error&model=gpt&lane=premium&decided_by=eval&session=abc&range=7d&page=2&pageSize=25",
      ),
      NOW,
    );
    expect(args.startPage).toBe(2);
    expect(args.query).toEqual({
      pageSize: 25,
      status: "error",
      model: "gpt",
      lane: "premium",
      decided_by: "eval",
      session: "abc",
      start: NOW - 7 * 86_400_000,
      end: undefined,
    });
  });

  it("uses today and page 1 when the list URL carries no filters", () => {
    const args = portalNeighborArgs(search(""), NOW);
    const midnight = new Date(NOW);
    midnight.setHours(0, 0, 0, 0);
    expect(args.startPage).toBe(1);
    expect(args.query.pageSize).toBe(50);
    expect(args.query.start).toBe(midnight.getTime());
  });

  it("prefers a valid custom day range over the preset", () => {
    const args = portalNeighborArgs(
      search("start=2026-12-01&end=2026-12-02&range=7d"),
      NOW,
    );
    expect(args.query.start).toBe(new Date("2026-12-01T00:00:00").getTime());
    expect(args.query.end).toBe(new Date("2026-12-03T00:00:00").getTime());
  });
});
