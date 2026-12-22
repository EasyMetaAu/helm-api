import { describe, expect, it } from 'vitest';
import { clientIcon, clientIconName, providerIcon } from './icons.js';

describe('providerIcon', () => {
  it('finds a bundled logo for the providers Helm ships', () => {
    for (const id of [
      'anthropic',
      'anthropic-api',
      'openai',
      'openai-codex',
      'deepseek',
      'google',
      'openrouter',
      'zenmux',
      'minimax',
      'bailian',
    ]) {
      expect(providerIcon(id).src, id).toEqual(expect.any(String));
    }
  });

  it('matches the family of a derived provider name', () => {
    expect(providerIcon('zenmux-vertex').src).toBe(providerIcon('zenmux').src);
    expect(providerIcon('deepseek-responses').src).toBe(providerIcon('deepseek').src);
    expect(providerIcon('OpenAI-Codex').src).toBe(providerIcon('openai-codex').src);
  });

  it('keeps Codex and OpenAI apart', () => {
    expect(providerIcon('openai-codex').src).not.toBe(providerIcon('openai').src);
  });

  it('falls back to a monogram, never to a broken image', () => {
    const icon = providerIcon('acme-llm');
    expect(icon.src).toBeNull();
    expect(icon.monogram).toBe('A');
    expect(icon.label).toBe('acme-llm');
  });

  it('survives a missing id', () => {
    expect(providerIcon(null)).toMatchObject({ src: null, monogram: '?' });
    expect(providerIcon('')).toMatchObject({ src: null, monogram: '?' });
  });
});

describe('clientIcon', () => {
  it('knows the clients the key policy knows', () => {
    for (const id of ['claude_cli', 'claude_desktop', 'codex_cli', 'codex_app', 'grok_cli']) {
      expect(clientIcon(id).src, id).toEqual(expect.any(String));
    }
  });

  it('reads a plain display name too', () => {
    expect(clientIcon('Claude Code').src).toBe(clientIcon('claude_cli').src);
    expect(clientIcon('Codex').src).toBe(clientIcon('codex_cli').src);
  });

  it('falls back to a monogram for an unknown client', () => {
    expect(clientIcon('my-script')).toMatchObject({ src: null, monogram: 'M' });
  });
});

// The backend records `client_kind` per request (telemetry): these are its enum values.
describe('clientIcon with the recorded client_kind', () => {
  it('maps each branded kind to its logo', () => {
    expect(clientIcon('claude_code').src).toBe(clientIcon('Claude Code').src);
    expect(clientIcon('codex').src).toBe(clientIcon('codex_cli').src);
    expect(clientIcon('cursor').src).toBe(clientIcon('Cursor').src);
    expect(clientIcon('cline').src).toBe(clientIcon('Cline').src);
    expect(clientIcon('grok_cli').src).toBe(clientIcon('Grok CLI').src);
    for (const kind of ['claude_code', 'codex', 'cursor', 'cline', 'opencode', 'grok_cli']) {
      expect(clientIcon(kind).src, kind).toEqual(expect.any(String));
    }
  });

  it('has a logo for the other coding clients and the two SDKs that have one', () => {
    for (const kind of ['gemini_cli', 'roo_code', 'anthropic_sdk', 'openai_sdk']) {
      expect(clientIcon(kind).src, kind).toEqual(expect.any(String));
    }
    expect(clientIcon('anthropic_sdk').src).toBe(providerIcon('anthropic').src);
    expect(clientIcon('openai_sdk').src).toBe(providerIcon('openai').src);
    expect(clientIcon('gemini_cli').src).not.toBe(providerIcon('google').src);
  });

  it('draws a neutral monogram for kinds with no brand mark', () => {
    for (const kind of ['continue', 'crush', 'curl', 'browser']) {
      expect(clientIcon(kind), kind).toMatchObject({ src: null });
    }
    expect(clientIcon('curl').monogram).toBe('C');
    expect(clientIcon('browser').monogram).toBe('B');
  });

  it('prefers the recorded kind, and falls back to the key name for old rows', () => {
    expect(clientIconName('codex', 'my-key')).toBe('codex');
    expect(clientIconName('unknown', 'Claude Code')).toBe('Claude Code');
    expect(clientIconName(null, 'Claude Code')).toBe('Claude Code');
    expect(clientIconName(undefined, undefined)).toBeUndefined();
    // `other` names no client we can draw, so the key's name stands in for it, like `unknown`.
    expect(clientIconName('other', 'Lukin')).toBe('Lukin');
    expect(clientIconName('other', undefined)).toBeUndefined();
  });

  it('draws the neutral client glyph for other, unknown and no name, never a question mark', () => {
    // A list shows `—` for a key with no prefix: a name with no letter or digit has no letter to draw.
    for (const name of ['other', 'unknown', null, undefined, '', '  ', '—', '...']) {
      const icon = clientIcon(name);
      expect(icon, String(name)).toMatchObject({ src: null, glyph: 'client' });
      expect(icon.monogram, String(name)).not.toBe('?');
    }
    // A named client without a logo still gets its letter, not the glyph.
    expect(clientIcon('my-script')).toMatchObject({ src: null, monogram: 'M' });
    expect(clientIcon('my-script').glyph).toBeUndefined();
  });
});
