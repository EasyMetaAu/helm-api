// The "share with a teammate" note: everything a colleague needs in one paste — the full
// key, where to sign in (the portal), and the two base-URL rules. The key is passed in by
// the caller from its transient reveal state; nothing here stores or logs it.

import type { Tr } from './key-caps.js';

/** The key-holder portal: the gateway origin plus `/portal/`. */
export function portalUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/portal/`;
}

export function buildShareBlock(input: { plaintext: string; origin: string }, tr: Tr): string {
  const origin = input.origin.replace(/\/+$/, '');
  return [
    tr('Your Helm API key: {key}', { key: input.plaintext }),
    tr('Sign in and see your usage here: {url}', { url: portalUrl(origin) }),
    '',
    tr('To connect a tool:'),
    tr('1. Open the portal, choose Connect and pick your tool for ready-made steps.'),
    tr('2. Claude Code: ANTHROPIC_BASE_URL={url} (no /v1)', { url: origin }),
    tr('3. Codex and OpenAI-style tools: base URL {url}', { url: `${origin}/v1` }),
    tr('Use the key above as the API key. Keep it private.'),
  ].join('\n');
}
