import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The portal request list is the admin list's template: a `Page` whose header carries the
// time range and Refresh, ONE `Toolbar` row, then the table. The page is a client route that
// needs the whole app to render, so this pins its source.
const source = readFileSync(
  new URL("../routes/requests/+page.svelte", import.meta.url),
  "utf8",
);
const markup = source.split("</script>").pop() ?? "";

describe("portal requests page layout", () => {
  it("is one Page with exactly one Toolbar row", () => {
    expect(markup).toContain("<Page");
    expect(markup.match(/<Toolbar\b/g)).toHaveLength(1);
  });

  it("puts the time range and Refresh in the page header, not above the toolbar", () => {
    const header = markup.slice(markup.indexOf("{#snippet secondary()}"));
    expect(header.indexOf("<RangeBar")).toBeGreaterThan(-1);
    expect(header.indexOf("<RangeBar")).toBeLessThan(header.indexOf("<Toolbar"));
    expect(header.indexOf("<RefreshControl")).toBeLessThan(header.indexOf("<Toolbar"));
    expect(markup.match(/<RangeBar\b/g)).toHaveLength(1);
  });

  it("keeps every filter: lane, result, search, decision layer, session and trace lookup", () => {
    for (const id of [
      "filter-lane",
      "filter-status",
      "filter-model",
      "filter-decided-by",
      "filter-session",
      "more-filters",
      "filter-trace",
      "find-by-trace",
      "filter-reset",
      "requests-total",
    ]) {
      expect(markup, id).toContain(`data-testid="${id}"`);
    }
  });

  it("has no list|detail preview pane and no raw text sizes", () => {
    expect(source).not.toContain("RequestPreview");
    expect(source).not.toContain("preview-pane");
    expect(markup).not.toMatch(/(?<![-\w])text-(?:xs|sm|base|lg)(?![-\w])/);
  });
});
