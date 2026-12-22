import { describe, expect, it } from 'vitest';
import { clientIcon, providerIcon } from './icons.js';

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
    expect(clientIcon(null)).toMatchObject({ src: null, monogram: '?' });
  });
});
