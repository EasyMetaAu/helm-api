// The name of the client application the backend recorded for a request (`client_kind`).
// Brands keep their own spelling and need no translation; `Browser` and `Other client` are
// plain words, so the caller passes them through `$t()` (they are listed in
// lib/i18n/extraction-anchors.svelte). `unknown` (a row recorded before the backend kept the
// field) and a missing value have no name: the caller falls back to the API key's name.
const BRANDS: Record<string, string> = {
  claude_code: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  cline: 'Cline',
  roo_code: 'Roo Code',
  continue: 'Continue',
  opencode: 'OpenCode',
  gemini_cli: 'Gemini CLI',
  grok_cli: 'Grok CLI',
  crush: 'Crush',
  openai_sdk: 'OpenAI SDK',
  anthropic_sdk: 'Anthropic SDK',
  curl: 'curl',
  browser: 'Browser',
  other: 'Other client',
};

export function clientKindLabel(kind: string | null | undefined): string | null {
  if (!kind || kind === 'unknown') return null;
  // A kind a newer backend adds still shows (its own id) instead of a blank.
  return BRANDS[kind] ?? kind;
}
