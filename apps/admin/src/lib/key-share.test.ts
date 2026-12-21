import { describe, expect, it } from 'vitest';
import { buildShareBlock, portalUrl } from './key-share.js';

const tr = (key: string, vars?: Record<string, string | number | undefined>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ''));

describe('portalUrl', () => {
  it('is the gateway origin plus /portal/', () => {
    expect(portalUrl('https://helm.example.com')).toBe('https://helm.example.com/portal/');
    expect(portalUrl('http://localhost:8787/')).toBe('http://localhost:8787/portal/');
  });
});

describe('buildShareBlock', () => {
  const block = buildShareBlock(
    { plaintext: 'helm_live_TESTKEY', origin: 'https://helm.example.com' },
    tr,
  );

  it('carries the full key, the portal address and the connect steps in one block', () => {
    expect(block).toContain('helm_live_TESTKEY');
    expect(block).toContain('https://helm.example.com/portal/');
    expect(block).toContain('https://helm.example.com/v1');
    // Claude Code takes the bare origin (no /v1), Codex-style tools take origin + /v1.
    expect(block).toMatch(/ANTHROPIC_BASE_URL/);
  });

  it('is a short readable note, not a config dump', () => {
    expect(block.split('\n').length).toBeLessThanOrEqual(10);
  });
});
