// The Connect page's pure parts: which client and shell are chosen (kept in the URL so a
// refresh and a copied link restore them), the setup text for each shell, and which
// lanes the key may pick. No browser or SvelteKit imports, so it runs under plain vitest.

/** The id the page and the connection test use; the URL spells two of them out in full. */
export type ConnectClient = "claude" | "codex" | "sdk" | "mcp";
/** `unix` = macOS / Linux (bash, zsh); `windows` = PowerShell. */
export type ConnectOs = "unix" | "windows";

const URL_CLIENT: Record<ConnectClient, string> = {
  claude: "claude-code",
  codex: "codex",
  sdk: "openai-sdk",
  mcp: "mcp",
};
export const DEFAULT_CLIENT: ConnectClient = "claude";

export function detectOs(userAgent: string): ConnectOs {
  return /windows/i.test(userAgent) ? "windows" : "unix";
}

export function parseConnectQuery(
  sp: URLSearchParams,
  userAgent: string,
): { client: ConnectClient; os: ConnectOs } {
  const clientParam = sp.get("client");
  const client =
    (Object.keys(URL_CLIENT) as ConnectClient[]).find(
      (id) => URL_CLIENT[id] === clientParam,
    ) ?? DEFAULT_CLIENT;
  const osParam = sp.get("os");
  const os =
    osParam === "unix" || osParam === "windows"
      ? osParam
      : detectOs(userAgent);
  return { client, os };
}

/** `os` is null until the visitor picks a shell; then it is written so a copied link keeps it. */
export function connectSearch(query: {
  client: ConnectClient;
  os: ConnectOs | null;
}): string {
  const qs = new URLSearchParams();
  if (query.client !== DEFAULT_CLIENT) qs.set("client", URL_CLIENT[query.client]);
  if (query.os) qs.set("os", query.os);
  return qs.toString();
}

function shellLiteral(os: ConnectOs, value: string): string {
  // Single quotes in both shells; each escapes its own quote differently.
  return os === "windows"
    ? "'" + value.replaceAll("'", "''") + "'"
    : "'" + value.replaceAll("'", "'\\''") + "'";
}

/** One environment variable set to a double-quoted value (the key placeholder, a URL). */
function setEnv(os: ConnectOs, name: string, quoted: string): string {
  return os === "windows" ? `$env:${name}=${quoted}` : `export ${name}=${quoted}`;
}

export interface SnippetInput {
  baseUrl: string;
  /** Written as given; the page swaps the `<KEY>` placeholder for the real or masked key. */
  key: string;
  model: string;
}

export function buildClaudeSnippet(os: ConnectOs, input: SnippetInput): string {
  return `# 1) Set these environment variables
${setEnv(os, "ANTHROPIC_BASE_URL", `"${input.baseUrl}"`)}
${setEnv(os, "ANTHROPIC_API_KEY", `"${input.key}"`)}
${setEnv(os, "ANTHROPIC_MODEL", shellLiteral(os, input.model))}

# 2) Start Claude Code — it now routes through Helm
claude`;
}

export function buildCodexSnippet(os: ConnectOs, input: SnippetInput): string {
  return `# 1) Add this provider to ~/.codex/config.toml
[model_providers.helm]
base_url = "${input.baseUrl}"
wire_api = "responses"
env_key = "HELM_API_KEY"

[profiles.helm]
model_provider = "helm"
model = ${JSON.stringify(input.model)}

# 2) Set the key in your shell, then run codex
${setEnv(os, "HELM_API_KEY", `"${input.key}"`)}
codex --profile helm`;
}

/** The value of the lane picker's "type your own" entry. */
export const CUSTOM_LANE = "__custom__";
export const AUTO_LANE = "auto";

/**
 * What the lane picker lists besides `auto`: the key's allowed lanes, and whether a typed
 * name can work. A key that may use any lane has no list to show, and a key that could
 * not be read keeps free text, so nobody is locked out of a lane they are allowed.
 */
export function laneChoices(
  me: { allowed_lanes: string[] | null; allow_custom_model: boolean } | null,
): { lanes: string[]; custom: boolean } {
  if (me === null || me.allowed_lanes === null)
    return { lanes: [], custom: true };
  return {
    lanes: me.allowed_lanes.filter((lane) => lane !== AUTO_LANE),
    custom: me.allow_custom_model,
  };
}
