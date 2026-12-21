import { describe, expect, it } from 'vitest';
import { accountAlias } from './account-privacy.js';
import { buildEntityLinks, resolveKeyId } from './request-detail-links.js';

const labels = {
  key: 'Key',
  account: 'Upstream account',
  apiKey: 'Upstream API key',
  lane: 'Lane',
  rule: 'Routing rule',
  session: 'Session',
};

function links(over: Partial<Parameters<typeof buildEntityLinks>[0]> = {}) {
  return buildEntityLinks({
    base: '/admin',
    privacy: false,
    labels,
    keyId: 'key_1',
    keyName: 'Lukin',
    keyPrefix: 'helm_live_ab12',
    account: { provider_id: 'openai-codex', account: 'me@example.com' },
    lane: 'premium',
    laneLabel: 'Premium',
    matchedPolicy: 'coding-premium',
    session: { ref: 'sess_1', label: 'Support case', source: 'header' },
    ...over,
  });
}
const byLabel = (items: ReturnType<typeof links>, label: string) =>
  items.find((i) => i.label === label);

describe('buildEntityLinks', () => {
  it('links the key, an OAuth account, the lane, the rule and the session', () => {
    const items = links();
    expect(byLabel(items, 'Key')).toMatchObject({ text: 'Lukin', href: '/admin/keys/key_1' });
    expect(byLabel(items, 'Upstream account')).toMatchObject({
      text: 'me@example.com',
      href: `/admin/providers/${encodeURIComponent('openai-codex:me@example.com')}`,
    });
    expect(byLabel(items, 'Lane')).toMatchObject({
      text: 'Premium',
      href: '/admin/lanes?lane=premium',
    });
    expect(byLabel(items, 'Routing rule')).toMatchObject({
      text: 'coding-premium',
      href: '/admin/policies?rule=coding-premium',
    });
    expect(byLabel(items, 'Session')).toMatchObject({
      text: 'Support case',
      href: '/admin/requests?session_ref=sess_1&range=all',
    });
  });

  it('points an API-key account at the providers list filtered by its label', () => {
    const items = links({
      account: { kind: 'api_key', label: 'deepseek-main', provider_id: 'deepseek', account: 'k1' },
    });
    expect(byLabel(items, 'Upstream API key')).toMatchObject({
      text: 'deepseek-main',
      href: '/admin/providers?q=deepseek-main',
    });
    expect(byLabel(items, 'Upstream account')).toBeUndefined();
  });

  it('never puts a real account in the URL or text while privacy mode is on', () => {
    const items = links({ privacy: true });
    const alias = accountAlias('openai-codex', 'me@example.com');
    expect(byLabel(items, 'Upstream account')).toMatchObject({
      text: `#${alias}`,
      href: `/admin/providers/private-${alias}`,
    });
    const api = links({
      privacy: true,
      account: { kind: 'api_key', label: 'deepseek-main', provider_id: 'deepseek', account: 'k1' },
    });
    const apiItem = byLabel(api, 'Upstream API key');
    expect(apiItem?.href).toBe('/admin/providers');
    expect(apiItem?.text).not.toContain('deepseek-main');
  });

  it('shows the key as plain text when its id cannot be resolved and falls back to the prefix', () => {
    expect(byLabel(links({ keyId: null }), 'Key')).toMatchObject({
      text: 'Lukin',
      href: undefined,
    });
    expect(byLabel(links({ keyId: null, keyName: null }), 'Key')).toMatchObject({
      text: 'helm_live_ab12',
    });
  });

  it('omits what the record does not have', () => {
    const items = links({
      keyName: null,
      keyPrefix: null,
      account: null,
      lane: '',
      matchedPolicy: null,
      session: null,
    });
    expect(items).toEqual([]);
  });

  it('falls back to the short session reference when no label was recorded', () => {
    const items = links({ session: { ref: 'sess_1', label: 'sess_1…', source: 'header' } });
    expect(byLabel(items, 'Session')?.text).toBe('sess_1…');
  });
});

describe('resolveKeyId', () => {
  const keys = [
    { key_id: 'a', prefix: 'helm_live_ab12', name: 'Lukin' },
    { key_id: 'b', prefix: 'helm_live_cd34', name: null },
    { key_id: 'c', prefix: 'helm_live_ab12', name: 'Other' },
  ];

  it('matches the recorded display prefix, narrowing by name when prefixes collide', () => {
    expect(resolveKeyId(keys, { key_prefix: 'helm_live_cd34', key_name: null })).toBe('b');
    expect(resolveKeyId(keys, { key_prefix: 'helm_live_ab12', key_name: 'Other' })).toBe('c');
  });

  it('gives up (null) when the match is ambiguous or absent', () => {
    expect(resolveKeyId(keys, { key_prefix: 'helm_live_ab12', key_name: null })).toBeNull();
    expect(resolveKeyId(keys, { key_prefix: 'helm_live_zz99', key_name: 'x' })).toBeNull();
    expect(resolveKeyId(keys, { key_prefix: null, key_name: null })).toBeNull();
  });

  it('falls back to a unique name when the record carries no prefix', () => {
    expect(resolveKeyId(keys, { key_prefix: null, key_name: 'Lukin' })).toBe('a');
  });
});
