import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The request detail is ONE component, @helm/ui RequestDetailView. Both apps render it and
// only hand it their words, links and actions. This pins that the portal page stays a thin
// wrapper: no second copy of the layout, and only portal differences (replay, pseudonyms).
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const view = read("../../../../packages/ui/src/request-detail/RequestDetailView.svelte");
const portalPage = read("../routes/requests/[traceId]/+page.svelte");
const adminPage = read("../../../admin/src/routes/requests/[traceId]/+page.svelte");
const api = read("./api/request-trail.ts");

describe("Portal full request-detail parity", () => {
  it("renders the shared detail view in both apps and keeps no local copy", () => {
    expect(existsSync(new URL("./components/RequestDetailView.svelte", import.meta.url))).toBe(
      false,
    );
    for (const page of [portalPage, adminPage]) {
      expect(page).toContain("RequestDetailView");
      expect(page).toMatch(/from ["']@helm\/ui["']/);
      // The layout lives in the shared view, not in the route.
      expect(page).not.toContain("<RequestHero");
      expect(page).not.toContain("<Tabs");
    }
  });

  it("uses Replay with a confirmation in the portal and Retry in the admin", () => {
    expect(portalPage).toContain("<ReplayDialog");
    expect(portalPage).toContain('data-testid="replay-request"');
    // The reason Replay is unavailable is visible text, like the admin's Retry reason.
    expect(portalPage).toContain('data-testid="replay-reason"');
    expect(portalPage).not.toContain("RetryDialog");
    expect(portalPage).not.toContain('data-testid="retry-request"');
    expect(adminPage).toContain("RetryDialog");
    expect(adminPage).toContain('data-testid="retry-request"');
  });

  it("uses the same normalizer and lazy body/session recovery views", () => {
    expect(api).toContain("...decision,");
    expect(api).toContain("...toDetail(");
    expect(portalPage).toContain("rebuildSessionTranscript");
    expect(view).toContain("DecisionChain");
    expect(view).toContain("RoutingSummary");
    expect(view).toContain("CostBreakdown");
    expect(view).toContain("upstream_request");
    expect(api).toContain("apiFetch");
    expect(api).not.toContain("/admin/api");
    expect(api).not.toContain("rehydratePayloadBlobs");
  });

  it("is one column with the hero band, content tabs and ?tab= state for both apps", () => {
    for (const piece of [
      "<Page",
      "<CardGrid",
      "<Card ",
      "<RequestHero",
      "<FactGrid",
      "<Tabs",
      "buildConclusion",
      "resolveDetailTab",
      "tabSearch",
      "request-view-chat",
      "request-view-raw",
      "tab-request",
      "`tab-${id}`",
    ]) {
      expect(view).toContain(piece);
    }
    // One column at every width: no page-level split, no phone-only sub-tabs.
    expect(view).not.toMatch(/@min-\[(56|140)rem\]:/);
    expect(view).not.toContain("request-detail-grid");
    expect(view).not.toContain("<details");
    expect(view).not.toContain("<DetailTabs");
    expect(view).not.toContain("<ConclusionBar");
    // The neighbour (previous / next) lookup is each app's own list call.
    for (const page of [adminPage, portalPage]) {
      expect(page).toContain("findNeighbors");
      expect(page).toContain("neighborsLoader");
    }
  });

  it("points only at Portal pages (session list), never at admin-only pages", () => {
    expect(portalPage).toContain("/requests?session=");
    for (const adminOnly of ["/keys/", "/providers", "/lanes", "/policies"])
      expect(portalPage).not.toContain(adminOnly);
  });
});
