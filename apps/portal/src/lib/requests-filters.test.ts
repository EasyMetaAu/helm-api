import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  filtersToSearch,
  parseFilters,
  requestDetailHref,
  requestsBackTo,
} from "./requests-filters";

describe("request debug filters", () => {
  it("restores lane, decision source and exact session text from the list URL", () => {
    const search =
      "range=7d&lane=balanced&decided_by=fallback&session=QA+%2F+Test";
    const filters = parseFilters(new URLSearchParams(search));
    expect(filters).toMatchObject({
      range: "7d",
      lane: "balanced",
      decidedBy: "fallback",
      session: "QA / Test",
    });
    expect(filtersToSearch(filters)).toBe(search);
    expect(
      parseFilters(new URLSearchParams("decided_by=invalid")).decidedBy,
    ).toBeUndefined();
  });

  it("accepts old page and pageSize links but never writes them", () => {
    const filters = parseFilters(
      new URLSearchParams("status=error&page=3&pageSize=100"),
    );
    expect(filters).not.toHaveProperty("page");
    expect(filters).not.toHaveProperty("pageSize");
    expect(filtersToSearch(filters)).toBe("status=error");
  });

  it("keeps the open preview in the URL and treats it as non-filtering", () => {
    const filters = parseFilters(new URLSearchParams("trace=req_1&range=7d"));
    expect(filters.trace).toBe("req_1");
    expect(filtersToSearch(filters)).toBe("range=7d&trace=req_1");
    expect(filtersToSearch({ ...filters, trace: undefined })).toBe("range=7d");
  });

  it("returns to the full list URL from a detail link and ignores another origin", () => {
    const list = "/portal/requests";
    const from = list + "?lane=fast&status=error";
    const url = new URL(
      requestDetailHref(list, "r/1", from),
      "https://example.test",
    );
    expect(url.pathname).toBe(list + "/r%2F1");
    expect(requestsBackTo(url.searchParams.get("from"), list)).toBe(from);
    expect(requestsBackTo("//bad.example/portal/requests", list)).toBe(list);
  });

  it("uses the admin request row design and filter controls", () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), "utf8");
    const page = read("../routes/requests/+page.svelte");
    const table = read("./components/RequestsTable.svelte");
    for (const id of [
      "filter-lane",
      "filter-decided-by",
      "filter-session",
      "find-by-trace",
    ]) {
      expect(page).toContain(`data-testid="${id}"`);
    }
    for (const id of [
      "request-row",
      "request-detail-link",
      "cell-result",
      "cell-model",
      "cell-routing",
      "decided-by",
      "cell-performance",
      "cell-tps",
    ]) {
      expect(table).toContain(`data-testid="${id}"`);
    }
    expect(table).toContain('class="badge-fallback');
    expect(table).toContain("sessionLabel");
  });
});
