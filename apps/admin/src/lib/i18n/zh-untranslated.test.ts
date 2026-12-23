// Chinese locales must not ship English leftovers: a zh value identical to its English
// key means the string was never translated (the UI shows English inside a Chinese page).
// Only true identifiers may stay as-is.
import { describe, expect, it } from 'vitest';
import en from '../../locales/en.json';
import zhHans from '../../locales/zh-hans.json';
import zhHant from '../../locales/zh-hant.json';

// Product names, protocol names and unit abbreviations that are the same in Chinese.
// The MCP guide's tabs are the tools' own names.
const ALLOWED_IDENTICAL = new Set([
  'Token',
  'RPM',
  'TPM',
  'MCP',
  'API',
  'OpenAI SDK',
  'AgentCrew',
  'ChatGPT',
  'Claude Code',
  'Codex',
  'JSON',
  'curl',
]);

function untranslated(zh: Record<string, string>): string[] {
  return Object.keys(en).filter(
    (key) => /[A-Za-z]{3,}/.test(key) && !ALLOWED_IDENTICAL.has(key) && zh[key] === key,
  );
}

describe('zh locales have no untranslated English values', () => {
  it('zh-hans', () => {
    expect(untranslated(zhHans as Record<string, string>)).toEqual([]);
  });
  it('zh-hant', () => {
    expect(untranslated(zhHant as Record<string, string>)).toEqual([]);
  });
});
