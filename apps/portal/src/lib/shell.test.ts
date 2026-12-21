import { describe, expect, it } from "vitest";
import { describeError, isPortalNavActive, PORTAL_NAV } from "./shell";

describe("portal navigation", () => {
  it("orders the five items by how often a key holder uses them", () => {
    expect(PORTAL_NAV.map((item) => [item.seg, item.label])).toEqual([
      ["", "Overview"],
      ["requests", "Requests"],
      ["memory", "Memory"],
      ["connect", "Connect"],
      ["account", "My key"],
    ]);
  });

  it("keeps the My key page at /account", () => {
    expect(PORTAL_NAV.find((item) => item.label === "My key")?.seg).toBe(
      "account",
    );
  });

  it("gives every item an icon for the phone tab bar", () => {
    for (const item of PORTAL_NAV)
      expect(item.icon.length, item.label).toBeGreaterThan(10);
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
