// The client application a request came from, as the gateway records it (`client_kind`).
// The field is telemetry only and optional: older rows and older gateways have none, and the
// gateway itself says `unknown` when it could not tell. Nothing is guessed here: an unknown
// client shows no client at all rather than a made-up one.
type Tr = (key: string) => string;

// Product names are proper nouns and stay as they are in every language.
const PRODUCT_NAMES: Record<string, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  cline: "Cline",
  roo_code: "Roo Code",
  continue: "Continue",
  opencode: "OpenCode",
  gemini_cli: "Gemini CLI",
  grok_cli: "Grok CLI",
  crush: "Crush",
  openai_sdk: "OpenAI SDK",
  anthropic_sdk: "Anthropic SDK",
  curl: "curl",
};

function isKnown(kind: string | null | undefined): kind is string {
  return Boolean(kind) && kind !== "unknown";
}

/** The name to show for a recorded client, or null when the client is not known. */
export function clientKindLabel(
  kind: string | null | undefined,
  tr: Tr,
): string | null {
  if (!isKnown(kind)) return null;
  const product = PRODUCT_NAMES[kind];
  if (product) return product;
  if (kind === "browser") return tr("Browser");
  if (kind === "other") return tr("Other client");
  return kind;
}

/** The id to hand to the client icon lookup, or null when the client is not known. */
export function clientKindIcon(kind: string | null | undefined): string | null {
  return isKnown(kind) ? kind : null;
}
