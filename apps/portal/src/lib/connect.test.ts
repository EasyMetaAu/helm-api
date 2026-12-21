import { describe, expect, it } from "vitest";
import {
  buildClaudeSnippet,
  buildCodexSnippet,
  connectSearch,
  detectOs,
  laneChoices,
  parseConnectQuery,
  CUSTOM_LANE,
} from "./connect";

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36";
const WIN_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130";

describe("detectOs", () => {
  it("picks Windows from the user agent and treats everything else as macOS / Linux", () => {
    expect(detectOs(WIN_UA)).toBe("windows");
    expect(detectOs(MAC_UA)).toBe("unix");
    expect(detectOs(LINUX_UA)).toBe("unix");
    expect(detectOs("")).toBe("unix");
  });
});

describe("parseConnectQuery", () => {
  it("defaults to Claude Code and the system the browser reports", () => {
    expect(parseConnectQuery(new URLSearchParams(""), WIN_UA)).toEqual({
      client: "claude",
      os: "windows",
    });
    expect(parseConnectQuery(new URLSearchParams(""), MAC_UA)).toEqual({
      client: "claude",
      os: "unix",
    });
  });

  it("reads the client and system from the URL, which win over the browser", () => {
    expect(
      parseConnectQuery(new URLSearchParams("client=codex&os=windows"), MAC_UA),
    ).toEqual({ client: "codex", os: "windows" });
    expect(
      parseConnectQuery(
        new URLSearchParams("client=openai-sdk&os=unix"),
        WIN_UA,
      ),
    ).toEqual({ client: "sdk", os: "unix" });
    expect(
      parseConnectQuery(new URLSearchParams("client=mcp"), MAC_UA).client,
    ).toBe("mcp");
  });

  it("ignores values it does not know", () => {
    expect(
      parseConnectQuery(new URLSearchParams("client=vim&os=beos"), MAC_UA),
    ).toEqual({ client: "claude", os: "unix" });
  });
});

describe("connectSearch", () => {
  it("writes nothing for the defaults and only what the user chose otherwise", () => {
    expect(connectSearch({ client: "claude", os: null })).toBe("");
    expect(connectSearch({ client: "codex", os: null })).toBe("client=codex");
    expect(connectSearch({ client: "sdk", os: "windows" })).toBe(
      "client=openai-sdk&os=windows",
    );
    expect(connectSearch({ client: "claude", os: "unix" })).toBe("os=unix");
  });
});

describe("environment-variable snippets", () => {
  const input = {
    baseUrl: "https://helm.test",
    key: "<KEY>",
    model: "work",
  };

  it("uses export on macOS / Linux", () => {
    const text = buildClaudeSnippet("unix", input);
    expect(text).toContain('export ANTHROPIC_BASE_URL="https://helm.test"');
    expect(text).toContain('export ANTHROPIC_API_KEY="<KEY>"');
    expect(text).toContain("export ANTHROPIC_MODEL='work'");
    expect(text).not.toContain("$env:");
  });

  it("uses $env: on Windows PowerShell", () => {
    const text = buildClaudeSnippet("windows", input);
    expect(text).toContain('$env:ANTHROPIC_BASE_URL="https://helm.test"');
    expect(text).toContain('$env:ANTHROPIC_API_KEY="<KEY>"');
    expect(text).toContain("$env:ANTHROPIC_MODEL='work'");
    expect(text).not.toContain("export ");
  });

  it("quotes a model name with an apostrophe for each shell", () => {
    expect(buildClaudeSnippet("unix", { ...input, model: "a'b" })).toContain(
      "ANTHROPIC_MODEL='a'\\''b'",
    );
    expect(
      buildClaudeSnippet("windows", { ...input, model: "a'b" }),
    ).toContain("$env:ANTHROPIC_MODEL='a''b'");
  });

  it("switches the key line of the Codex setup and leaves the config file alone", () => {
    const withV1 = { ...input, baseUrl: "https://helm.test/v1" };
    const unix = buildCodexSnippet("unix", withV1);
    const windows = buildCodexSnippet("windows", withV1);
    expect(unix).toContain('export HELM_API_KEY="<KEY>"');
    expect(windows).toContain('$env:HELM_API_KEY="<KEY>"');
    for (const text of [unix, windows]) {
      expect(text).toContain('base_url = "https://helm.test/v1"');
      expect(text).toContain('wire_api = "responses"');
      expect(text).toContain('model = "work"');
      expect(text).toContain("codex --profile helm");
    }
  });
});

describe("laneChoices", () => {
  it("offers the key's allowed lanes, and a custom entry only when a custom name can work", () => {
    expect(
      laneChoices({
        allowed_lanes: ["work", "cheap"],
        allow_custom_model: false,
      }),
    ).toEqual({ lanes: ["work", "cheap"], custom: false });
    expect(
      laneChoices({ allowed_lanes: ["work"], allow_custom_model: true }),
    ).toEqual({ lanes: ["work"], custom: true });
  });

  it("keeps free text for a key that may use any lane, and when the key could not be read", () => {
    expect(
      laneChoices({ allowed_lanes: null, allow_custom_model: false }),
    ).toEqual({ lanes: [], custom: true });
    expect(laneChoices(null)).toEqual({ lanes: [], custom: true });
  });

  it("never lists auto twice", () => {
    expect(
      laneChoices({
        allowed_lanes: ["auto", "work"],
        allow_custom_model: false,
      }).lanes,
    ).toEqual(["work"]);
  });

  it("has one stable value for the custom entry", () => {
    expect(CUSTOM_LANE).toBe("__custom__");
  });
});
