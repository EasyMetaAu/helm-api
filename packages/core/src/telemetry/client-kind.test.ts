import { ClientKindSchema } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { classifyClient } from "../index.js";

describe("classifyClient", () => {
  it.each([
    ["claude-cli/2.1.319 (external, cli)", "claude_code"],
    ["claude-cli/2.1.295 (external, sdk-cli)", "claude_code"],
    ["claude-code/2.1.319", "claude_code"],
    ["codex_cli_rs/0.167.0 (linux; x86_64)", "codex"],
    ["codex-tui/0.159.0 (Mac OS 26.6.2; arm64) xterm-256color", "codex"],
    ["Codex Desktop/0.162.0-alpha.17.2 (Mac OS 26.6.2; arm64)", "codex"],
    ["grok-shell/1.0.77 (macos; aarch64)", "grok_cli"],
    [
      "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Cursor/0.45.11 Chrome/128.0.0.0 Electron/32.2.6 Safari/537.36",
      "cursor",
    ],
    ["Cline/3.35.0", "cline"],
    ["Roo-Code/3.28.0", "roo_code"],
    ["Continue/1.2.0", "continue"],
    ["opencode/1.1.4", "opencode"],
    // OpenCode App.useragent now includes channel, version and application name.
    ["opencode/latest/1.4.1/opencode", "opencode"],
    ["opencode/unknown/unknown/opencode", "opencode"],
    ["codex_vscode/0.4.12 (Mac OS 15.6; arm64)", "codex"],
    ["GeminiCLI/0.20.2/gemini-2.5-pro (darwin; arm64; cli)", "gemini_cli"],
    ["crush/1.0", "crush"],
    ["OpenAI/JS 7.33.0", "openai_sdk"],
    ["OpenAI/Python 1.57.4", "openai_sdk"],
    ["openai-go/1.12.0", "openai_sdk"],
    ["Anthropic/JS 0.61.0", "anthropic_sdk"],
    ["Anthropic/Python 0.49.0", "anthropic_sdk"],
    ["curl/8.7.1", "curl"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0", "browser"],
    ["OpenAI/JS 4.86.1 Cline/3.6.0", "cline"],
    ["Anthropic/JS 0.61.0 claude-cli/2.1.319 (external, cli)", "claude_code"],
    ["not-cursor/1.0 mycline/2.0", "other"],
    ["python-requests/2.32.3", "other"],
    ["openai-proxy/1.0", "other"],
    ["Anthropic/JSON-client", "other"],
    ["", "unknown"],
    ["   ", "unknown"],
    [undefined, "unknown"],
  ] as const)("maps %s to %s", (ua, kind) => {
    expect(classifyClient(ua)).toBe(kind);
    expect(ClientKindSchema.parse(kind)).toBe(kind);
  });

  it("uses the Codex-specific client version header without assuming a generic version is Codex", () => {
    expect(classifyClient("OpenAI/JS 7.33.0", { "X-Codex-Client-Version": "0.167.0" })).toBe(
      "codex",
    );
    expect(classifyClient(undefined, new Headers({ version: "0.167.0" }))).toBe("unknown");
    expect(classifyClient(undefined, { "x-codex-client-version": "" })).toBe("unknown");
  });

  it("recognizes Codex originators ahead of SDKs but respects explicit app names", () => {
    const headers = new Headers({ Originator: "codex_cli_rs" });
    expect(classifyClient(undefined, headers)).toBe("codex");
    expect(classifyClient("OpenAI/JS 7.33.0", headers)).toBe("codex");
    expect(classifyClient("Cline/3.35.0", headers)).toBe("cline");
    expect(classifyClient(undefined, { originator: "not-codex_cli_rs" })).toBe("unknown");
    expect(classifyClient(undefined, { "x-app": "cli" })).toBe("unknown");
  });
});
