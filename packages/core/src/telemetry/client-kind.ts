import { type ClientKind, classifyClient as classifyPolicyClient } from "@helm/shared";

// Match product tokens, including embedded Electron products. A named app
// commonly includes its underlying HTTP library or browser in the same UA.
const apps: readonly [RegExp, ClientKind][] = [
  [/(?:^| )claude-(?:cli|code)\/\d/i, "claude_code"],
  [/(?:^| )codex[_-](?:vscode|cli)\/\d/i, "codex"],
  [/(?:^| )cursor(?:-agent)?\/\d/i, "cursor"],
  [/(?:^| )cline\/\d/i, "cline"],
  [/(?:^| )roo[-_ ]?code\/\d/i, "roo_code"],
  [/(?:^| )continue\/\d/i, "continue"],
  [/(?:^| )opencode\/\S+/i, "opencode"],
  [/(?:^| )gemini-?cli(?:-[\w-]+)?\/\d/i, "gemini_cli"],
  [/(?:^| )crush\/\d/i, "crush"],
];

/** Best-effort inbound telemetry only. Never use this to authorize or route. */
export function classifyClient(
  userAgent: string | undefined,
  headers?: Headers | Readonly<Record<string, string | undefined>>,
): ClientKind {
  const ua = userAgent?.trim() ?? "";
  switch (classifyPolicyClient(ua)) {
    case "claude_cli":
      return "claude_code";
    case "codex_app":
    case "codex_cli":
      return "codex";
    case "grok_cli":
      return "grok_cli";
    case "claude_desktop":
      return "other";
  }
  for (const [pattern, kind] of apps) if (pattern.test(ua)) return kind;

  // Generic version, x-app: cli and Stainless headers alone are ambiguous.
  if (headers) {
    const header = (name: string) => {
      if (headers instanceof Headers) return headers.get(name);
      const key = Object.keys(headers).find((key) => key.toLowerCase() === name);
      return key ? headers[key] : undefined;
    };
    const originator = header("originator")?.trim();
    if (
      originator &&
      /^(?:codex_cli_rs|codex-tui|codex_exec|codex_desktop|codex_vscode)$/i.test(originator)
    )
      return "codex";
    if (header("x-codex-client-version")?.trim()) return "codex";
  }
  if (!ua) return "unknown";
  const sdk =
    /(?:^| )(openai|anthropic)(?:-(?:node|python|java|go|ruby|dotnet|sdk))?\/(?:\d|(?:js|python|java|go|ruby|dotnet)\b)/i.exec(
      ua,
    );
  if (sdk) return sdk[1]?.toLowerCase() === "openai" ? "openai_sdk" : "anthropic_sdk";
  if (/(?:^| )curl\/\d/i.test(ua)) return "curl";
  if (/^Mozilla\/\d/i.test(ua)) return "browser";
  return "other";
}
