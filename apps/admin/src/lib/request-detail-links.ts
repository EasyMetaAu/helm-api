// The "where did this go" chips on the request detail page (key, upstream account, lane,
// routing rule, session). Pure: the page passes what the record says plus the privacy
// switch, and gets back the label, the text and the link of each chip. Privacy mode is
// honoured exactly like the Providers page does: the account shows as its stable alias,
// the link uses the `private-<alias>` segment, and no real name goes into a URL.
import type { EntityLink } from '@helm/ui';
import { accountAlias } from '$lib/account-privacy.js';
import type { ServingAccountView, SessionView } from '$lib/api/requests.js';
import { accountDetailHref } from '$lib/oauth-account-id.js';

export interface EntityLinkLabels {
  key: string;
  account: string;
  apiKey: string;
  lane: string;
  rule: string;
  session: string;
}

export interface EntityLinkInput {
  base: string;
  privacy: boolean;
  labels: EntityLinkLabels;
  /** Resolved key id (see `resolveKeyId`); null leaves the key as plain text. */
  keyId: string | null;
  keyName: string | null;
  keyPrefix: string | null;
  account: Pick<ServingAccountView, 'kind' | 'label' | 'provider_id' | 'account'> | null;
  lane: string;
  /** The lane as the page displays it (translated name). */
  laneLabel: string;
  matchedPolicy: string | null;
  session: SessionView | null;
}

export function buildEntityLinks(i: EntityLinkInput): EntityLink[] {
  const items: EntityLink[] = [];

  const keyText = i.keyName ?? i.keyPrefix;
  if (keyText) {
    items.push({
      label: i.labels.key,
      text: keyText,
      href: i.keyId ? `${i.base}/keys/${encodeURIComponent(i.keyId)}` : undefined,
      testid: 'link-key',
    });
  }

  if (i.account) {
    if (i.account.kind === 'api_key') {
      const name = i.account.label ?? '';
      items.push({
        label: i.labels.apiKey,
        text: i.privacy
          ? `#${accountAlias(i.account.provider_id, i.account.account)}`
          : name || '—',
        // The Providers page drops a typed search while privacy mode is on, so the
        // link only filters by the name when it is visible anyway.
        href: `${i.base}/providers${!i.privacy && name ? `?q=${encodeURIComponent(name)}` : ''}`,
        testid: 'link-account',
      });
    } else {
      items.push({
        label: i.labels.account,
        text: i.privacy
          ? `#${accountAlias(i.account.provider_id, i.account.account)}`
          : i.account.account,
        href: accountDetailHref(i.base, i.account.provider_id, i.account.account, i.privacy),
        testid: 'link-account',
      });
    }
  }

  if (i.lane) {
    items.push({
      label: i.labels.lane,
      text: i.laneLabel,
      href: `${i.base}/lanes?lane=${encodeURIComponent(i.lane)}`,
      testid: 'link-lane',
    });
  }

  if (i.matchedPolicy) {
    items.push({
      label: i.labels.rule,
      text: i.matchedPolicy,
      href: `${i.base}/policies?rule=${encodeURIComponent(i.matchedPolicy)}`,
      testid: 'link-rule',
    });
  }

  if (i.session) {
    items.push({
      label: i.labels.session,
      text: i.session.label,
      href: `${i.base}/requests?session_ref=${encodeURIComponent(i.session.ref)}&range=all`,
      testid: 'link-session',
    });
  }

  return items;
}

/**
 * The detail record carries the key's display prefix and name but not its id, so the id
 * is looked up in the key list. A prefix shared by several keys is narrowed by name; if
 * it is still not exactly one key, no link is offered (better no link than a wrong one).
 */
export function resolveKeyId(
  keys: ReadonlyArray<{ key_id: string; prefix: string; name: string | null }>,
  record: { key_prefix: string | null; key_name: string | null },
): string | null {
  let matches = record.key_prefix ? keys.filter((k) => k.prefix === record.key_prefix) : [];
  if (matches.length === 0 && !record.key_prefix && record.key_name) {
    matches = keys.filter((k) => k.name === record.key_name);
  } else if (matches.length > 1 && record.key_name) {
    matches = matches.filter((k) => k.name === record.key_name);
  }
  return matches.length === 1 ? (matches[0]?.key_id ?? null) : null;
}
