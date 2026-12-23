import { describe, expect, it } from 'vitest';

import en from '../../locales/en.json';
import es from '../../locales/es.json';
import ja from '../../locales/ja.json';
import ko from '../../locales/ko.json';
import pt from '../../locales/pt.json';
import zhHans from '../../locales/zh-hans.json';
import zhHant from '../../locales/zh-hant.json';

// ConnectMcpDialog (Memory page) ships localized prose around literal copy-paste
// snippets. These are static `$t('…')` calls so the extractor sees them — but a
// missing translation still silently falls back to English (the exact regression
// the Memory nav subtitle hit). Guard every translatable string.
const mcpKeys = [
  'Connect via MCP',
  'Let ChatGPT, Claude Code and other tools look up and save the memory kept here.',
  'Server address',
  'Terminal command',
  'Config file',
  'Can’t connect?',
  'The address always ends in /mcp and has no /v1 in it. Your key is sent in the Authorization header.',
  'If the address answers “not found”, turn on memory.mcp.enabled in the gateway settings. ChatGPT also needs memory.mcp.oauth.enabled.',
  'Run this once in a terminal. It adds Helm memory to Claude Code and signs in with your key.',
  'Or add it to a .mcp.json file. Most tools that support MCP read the same entry.',
  'Codex reaches Helm through a small helper. Add this to ~/.codex/config.toml.',
  'Check that the address and key work. The reply lists what the memory can do.',
  // ChatGPT OAuth walkthrough: one action per numbered step.
  'ChatGPT signs in through a Helm login page, so your key never goes into ChatGPT itself.',
  'Copy the server address.',
  'In ChatGPT, open Settings → Connectors and add a custom connector. You may need to turn on developer mode first.',
  'Paste the address as the server URL and choose OAuth to sign in.',
  'Enter any client ID, for example helm-mcp. Leave the client secret empty and set the token method to none. Leave the other fields empty; Helm fills them in.',
  'Save. ChatGPT opens a Helm login page: paste a Helm key there to allow the connection.',
] as const;

const translatedLocales = {
  'zh-hans': zhHans,
  'zh-hant': zhHant,
  ja,
  ko,
} as const;

describe('ConnectMcpDialog locale coverage', () => {
  it.each(Object.entries(translatedLocales))(
    '%s translates every MCP dialog string instead of falling back to English',
    (_locale, dict: Record<string, string>) => {
      for (const key of mcpKeys) {
        expect(dict).toHaveProperty(key);
        expect(dict[key]).toBeTruthy();
        expect(dict[key]).not.toBe((en as Record<string, string>)[key]);
      }
    },
  );

  // A tab is the tool's own name. "ChatGPT 客户端" or "curl 命令" only repeats what the
  // person already knows and makes five tabs too wide for a phone.
  it.each(Object.entries({ ...translatedLocales, es, pt }))(
    '%s names the five tabs by the tool alone',
    (_locale, dict: Record<string, string>) => {
      for (const tab of ['ChatGPT', 'Claude Code', 'Codex', 'JSON', 'curl']) {
        expect(dict[tab], tab).toBe(tab);
      }
    },
  );

  it.each(['zh-hans', 'zh-hant'] as const)(
    'the %s guide uses plain words: no raw protocol terms in the visible text',
    (locale) => {
      const dict = translatedLocales[locale] as Record<string, string>;
      for (const key of mcpKeys) {
        expect(dict[key], key).not.toMatch(
          /记住的事项|記住的事項|裸源|bare origin|范围|範圍|Bearer/,
        );
      }
    },
  );
});
