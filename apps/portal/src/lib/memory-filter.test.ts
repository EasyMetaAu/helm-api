import { describe, expect, it } from "vitest";
import {
  filterFacts,
  parseFactFilter,
  withFactFilter,
  type FilterableFact,
} from "./memory-filter";

const fact = (over: Partial<FilterableFact> = {}): FilterableFact => ({
  subjectKey: "pet",
  factText: "Has a cat named Cola",
  status: "active",
  superseded: false,
  ...over,
});

describe("parseFactFilter", () => {
  it("defaults to Active with no search", () => {
    expect(parseFactFilter(new URLSearchParams(""))).toEqual({
      search: "",
      status: "active",
    });
  });

  it("reads the search text and a known status", () => {
    expect(
      parseFactFilter(new URLSearchParams("q=%20blue%20cat%20&status=archived")),
    ).toEqual({ search: "blue cat", status: "archived" });
  });

  it("falls back to Active for an unknown status", () => {
    expect(parseFactFilter(new URLSearchParams("status=nope")).status).toBe(
      "active",
    );
  });
});

describe("withFactFilter", () => {
  it("writes q and status, leaves the default status out and keeps other params", () => {
    expect(
      withFactFilter("help=1", { search: "blue", status: "superseded" }),
    ).toBe("help=1&q=blue&status=superseded");
    expect(withFactFilter("help=1&status=all", { search: "", status: "active" })).toBe(
      "help=1",
    );
    expect(withFactFilter("q=old", { search: "  ", status: "active" })).toBe("");
  });

  it("round-trips through parseFactFilter", () => {
    const filter = { search: "blue & green", status: "pruned" } as const;
    expect(
      parseFactFilter(new URLSearchParams(withFactFilter("settings=1", filter))),
    ).toEqual(filter);
  });
});

describe("filterFacts", () => {
  const facts = [
    fact({ subjectKey: "pet", factText: "Has a cat named Cola" }),
    fact({ subjectKey: "city", factText: "Lives in Berlin", superseded: true }),
    fact({ subjectKey: "job", factText: "Backend engineer", status: "archived" }),
  ];

  it("applies the status first (Active hides superseded and archived)", () => {
    expect(filterFacts(facts, { search: "", status: "active" })).toEqual([facts[0]]);
    expect(filterFacts(facts, { search: "", status: "superseded" })).toEqual([facts[1]]);
    expect(filterFacts(facts, { search: "", status: "all" })).toHaveLength(3);
  });

  it("searches the subject and the text, ignoring case", () => {
    expect(filterFacts(facts, { search: "COLA", status: "all" })).toEqual([facts[0]]);
    expect(filterFacts(facts, { search: "city", status: "all" })).toEqual([facts[1]]);
  });
});
