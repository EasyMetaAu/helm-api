import { describe, expect, it } from "vitest";
import {
  buildPortalCrumbs,
  describeError,
  isPortalNavActive,
  PORTAL_NAV,
  PORTAL_NAV_GROUPS,
  PORTAL_SIDEBAR_STORAGE_KEY,
  PORTAL_TAB_SEGS,
} from "./shell";

const identity = (key: string) => key;

describe("portal navigation", () => {
  it("groups the modules like the admin sidebar: Overview alone, Use, Settings", () => {
    expect(
      PORTAL_NAV_GROUPS.map((group) => [
        group.label,
        group.items.map((item) => item.label),
      ]),
    ).toEqual([
      [null, ["Overview"]],
      ["Use", ["Requests", "Memory"]],
      ["Settings", ["Connect a client", "My key"]],
    ]);
  });

  it("orders the five items by how often a key holder uses them", () => {
    expect(PORTAL_NAV.map((item) => [item.seg, item.label])).toEqual([
      ["", "Overview"],
      ["requests", "Requests"],
      ["memory", "Memory"],
      ["connect", "Connect a client"],
      ["account", "My key"],
    ]);
  });

  it("keeps the My key page at /account", () => {
    expect(PORTAL_NAV.find((item) => item.label === "My key")?.seg).toBe(
      "account",
    );
  });

  it("gives every item an icon and a plain-words description for the tooltip", () => {
    for (const item of PORTAL_NAV) {
      expect(item.icon.length, item.label).toBeGreaterThan(10);
      expect(item.desc.length, item.label).toBeGreaterThan(5);
    }
  });

  it("pins four tabs on the phone; the fifth tab is More", () => {
    expect(PORTAL_TAB_SEGS).toEqual(["", "requests", "memory", "connect"]);
    for (const seg of PORTAL_TAB_SEGS) {
      expect(PORTAL_NAV.some((item) => item.seg === seg)).toBe(true);
    }
  });

  it("remembers the sidebar under its own storage key, not the admin's", () => {
    expect(PORTAL_SIDEBAR_STORAGE_KEY).toBe("helm_portal_sidebar");
  });

  it("matches a module on its page and the pages below it; overview only at the root", () => {
    expect(isPortalNavActive("/portal/", "/portal", "")).toBe(true);
    expect(isPortalNavActive("/portal", "/portal", "")).toBe(true);
    expect(isPortalNavActive("/portal/requests", "/portal", "")).toBe(false);
    expect(
      isPortalNavActive("/portal/requests/abc", "/portal", "requests"),
    ).toBe(true);
    expect(isPortalNavActive("/portal/memory", "/portal", "requests")).toBe(
      false,
    );
  });
});

describe("portal breadcrumbs", () => {
  const base = "/portal";

  it("shows nothing on a list page", () => {
    expect(
      buildPortalCrumbs({
        routeId: "/requests",
        from: null,
        base,
        t: identity,
      }),
    ).toEqual([]);
    expect(
      buildPortalCrumbs({ routeId: "/", from: null, base, t: identity }),
    ).toEqual([]);
  });

  it("shows Requests > Request details on a request, linking back to the plain list", () => {
    expect(
      buildPortalCrumbs({
        routeId: "/requests/[traceId]",
        from: null,
        base,
        t: identity,
      }),
    ).toEqual([
      { label: "Requests", href: "/portal/requests", testid: "back-to-requests" },
      { label: "Request details" },
    ]);
  });

  it("sends the parent crumb back to the exact filtered list the request was opened from", () => {
    const from = "/portal/requests?range=7d&status=error";
    const crumbs = buildPortalCrumbs({
      routeId: "/requests/[traceId]",
      from,
      base,
      t: identity,
    });
    expect(crumbs[0]).toEqual({
      label: "Requests",
      href: from,
      testid: "back-to-requests",
    });
  });

  it("ignores a from that is not the portal request list", () => {
    const crumbs = buildPortalCrumbs({
      routeId: "/requests/[traceId]",
      from: "https://evil.example/portal/requests",
      base,
      t: identity,
    });
    expect(crumbs[0]?.href).toBe("/portal/requests");
  });

  it("translates both crumbs", () => {
    const crumbs = buildPortalCrumbs({
      routeId: "/requests/[traceId]",
      from: null,
      base,
      t: (key) => `<${key}>`,
    });
    expect(crumbs.map((crumb) => crumb.label)).toEqual([
      "<Requests>",
      "<Request details>",
    ]);
  });
});

describe("portal describeError", () => {
  const base = "/portal";

  it("names a missing request in plain words and links back to Requests", () => {
    expect(
      describeError({ status: 404, pathname: "/portal/requests/x", base }),
    ).toEqual({
      title: "Page not found",
      message:
        "We could not find this request. It may have expired, or the link may be wrong.",
      module: { label: "Requests", href: "/portal/requests" },
    });
  });

  it("uses a generic message for other pages and no module for unknown paths", () => {
    const missing = describeError({
      status: 404,
      pathname: "/portal/zzz",
      base,
    });
    expect(missing.message).toBe(
      "We could not find this page. The link may be wrong.",
    );
    expect(missing.module).toBeNull();
  });

  it("reports other failures without technical wording", () => {
    const failed = describeError({
      status: 500,
      pathname: "/portal/account",
      base,
    });
    expect(failed.title).toBe("Something went wrong");
    expect(failed.module).toEqual({ label: "My key", href: "/portal/account" });
  });
});
