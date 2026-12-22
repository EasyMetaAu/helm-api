// What the admin tells the shared request page about words and names: an upstream account is
// shown by its real name (or a stable alias while privacy mode is on), a recorded value by the
// admin's own labels, and lanes and routing rules link to their pages.
import type { AccountNaming, DetailDeps } from '@helm/ui';
import { displayAccount } from '$lib/account-privacy';
import type { ServingAccountView } from '$lib/api/requests.js';
import { clientKindLabel } from '$lib/format/client-kind.js';
import { type EnumGroup, enumLabel } from '$lib/format/enum-labels.js';
import { servingAccountLabel } from '$lib/format/serving-account.js';

export function adminAccountNaming(privacy: boolean): AccountNaming {
  return {
    label: (account) => servingAccountLabel(account as ServingAccountView, privacy),
    title: (account) => (privacy ? undefined : `${account.provider_id}/${account.account}`),
    candidate: (providerId, account) => displayAccount(privacy, providerId, account),
  };
}

export function adminDetailDeps(
  privacy: boolean,
  t: (key: string) => string,
  links?: DetailDeps['links'],
): DetailDeps {
  return {
    naming: adminAccountNaming(privacy),
    enumLabel: (group, value) => enumLabel(group as EnumGroup, value),
    clientLabel: (kind) => {
      const label = clientKindLabel(kind);
      return label ? t(label) : null;
    },
    links,
  };
}
