import { describe, expect, it } from "vitest";
import { accountFacts } from "./account-facts";

// Identity translator: the tests read the English source strings.
const tr = (key: string, vars?: Record<string, string | number>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ""));
const count = (n: number) => String(n);

const defaults = {
  client_policy: null,
  allowed_lanes: null,
  rate_limit: { rpm: null, tpm: null },
  concurrency_limit: null,
  allow_custom_model: false,
  allow_fast_mode: false,
  request_content: { mode: "none" as const, retention_days: null },
};

describe("accountFacts", () => {
  it("collapses a key on all defaults into one sentence that names what is default", () => {
    const { rows, sentence } = accountFacts(defaults, tr, count);
    expect(rows).toEqual([]);
    expect(sentence).toBe(
      "At the default: Allowed clients, Available lanes, Choose any model, Fast mode allowed, Rate limit, Concurrency limit",
    );
  });

  it("shows a setting as a row only when it differs from the default", () => {
    const { rows, sentence } = accountFacts(
      {
        ...defaults,
        allowed_lanes: ["work", "economy"],
        rate_limit: { rpm: 60, tpm: null },
        allow_custom_model: true,
      },
      tr,
      count,
    );
    expect(rows).toEqual([
      { id: "lanes", label: "Available lanes", value: "work, economy" },
      { id: "customModel", label: "Choose any model", value: "Yes" },
      { id: "rateLimit", label: "Rate limit", value: "60 RPM" },
    ]);
    expect(sentence).toBe(
      "At the default: Allowed clients, Fast mode allowed, Concurrency limit",
    );
  });

  it("names the allowed clients, and says plainly when none are allowed", () => {
    const some = accountFacts(
      { ...defaults, client_policy: { allowed_clients: ["codex_cli"] } },
      tr,
      count,
    ).rows[0];
    expect(some?.id).toBe("clients");
    expect(some?.value).not.toBe("all");
    const none = accountFacts(
      { ...defaults, client_policy: { allowed_clients: [] } },
      tr,
      count,
    ).rows[0];
    expect(none?.value).toBe("No clients allowed. Contact your administrator.");
  });

  it("has no sentence when every setting is set", () => {
    const all = accountFacts(
      {
        ...defaults,
        client_policy: { allowed_clients: ["codex_cli"] },
        allowed_lanes: ["work"],
        rate_limit: { rpm: 60, tpm: null },
        concurrency_limit: 2,
        allow_custom_model: true,
        allow_fast_mode: true,
      },
      tr,
      count,
    );
    expect(all.rows.map((row) => row.id)).toEqual([
      "clients",
      "lanes",
      "customModel",
      "fastMode",
      "rateLimit",
      "concurrency",
    ]);
    expect(all.sentence).toBeNull();
    expect(all.rows.find((row) => row.id === "concurrency")?.value).toBe("2");
  });
});
