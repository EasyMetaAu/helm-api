import { describe, expect, it } from "vitest";
import {
  errorText,
  isNetworkFailure,
  NETWORK_ERROR_MESSAGE,
} from "./network-error";

const translate = (key: string) => `T:${key}`;

describe("isNetworkFailure", () => {
  it.each([
    new TypeError("Failed to fetch"),
    new TypeError("NetworkError when attempting to fetch resource."),
    new TypeError("Load failed"),
    new TypeError("network error"),
    new TypeError("fetch failed"),
    new DOMException("The operation was aborted.", "AbortError"),
    new DOMException("signal timed out", "TimeoutError"),
  ])("treats %s as a connection problem", (error) => {
    expect(isNetworkFailure(error)).toBe(true);
  });

  it.each([
    new Error("portal api 500"),
    new Error("Key name already exists"),
    new TypeError("x is not a function"),
    "Failed to fetch",
    null,
    undefined,
  ])("does not rewrite %s", (error) => {
    expect(isNetworkFailure(error)).toBe(false);
  });
});

describe("errorText", () => {
  it("shows a plain, translated message for network failures instead of the browser text", () => {
    expect(
      errorText(new TypeError("Failed to fetch"), "Failed to save", translate),
    ).toBe(`T:${NETWORK_ERROR_MESSAGE}`);
  });

  it("keeps the message the server provided", () => {
    expect(
      errorText(
        new Error("Key name already exists"),
        "Failed to save",
        translate,
      ),
    ).toBe("Key name already exists");
  });

  it("falls back to the caller text for non-errors", () => {
    expect(errorText("boom", "Failed to save", translate)).toBe(
      "Failed to save",
    );
  });
});

describe("errorText for the gateway's own status messages", () => {
  // The portal client builds these from the HTTP status; they are for developers, not for
  // the person reading the page, so the caller's plain sentence is shown instead.
  it.each([
    "portal api 500",
    "portal api 503",
    "mcp 502",
    "unauthorized",
    "no api key",
    "memory not enabled",
  ])("shows the caller text instead of %s", (message) => {
    expect(errorText(new Error(message), "Failed to save", translate)).toBe(
      "Failed to save",
    );
  });

  it("still shows a sentence the server wrote for the person", () => {
    expect(
      errorText(new Error("Project name is too long."), "Failed", translate),
    ).toBe("Project name is too long.");
  });
});
