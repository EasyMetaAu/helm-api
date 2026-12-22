import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The shell, the request rows, the dialog frame, the request detail, the viewers and the
// usage widgets live once, in @helm/ui. A copy of one in an app is how the two apps drifted
// apart before; this fails the build if one comes back (in either app).
const MOVED_COMPONENTS = [
  // shell
  "AppSidebar",
  "AdminSidebar",
  "BottomTabBar",
  "MoreSheet",
  "NavProgress",
  "NavIcon",
  "PageSkeleton",
  "Breadcrumbs",
  // dialog frame and request rows
  "Modal",
  "RequestsTable",
  "TokensCell",
  // request detail
  "RequestDetailView",
  "RoutingSummary",
  "DecisionChain",
  "CostBreakdown",
  "TokenUsage",
  // viewers and conversation
  "JsonViewer",
  "JsonTree",
  "StreamViewer",
  "TextPreview",
  "ImagePreview",
  "FullscreenToggle",
  "Conversation",
  "ConversationTurn",
  // usage widgets
  "RangeBar",
  "RangeFilter",
  "DayRangePicker",
  "RefreshControl",
  "ModelDonut",
  "TokenTrendChart",
];
const MOVED_LIBS = [
  "sse.ts",
  "imageData.ts",
  "viewerChrome.ts",
  "jsonTreeContext.ts",
  "conversation.ts",
  "deep-equal.ts",
  "format/attempt-codes.ts",
];
const inApp = (app: "portal" | "admin", path: string) =>
  new URL(`../../../${app}/src/lib/${path}`, import.meta.url);
const inUi = (path: string) =>
  new URL(`../../../../packages/ui/src/${path}`, import.meta.url);

describe("shared components are not copied into the apps", () => {
  it.each(["portal", "admin"] as const)(
    "%s has no local copy of a moved component",
    (app) => {
      const back = MOVED_COMPONENTS.filter((name) =>
        existsSync(inApp(app, `components/${name}.svelte`)),
      );
      expect(back).toEqual([]);
    },
  );

  it.each(["portal", "admin"] as const)(
    "%s has no local copy of a moved helper",
    (app) => {
      expect(MOVED_LIBS.filter((file) => existsSync(inApp(app, file)))).toEqual([]);
    },
  );

  it("every moved component has its one home in packages/ui", () => {
    const sources = (name: string) =>
      ["", "request-detail/", "viewer/", "conversation/", "usage/", "shell/", "request/"].map(
        (dir) => inUi(`${dir}${name}.svelte`),
      );
    const missing = MOVED_COMPONENTS.filter(
      (name) => !sources(name).some((url) => existsSync(url)),
    );
    // The old admin sidebar, the table the shared rows replaced and the old cell are gone for good.
    expect(
      missing.filter(
        (name) => !["AdminSidebar", "RequestsTable", "TokensCell"].includes(name),
      ),
    ).toEqual([]);
  });
});
