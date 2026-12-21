import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const view = readFileSync(
  new URL("./components/RequestDetailView.svelte", import.meta.url),
  "utf8",
);
const api = readFileSync(
  new URL("./api/request-trail.ts", import.meta.url),
  "utf8",
);
const admin = readFileSync(
  new URL(
    "../../../admin/src/routes/requests/[traceId]/+page.svelte",
    import.meta.url,
  ),
  "utf8",
);
describe("Portal full request-detail parity", () => {
  it("retains the admin detail sections and uses a Portal replay confirmation", () => {
    const ids = [...admin.matchAll(/data-testid="([^"]+)"/g)].map(
      (match) => match[1],
    );
    for (const id of ids.filter((id) => id !== "retry-request"))
      expect(view).toContain(`data-testid="${id}"`);
    expect(view).not.toContain("RetryDialog");
    expect(view).not.toContain('data-testid="retry-request"');
    expect(view).toContain('data-testid="replay-request"');
    expect(view).toContain("<ReplayDialog");
  });
  it("uses the same normalizer and lazy body/session recovery views", () => {
    expect(api).toContain("...body.decision");
    expect(api).toContain("return toDetail(");
    expect(view).toContain("DecisionChain");
    expect(view).toContain("RoutingSummary");
    expect(view).toContain("CostBreakdown");
    expect(view).toContain("rebuildSessionTranscript");
    expect(view).toContain("upstream_request");
    expect(api).toContain("apiFetch");
    expect(api).not.toContain("/admin/api");
    expect(api).not.toContain("rehydratePayloadBlobs");
  });
  it("uses the same conclusion bar, content tabs and ?tab= state as the admin page", () => {
    for (const piece of [
      "<ConclusionBar",
      "<DetailTabs",
      "<EntityLinks",
      "buildConclusion",
      "resolveDetailTab",
      "tabSearch",
      "findNeighbors",
      "@min-[80rem]:",
      "@min-[140rem]:",
    ]) {
      expect(admin).toContain(piece);
      expect(view).toContain(piece);
    }
    for (const testid of ["request-view-chat", "request-view-raw", "tab-request", "`tab-${id}`"]) {
      expect(admin).toContain(testid);
      expect(view).toContain(testid);
    }
  });
  it("points only at Portal pages (session list), never at admin-only pages", () => {
    expect(view).toContain("/requests?session=");
    for (const adminOnly of ["/keys/", "/providers", "/lanes", "/policies"])
      expect(view).not.toContain(adminOnly);
  });
});
