// Brand logos for providers and clients, drawn from `@lobehub/icons-static-svg` (MIT; the logos
// themselves belong to their owners and are used only to name the product they stand for).
// Only the files listed here are imported, so only those reach the bundle. Nothing is
// hot-linked. An id with no logo gets a monogram, never a broken image.
//
//   providerIcon('openai-codex')  → { src, monogram: 'O', label: 'openai-codex' }
//   clientIcon('claude_cli')      → the Claude Code logo
//
// `<BrandIcon>` draws the result on a small white disc with a 1px ring, so logos drawn in
// different styles read as one size.
import anthropic from '@lobehub/icons-static-svg/icons/claude-color.svg';
import bailian from '@lobehub/icons-static-svg/icons/bailian-color.svg';
import claudeCode from '@lobehub/icons-static-svg/icons/claudecode-color.svg';
import cline from '@lobehub/icons-static-svg/icons/cline.svg';
import codex from '@lobehub/icons-static-svg/icons/codex-color.svg';
import cursor from '@lobehub/icons-static-svg/icons/cursor.svg';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg';
import doubao from '@lobehub/icons-static-svg/icons/doubao-color.svg';
import gemini from '@lobehub/icons-static-svg/icons/gemini-color.svg';
import geminiCli from '@lobehub/icons-static-svg/icons/geminicli-color.svg';
import grok from '@lobehub/icons-static-svg/icons/grok.svg';
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg';
import minimax from '@lobehub/icons-static-svg/icons/minimax-color.svg';
import mistral from '@lobehub/icons-static-svg/icons/mistral-color.svg';
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg';
import openai from '@lobehub/icons-static-svg/icons/openai.svg';
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg';
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg';
import qwen from '@lobehub/icons-static-svg/icons/qwen-color.svg';
import rooCode from '@lobehub/icons-static-svg/icons/roocode.svg';
import zenmux from '@lobehub/icons-static-svg/icons/zenmux.svg';
import zhipu from '@lobehub/icons-static-svg/icons/zhipu-color.svg';

export interface BrandIconData {
  /** URL of the logo, or null when there is none (draw `monogram`). */
  src: string | null;
  /** One capital letter for the fallback disc, `?` when there is no name at all. */
  monogram: string;
  /** The id or name as given (for a tooltip). */
  label: string;
  /** `client`: no logo and no name to take a letter from; draw the neutral client glyph. */
  glyph?: 'client';
}

/** A client we cannot name (`other`, `unknown`, nothing recorded): a neutral glyph, not a `?`. */
function genericClient(label: string): BrandIconData {
  return { src: null, monogram: '', label, glyph: 'client' };
}

const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '');

// Provider ids Helm ships (config/providers.yaml and the OAuth providers) and the common
// vendor names. A derived id ("zenmux-vertex", "deepseek-responses", "anthropic-api") falls
// back to its first word, so the family shares one logo.
const PROVIDERS: Record<string, string> = {
  anthropic: anthropic,
  claude: anthropic,
  openai: openai,
  openaicodex: codex,
  codex: codex,
  deepseek: deepseek,
  google: gemini,
  gemini: gemini,
  zenmux: zenmux,
  openrouter: openrouter,
  minimax: minimax,
  bailian: bailian,
  qwen: qwen,
  alibaba: bailian,
  ark: doubao,
  doubao: doubao,
  kimi: kimi,
  moonshot: kimi,
  zhipu: zhipu,
  glm: zhipu,
  xai: grok,
  grok: grok,
  mistral: mistral,
  ollama: ollama,
};

// Clients: the ids of the key client policy, the `client_kind` values the backend records per
// request (`claude_code`, `gemini_cli`, `anthropic_sdk`, ...), and the names people give them.
// `curl`, `browser`, `continue` and `crush` have no brand mark here: they draw a monogram;
// `other` / `unknown` (and no name at all) the neutral client glyph.
const CLIENTS: Record<string, string> = {
  geminicli: geminiCli,
  roocode: rooCode,
  anthropicsdk: anthropic,
  openaisdk: openai,
  claudecli: claudeCode,
  claudecode: claudeCode,
  claudedesktop: anthropic,
  claude: claudeCode,
  codexcli: codex,
  codexapp: codex,
  codex: codex,
  grokcli: grok,
  grok: grok,
  cursor: cursor,
  cline: cline,
  opencode: opencode,
};

function monogramOf(name: string): string {
  const first = name.match(/[a-z0-9]/i)?.[0];
  return first ? first.toUpperCase() : '?';
}

function fallback(name: string | null | undefined): BrandIconData {
  const label = name?.trim() ?? '';
  return { src: null, monogram: label ? monogramOf(label) : '?', label };
}

export function providerIcon(id: string | null | undefined): BrandIconData {
  const label = id?.trim() ?? '';
  if (!label) return fallback(null);
  const whole = norm(label);
  const word = norm(label.split(/[-_/\s:]/)[0] ?? '');
  const src = PROVIDERS[whole] ?? PROVIDERS[word];
  return src ? { src, monogram: monogramOf(label), label } : fallback(label);
}

/**
 * The logo of a client, from its id (`claude_cli`) or a name a person gave it ("Claude Code",
 * a key called "codex laptop"). A name that mentions a known client uses that client's logo.
 *
 * Callers pass the recorded `client_kind` when it is set and not `unknown` (see
 * `clientIconName`), and fall back to the API key's name as a stand-in for old rows.
 */
export function clientIcon(name: string | null | undefined): BrandIconData {
  const label = name?.trim() ?? '';
  // No letter or digit to draw (`—` stands in for a key with no prefix): the neutral glyph.
  if (!/[a-z0-9]/i.test(label)) return genericClient(label);
  const whole = norm(label);
  // The recorded kinds that mean "we could not tell": the neutral glyph, never a `?`.
  if (whole === 'other' || whole === 'unknown') return genericClient(label);
  const exact = CLIENTS[whole];
  if (exact) return { src: exact, monogram: monogramOf(label), label };
  // A name that mentions a known client as whole words: "claude code laptop" → Claude Code.
  // Two-word names are tried first, so "claude code" wins over "claude".
  const words = label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const pairs = words.slice(1).map((word, i) => `${words[i]}${word}`);
  const hit = [...pairs, ...words].find((candidate) => CLIENTS[candidate] !== undefined);
  return hit
    ? { src: CLIENTS[hit] as string, monogram: monogramOf(label), label }
    : fallback(label);
}

/**
 * What to hand `clientIcon` for one request: the recorded `client_kind` when it is set and not
 * `unknown` (a row from before the backend recorded it reads `unknown`), else `fallbackName`,
 * the API key's name that stood in for the client until then.
 */
export function clientIconName(
  clientKind: string | null | undefined,
  fallbackName: string | null | undefined,
): string | null | undefined {
  const kind = clientKind?.trim();
  return kind && kind !== 'unknown' && kind !== 'other' ? kind : fallbackName;
}
