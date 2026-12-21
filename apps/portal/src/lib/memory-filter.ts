// The Memory page's fact filter (search text + status), kept in the URL so a refresh,
// back/forward and a copied link restore the same list. Pure functions only (no `$lib` or
// `$app` imports), so they run in the plain node test project.
import { factMatchesStatus, type FactStatusFilter } from "./api/fact-status";

export const FACT_STATUSES: readonly FactStatusFilter[] = [
  "active",
  "superseded",
  "archived",
  "pruned",
  "all",
];

export interface FactFilter {
  search: string;
  status: FactStatusFilter;
}

export interface FilterableFact {
  subjectKey: string;
  factText: string;
  status: "active" | "archived" | "pruned";
  superseded: boolean;
}

export function parseFactFilter(params: URLSearchParams): FactFilter {
  const status = params.get("status");
  return {
    search: params.get("q")?.trim() ?? "",
    status: FACT_STATUSES.find((value) => value === status) ?? "active",
  };
}

/** The query string (no leading `?`) with the filter written in; other params are kept. */
export function withFactFilter(search: string, filter: FactFilter): string {
  const params = new URLSearchParams(search);
  const text = filter.search.trim();
  if (text) params.set("q", text);
  else params.delete("q");
  if (filter.status !== "active") params.set("status", filter.status);
  else params.delete("status");
  return params.toString();
}

export function filterFacts<T extends FilterableFact>(
  facts: readonly T[],
  filter: FactFilter,
): T[] {
  const query = filter.search.trim().toLowerCase();
  return facts.filter((fact) => {
    if (!factMatchesStatus(fact, filter.status)) return false;
    if (!query) return true;
    return `${fact.subjectKey} ${fact.factText}`.toLowerCase().includes(query);
  });
}
