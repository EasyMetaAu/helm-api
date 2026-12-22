import { describe, expect, it } from "vitest";
import { clientKindIcon, clientKindLabel } from "./client-kind";

const tr = (key: string) => `«${key}»`;

describe("clientKindLabel", () => {
  it("names the known tools by their product name", () => {
    expect(clientKindLabel("claude_code", tr)).toBe("Claude Code");
    expect(clientKindLabel("codex", tr)).toBe("Codex");
    expect(clientKindLabel("openai_sdk", tr)).toBe("OpenAI SDK");
    expect(clientKindLabel("gemini_cli", tr)).toBe("Gemini CLI");
  });

  it("translates the two generic kinds", () => {
    expect(clientKindLabel("browser", tr)).toBe("«Browser»");
    expect(clientKindLabel("other", tr)).toBe("«Other client»");
  });

  it("says nothing when the client is not known", () => {
    for (const kind of ["unknown", "", null, undefined]) {
      expect(clientKindLabel(kind, tr)).toBeNull();
    }
  });

  it("shows a kind this build has not heard of as its raw id, never as nothing", () => {
    expect(clientKindLabel("brand_new_tool", tr)).toBe("brand_new_tool");
  });
});

describe("clientKindIcon", () => {
  it("passes the recorded kind to the icon lookup", () => {
    expect(clientKindIcon("claude_code")).toBe("claude_code");
  });

  it("gives no icon name when the client is not known", () => {
    expect(clientKindIcon("unknown")).toBeNull();
    expect(clientKindIcon(null)).toBeNull();
    expect(clientKindIcon(undefined)).toBeNull();
  });
});
