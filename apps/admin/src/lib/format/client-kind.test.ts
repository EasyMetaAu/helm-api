import { describe, expect, it } from 'vitest';
import { clientKindLabel } from './client-kind.js';

// The backend records which client app sent a request (`client_kind`). The UI names it for
// people: brands keep their own spelling, the generic kinds get a plain word (translated by the
// caller), and "we could not tell" has no name at all.
describe('clientKindLabel', () => {
  it('names the branded clients the way their makers do', () => {
    expect(clientKindLabel('claude_code')).toBe('Claude Code');
    expect(clientKindLabel('codex')).toBe('Codex');
    expect(clientKindLabel('roo_code')).toBe('Roo Code');
    expect(clientKindLabel('gemini_cli')).toBe('Gemini CLI');
    expect(clientKindLabel('openai_sdk')).toBe('OpenAI SDK');
    expect(clientKindLabel('anthropic_sdk')).toBe('Anthropic SDK');
    expect(clientKindLabel('curl')).toBe('curl');
  });

  it('gives the generic kinds a plain English word for $t()', () => {
    expect(clientKindLabel('browser')).toBe('Browser');
    expect(clientKindLabel('other')).toBe('Other client');
  });

  it('has no label when the backend could not tell, or has not said', () => {
    expect(clientKindLabel('unknown')).toBeNull();
    expect(clientKindLabel(null)).toBeNull();
    expect(clientKindLabel(undefined)).toBeNull();
    expect(clientKindLabel('')).toBeNull();
  });

  it('shows a kind a newer backend adds as it is, never blank', () => {
    expect(clientKindLabel('some_new_client')).toBe('some_new_client');
  });
});
