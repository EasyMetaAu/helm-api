import { describe, expect, it } from "vitest";
import { accountHighlights } from "./account-highlights";

const defaults = {
  client_policy: null,
  allowed_lanes: null,
  rate_limit: { rpm: null, tpm: null },
  concurrency_limit: null,
  allow_custom_model: false,
  allow_fast_mode: false,
  request_content: { mode: "none" as const, retention_days: null },
};

describe("accountHighlights", () => {
  it("marks nothing for a key that runs on all defaults", () => {
    expect(Object.values(accountHighlights(defaults)).some(Boolean)).toBe(
      false,
    );
  });

  it("marks each setting that differs from the default", () => {
    expect(
      accountHighlights({
        client_policy: { allowed_clients: ["codex_cli"] },
        allowed_lanes: ["work"],
        rate_limit: { rpm: 60, tpm: null },
        concurrency_limit: 2,
        allow_custom_model: true,
        allow_fast_mode: true,
        request_content: { mode: "payload", retention_days: 30 },
      }),
    ).toEqual({
      clients: true,
      lanes: true,
      rateLimit: true,
      concurrency: true,
      customModel: true,
      fastMode: true,
      recording: true,
      retention: true,
    });
  });

  it("treats settings the gateway did not send as defaults", () => {
    expect(
      accountHighlights({
        ...defaults,
        concurrency_limit: undefined,
        request_content: undefined,
      } as never),
    ).toEqual(accountHighlights(defaults));
  });
});
