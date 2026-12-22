import { describe, expect, it } from "vitest";
import {
  accessRows,
  accountSearch,
  accountWindow,
  contentText,
  memoryModeText,
  parseAccountQuery,
} from "./account-page";
import type { Me } from "./api/portal";

const tr = (key: string, vars?: Record<string, string | number>) =>
  vars ? key.replace(/\{(\w+)\}/g, (_, name) => String(vars[name])) : key;
const fmt = (n: number) => String(n);

const me = (over: Partial<Me> = {}): Me => ({
  key_prefix: "sk-helm-abc",
  role: "user",
  allowed_lanes: null,
  client_policy: null,
  rate_limit: { rpm: null, tpm: null },
  concurrency_limit: null,
  allow_custom_model: false,
  allow_fast_mode: false,
  request_content: { mode: "none", retention_days: null },
  budget: {
    requests: null,
    tokens: null,
    spend_usd: null,
    window_seconds: null,
    weekly_anchor: null,
    current_cycle: null,
    behavior: "reject",
  },
  memory: {
    mode: "off",
    project_id: null,
    project_name: null,
    thread_source: "header",
  },
  ...over,
});

describe("account query (the view lives in the URL)", () => {
  it("defaults to the top of the page and today", () => {
    expect(parseAccountQuery(new URLSearchParams(""))).toEqual({
      range: "today",
      startDate: undefined,
      endDate: undefined,
      section: "overview",
    });
  });

  it("reads the section, the preset window and a custom day range", () => {
    const q = parseAccountQuery(
      new URLSearchParams(
        "section=usage&range=7d&start=2026-12-01&end=2026-12-03",
      ),
    );
    expect(q.section).toBe("usage");
    expect(q.range).toBe("7d");
    expect(q.startDate).toBe("2026-12-01");
    expect(q.endDate).toBe("2026-12-03");
  });

  it("ignores unknown sections and ranges", () => {
    const q = parseAccountQuery(new URLSearchParams("section=nope&range=5y"));
    expect(q.section).toBe("overview");
    expect(q.range).toBe("today");
  });

  it("writes back only what differs from the default, a custom range replacing the preset", () => {
    expect(accountSearch({ range: "today", section: "overview" })).toBe("");
    expect(accountSearch({ range: "7d", section: "requests" })).toBe(
      "section=requests&range=7d",
    );
    expect(
      accountSearch({
        range: "7d",
        startDate: "2026-12-01",
        endDate: "2026-12-03",
        section: "usage",
      }),
    ).toBe("section=usage&start=2026-12-01&end=2026-12-03");
  });

  it("resolves a window with concrete bounds", () => {
    const now = new Date(2026, 11, 20, 15, 0, 0).getTime();
    const today = accountWindow({ range: "today", section: "usage" }, now);
    expect(today.end).toBe(now);
    expect(new Date(today.start).getHours()).toBe(0);
    expect(accountWindow({ range: "all", section: "usage" }, now)).toEqual({
      start: 0,
      end: now,
    });
  });
});

describe("access rows", () => {
  it("lists every setting, and says plainly when one follows the system default", () => {
    const rows = accessRows(me(), tr, fmt);
    expect(rows.map((r) => r.id)).toEqual([
      "role",
      "lanes",
      "models",
      "fastMode",
      "clients",
      "rateLimit",
      "concurrency",
    ]);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.value]));
    expect(byId.role).toBe("Standard key");
    expect(byId.lanes).toBe("All lanes");
    expect(byId.models).toBe("Only through lanes");
    expect(byId.fastMode).toBe("No");
    expect(byId.clients).toBe("All clients");
    expect(byId.rateLimit).toBe("Follows the system default (no limit)");
    expect(byId.concurrency).toBe("Follows the system default (no limit)");
  });

  it("shows what is set on the key", () => {
    const rows = accessRows(
      me({
        role: "root",
        allowed_lanes: ["fast", "smart"],
        allow_custom_model: true,
        allow_fast_mode: true,
        rate_limit: { rpm: 60, tpm: null },
        concurrency_limit: 4,
        client_policy: {
          allowed_clients: ["claude_cli"],
        } as Me["client_policy"],
      }),
      tr,
      fmt,
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.value]));
    expect(byId.role).toBe("Admin key");
    expect(byId.lanes).toBe("fast, smart");
    expect(byId.models).toBe("Can use any model directly");
    expect(byId.fastMode).toBe("Yes");
    expect(byId.rateLimit).toBe("60 RPM");
    expect(byId.concurrency).toBe("4");
    expect(byId.clients).not.toBe("All clients");
  });

  it("says none when no lane or client is allowed", () => {
    const byId = Object.fromEntries(
      accessRows(
        me({
          allowed_lanes: [],
          client_policy: { allowed_clients: [] } as Me["client_policy"],
        }),
        tr,
        fmt,
      ).map((r) => [r.id, r.value]),
    );
    expect(byId.lanes).toBe("None");
    expect(byId.clients).toBe(
      "No clients allowed. Contact your administrator.",
    );
  });
});

describe("content and memory words", () => {
  it("names the memory mode in plain words", () => {
    expect(memoryModeText("off", tr)).toBe("Not turned on");
    expect(memoryModeText("observe", tr)).toBe("Records only");
    expect(memoryModeText("inject", tr)).toBe(
      "Records and brings it into chats",
    );
  });

  it("names what is stored of each request and for how long", () => {
    expect(contentText({ mode: "none", retention_days: null }, tr)).toBe(
      "Metadata only",
    );
    expect(contentText({ mode: "session", retention_days: 30 }, tr)).toBe(
      "Session transcripts · Kept 30 days",
    );
    expect(contentText({ mode: "payload", retention_days: null }, tr)).toBe(
      "Full requests and responses",
    );
  });
});
